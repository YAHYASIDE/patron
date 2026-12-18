import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DeliveryMode, Prisma, ProductType } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { currencyTable } from '../../bootstrap/supplier-pack';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { ProviderRegistry } from './provider-registry.service';
import { ReloadlyAdapter } from './adapters/reloadly.adapter';
import type { ProviderCredentials } from './adapters/provider-adapter.interface';
import { withRetry } from './catalog-census.service';
import { pageRows, type Paged } from './reloadly-census';
import {
  AIRTIME_CATEGORY, AIRTIME_GAME_PREFIX, AIRTIME_SKU_PREFIX, airtimeGate, airtimePriceRule, callingCodes, countryName, currentCost,
  EXCLUDED_COUNTRIES, MIN_BALANCE_USD, phoneSchema, planOperator, type AirtimeOffer, type AirtimeOperator, type GateState,
  type PriceRuleContext,
} from './intl-airtime';

/** نتيجة آخر مزامنة (والعلامة التي تمنع تكرارها في اليوم نفسه). */
export const AIRTIME_KEY = 'supplier.intl_airtime';
/** أُرسل تنبيه «القسم جاهز وينتظر الرصيد» مرة: لا يتكرر حتى يظهر القسم ثم يُحجب من جديد. */
export const AIRTIME_HELD_NOTICE_KEY = 'supplier.intl_airtime.held_notice';
/** بعد الإقلاع بـ 15 دقيقة: بعد إحصاء GamesDrop والأقسام الكبيرة وإحصاء Reloadly. */
const BOOT_DELAY_MS = 15 * 60_000;
/** لا مزامنة كاملة مرتين في أقل من هذا (الإقلاع + المهمة اليومية). */
const MIN_GAP_MS = 20 * 3600_000;
/** صفحة مشغّلين من Reloadly، وحدّ أمان لعدد الصفحات. */
const OPERATOR_PAGE = 200;
const MAX_OPERATOR_PAGES = 20;
/** منتجات تُكتب في معاملة واحدة. */
const CHUNK = 500;

type Flags = { held: boolean; stopped: boolean; gone: boolean };
type LinkRow = {
  id: string; providerSku: string; providerCost: Prisma.Decimal;
  product: {
    id: string; sku: string; isActive: boolean; sellPrice: Prisma.Decimal; costPrice: Prisma.Decimal; discountPercent: number | null;
    metadata: Prisma.JsonValue; prices: Array<{ id: string; currencyCode: string; sellPrice: Prisma.Decimal }>;
  };
};
type Counts = { created: number; existing: number; raised: number; dropped: number; stopped: number; resumed: number; gone: number; back: number };

/** أعلامنا على المنتج: محجوب لنقص الرصيد، متوقف بالسعر المجمّد، لم يعد المشغّل يعرضه. */
function flagsOf(metadata: Prisma.JsonValue): Flags {
  const m = (metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}) as Record<string, unknown>;
  return { held: !!m.airtimeHeld, stopped: !!m.airtimeStopped, gone: !!m.airtimeGone };
}
const anyFlag = (f: Flags) => f.held || f.stopped || f.gone;

/**
 * قسم «رصيد الهاتف للدول» من Reloadly (intl-airtime): مرة في اليوم (وبعد الإقلاع بربع ساعة) تُقرأ قائمة
 * المشغّلين صفحةً صفحة، فيُضاف ما لم يُضف من قبل (ولو حذفه المالك)، وتُطبّق قاعدة تغيّر السعر على
 * الموجود. لا يشتري شيئًا: الشراء بعد دفع زبون فقط، بفحص السعر الحي قبله في المحوّل.
 *
 * بوابة الظهور (gate): المنتجات تظهر للزبائن فقط وحساب Reloadly سليم ورصيده 10$ على الأقل؛ غير ذلك
 * تُحجب بعلامة metadata.airtimeHeld وتنبيه واحد للمالك، وتعود وحدها حين يكفي الرصيد. ما أخفاه المالك
 * بنفسه (غير ظاهر وبلا علاماتنا) لا يُظهره شيء هنا.
 */
@Injectable()
export class IntlAirtimeService implements OnApplicationBootstrap {
  private readonly log = new Logger(IntlAirtimeService.name);
  private running = false;

  constructor(
    private prisma: PrismaService,
    private registry: ProviderRegistry,
    private staff: StaffNotificationsService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => {
      void this.run('boot').catch((e) => this.log.error(`intl airtime failed: ${(e as Error).message}`));
    }, BOOT_DELAY_MS).unref();
  }

  /** حساب Reloadly المفعّل ومحوّله، أو null. */
  private async reloadly() {
    const provider = await this.prisma.provider.findFirst({
      where: { code: 'reloadly' }, select: { id: true, isActive: true, isHealthy: true },
    });
    if (!provider) return null;
    const { adapter, creds } = await this.registry.credentialsFor(provider.id);
    if (!(adapter instanceof ReloadlyAdapter)) return null;
    return { provider, adapter, creds };
  }

  /** حالة البوابة الآن: الحساب ورصيده (قراءة فقط). */
  private async gateState(r: NonNullable<Awaited<ReturnType<IntlAirtimeService['reloadly']>>> | null): Promise<GateState> {
    if (!r || !r.provider.isActive) return airtimeGate(r?.provider ?? null, null);
    const balance = await r.adapter.getBalance(r.creds).catch((e: Error) => {
      this.log.warn(`intl airtime balance unknown: ${e.message}`);
      return null;
    });
    return airtimeGate(r.provider, balance);
  }

  /** المزامنة اليومية: إضافة وأسعار ثم البوابة. */
  async run(source: 'boot' | 'schedule' | 'manual') {
    if (this.running) return { skipped: 'running' as const };
    this.running = true;
    try {
      const last = await this.prisma.systemSetting.findUnique({ where: { key: AIRTIME_KEY } });
      const at = (last?.value as { at?: string } | null)?.at;
      if (source !== 'manual' && at && Date.now() - Date.parse(at) < MIN_GAP_MS) {
        await this.gate('sync-skip');
        return { skipped: 'recent' as const };
      }
      const r = await this.reloadly();
      if (!r || !r.provider.isActive) {
        await this.applyGate(await this.gateState(r));
        return { skipped: 'no_provider' as const };
      }
      return await this.sync(source, r);
    } finally {
      this.running = false;
    }
  }

  /** البوابة وحدها (كل نصف ساعة): قراءة الرصيد وإظهار القسم أو حجبه. */
  async gate(source = 'schedule') {
    const state = await this.gateState(await this.reloadly());
    const changed = await this.applyGate(state);
    if (changed) this.log.log(`intl airtime gate ${JSON.stringify({ source, state, changed })}`);
    return { state, changed };
  }

  private async sync(source: string, r: NonNullable<Awaited<ReturnType<IntlAirtimeService['reloadly']>>>) {
    const { provider, adapter, creds } = r;
    const at = new Date().toISOString();
    const state = await this.gateState(r);
    const category = await this.prisma.category.upsert({
      where: { slug: AIRTIME_CATEGORY.slug }, create: AIRTIME_CATEGORY, update: {}, select: { id: true },
    });
    const codes = await this.countryCodes(adapter, creds);
    const { rates, steps } = await currencyTable(this.prisma);
    const ctx: PriceRuleContext = { rates, steps };
    const games = new Map<string, string>();
    const counts: Counts = { created: 0, existing: 0, raised: 0, dropped: 0, stopped: 0, resumed: 0, gone: 0, back: 0 };
    const countries = new Set<string>();
    const seenOps = new Set<number>();
    const errors: string[] = [];
    let complete = false;
    let operators = 0;

    for (let page = 1; page <= MAX_OPERATOR_PAGES; page++) {
      let res: Paged<AirtimeOperator> | AirtimeOperator[];
      try {
        res = await withRetry(() => adapter.read<Paged<AirtimeOperator> | AirtimeOperator[]>(
          creds, 'topups', `/operators?size=${OPERATOR_PAGE}&page=${page}&includeBundles=true&includeData=true&includePin=true`,
        ));
      } catch (e) {
        errors.push(`operators page ${page}: ${(e as Error).message}`.slice(0, 200));
        break;
      }
      const rows = pageRows(res).filter((op) => !EXCLUDED_COUNTRIES.has((op.country?.isoName ?? '').toUpperCase()));
      operators += rows.length;
      for (const op of rows) {
        const id = Number(op.operatorId ?? op.id);
        if (id > 0) seenOps.add(id);
      }
      const offers = rows.flatMap((op) => planOperator(op, at));
      for (const o of offers) countries.add(o.country);
      await this.ensureGames(category.id, offers, codes, games);
      counts.created += await this.create(provider.id, category.id, offers, games, state);
      await this.syncPrices(provider.id, rows, ctx, counts);
      const pages = Array.isArray(res) ? 1 : Number(res?.totalPages ?? 0);
      if (!rows.length && !pageRows(res).length) {
        complete = true;
        break;
      }
      if (Array.isArray(res) || page >= pages) {
        complete = true;
        break;
      }
    }
    // مشغّل اختفى من Reloadly كليًا: منتجاته تتوقف (تعود إن رجع). فقط بعد قراءة كاملة بلا أخطاء
    if (complete && seenOps.size) counts.gone += await this.markVanished(provider.id, seenOps);
    counts.existing = await this.prisma.product.count({ where: { deletedAt: null, category: { slug: AIRTIME_CATEGORY.slug } } });

    await this.applyGate(state);
    const summary = { at, source, operators, countries: countries.size, ...counts, gate: state, complete, errors };
    await this.prisma.systemSetting.upsert({
      where: { key: AIRTIME_KEY },
      create: { key: AIRTIME_KEY, group: 'providers', value: summary as Prisma.InputJsonValue, description: 'رصيد الهاتف للدول من Reloadly: آخر مزامنة' },
      update: { value: summary as Prisma.InputJsonValue },
    });
    await this.prisma.auditLog.create({
      data: { userId: null, action: 'providers.intl_airtime', entityType: 'Provider', entityId: provider.id, after: summary as Prisma.InputJsonValue },
    });
    await this.notifyPrices(at, counts);
    this.log.log(`intl airtime ${JSON.stringify(summary).slice(0, 7000)}`);
    return summary;
  }

  /** مفاتيح الاتصال لكل دولة من Reloadly (طلب واحد)؛ فشله لا يوقف شيئًا (الجدول الصغير يكفي). */
  private async countryCodes(adapter: ReloadlyAdapter, creds: ProviderCredentials) {
    const out = new Map<string, string[]>();
    try {
      const res = await withRetry(() => adapter.read<Array<{ isoName?: string; callingCodes?: string[] }>>(creds, 'topups', '/countries'));
      for (const c of Array.isArray(res) ? res : []) {
        if (c?.isoName && Array.isArray(c.callingCodes)) out.set(c.isoName.toUpperCase(), c.callingCodes.map(String));
      }
    } catch (e) {
      this.log.warn(`intl airtime countries unread: ${(e as Error).message}`);
    }
    return out;
  }

  /** لعبة لكل دولة (air-sn): تحمل حقل رقم الهاتف بصيغة البلد. تُنشأ مرة ولا تُعدَّل بعدها (المالك قد يعدّلها). */
  private async ensureGames(categoryId: string, offers: AirtimeOffer[], codes: Map<string, string[]>, games: Map<string, string>) {
    const need = [...new Set(offers.filter((o) => o.needsPhone).map((o) => o.country))].filter((iso) => !games.has(iso));
    if (!need.length) return;
    await this.prisma.game.createMany({
      data: need.map((iso) => {
        const country = countryName(iso);
        return {
          slug: `${AIRTIME_GAME_PREFIX}${iso.toLowerCase()}`, nameAr: `رصيد الهاتف: ${country.ar}`, nameEn: `Mobile top-up: ${country.en}`,
          categoryId, sortOrder: 1000,
          inputSchema: phoneSchema(country, callingCodes(iso, codes.get(iso))) as unknown as Prisma.InputJsonValue,
        };
      }),
      skipDuplicates: true,
    });
    const rows = await this.prisma.game.findMany({
      where: { slug: { in: need.map((iso) => `${AIRTIME_GAME_PREFIX}${iso.toLowerCase()}`) } }, select: { id: true, slug: true },
    });
    for (const g of rows) games.set(g.slug.slice(AIRTIME_GAME_PREFIX.length).toUpperCase(), g.id);
  }

  /**
   * يكتب المنتجات الجديدة وروابطها بـ Reloadly. ما وُجد رمزه من قبل لا يُعاد ولو حُذف (حذف المالك نهائي).
   * البوابة المغلقة (أو رصيد مجهول) تنشئها محجوبة بعلامة airtimeHeld.
   */
  private async create(providerId: string, categoryId: string, offers: AirtimeOffer[], games: Map<string, string>, state: GateState) {
    if (!offers.length) return 0;
    const taken = new Set(
      (await this.prisma.product.findMany({ where: { sku: { in: offers.map((o) => o.sku) } }, select: { sku: true } })).map((p) => p.sku),
    );
    // سلّم المدى يُضاف مرة لكل مشغّل: مشغّل له منتجات (ولو محذوفة) لا تُضاف له قيم جديدة من سلّم تغيّر مع سعر الصرف
    const ladderOps = [...new Set(offers.filter((o) => o.ladder).map((o) => o.operatorId))];
    const started = new Set<number>();
    if (ladderOps.length) {
      const rows = await this.prisma.product.findMany({
        where: { OR: ladderOps.map((id) => ({ sku: { startsWith: `${AIRTIME_SKU_PREFIX}${id}-` } })) }, select: { sku: true },
      });
      for (const r of rows) started.add(Number(r.sku.slice(AIRTIME_SKU_PREFIX.length).split('-')[0]));
    }
    const fresh = offers.filter((o) => !taken.has(o.sku) && !(o.ladder && started.has(o.operatorId)));
    const open = state.open === true;
    const held = open ? null : { reason: state.open === false ? state.reason : 'balance_unknown', at: new Date().toISOString() };
    let created = 0;
    for (let i = 0; i < fresh.length; i += CHUNK) {
      const chunk = fresh.slice(i, i + CHUNK);
      await this.prisma.$transaction(async (tx) => {
        const res = await tx.product.createMany({
          data: chunk.map((o) => ({
            sku: o.sku, nameAr: o.nameAr, nameEn: o.nameEn, description: o.description,
            type: o.kind === 'pin' ? ProductType.GIFT_CARD : ProductType.GAME_TOPUP,
            categoryId, gameId: o.needsPhone ? games.get(o.country) ?? null : null, imageUrl: null, currency: 'USD',
            // شحنة واحدة لكل بند (المحوّل يرفض الكمية الأكبر)
            maxPerOrder: 1, etaMinutes: 5, delivery: DeliveryMode.AUTO_PROVIDER, costPrice: o.cost, sellPrice: o.sell,
            isActive: open, selfDelivery: false, sortOrder: 1000,
            metadata: (held ? { ...o.metadata, airtimeHeld: held } : o.metadata) as Prisma.InputJsonValue,
          })),
          skipDuplicates: true,
        });
        const ids = await tx.product.findMany({ where: { sku: { in: chunk.map((o) => o.sku) } }, select: { id: true, sku: true } });
        const bySku = new Map(chunk.map((o) => [o.sku, o]));
        await tx.productProvider.createMany({
          data: ids.map((p) => {
            const o = bySku.get(p.sku)!;
            return { productId: p.id, providerId, providerSku: o.providerSku, providerCost: o.maxCost, isActive: true };
          }),
          skipDuplicates: true,
        });
        created += res.count;
      }, { timeout: 120_000 });
    }
    return created;
  }

  /** قاعدة تغيّر السعر على منتجات مشغّلي هذه الصفحة الموجودة من قبل. */
  private async syncPrices(providerId: string, ops: AirtimeOperator[], ctx: PriceRuleContext, counts: Counts) {
    const byId = new Map<number, AirtimeOperator>();
    for (const op of ops) {
      const id = Number(op.operatorId ?? op.id);
      if (id > 0) byId.set(id, op);
    }
    if (!byId.size) return;
    const links: LinkRow[] = await this.prisma.productProvider.findMany({
      where: {
        providerId,
        OR: [...byId.keys()].map((id) => ({ providerSku: { startsWith: `${id}:` } })),
        product: { deletedAt: null, category: { slug: AIRTIME_CATEGORY.slug } },
      },
      select: {
        id: true, providerSku: true, providerCost: true,
        product: {
          select: {
            id: true, sku: true, isActive: true, sellPrice: true, costPrice: true, discountPercent: true, metadata: true,
            prices: { where: { isActive: true }, select: { id: true, currencyCode: true, sellPrice: true } },
          },
        },
      },
    });
    const productRows: Array<{ id: string; sell: number; cost: number }> = [];
    const linkRows: Array<{ id: string; providerCost: number }> = [];
    for (const l of links) {
      const op = byId.get(Number(l.providerSku.split(':')[0]));
      if (!op) continue;
      const p = l.product;
      const meta = (p.metadata && typeof p.metadata === 'object' && !Array.isArray(p.metadata) ? p.metadata : {}) as Record<string, unknown>;
      const flags = flagsOf(p.metadata);
      const cost = currentCost(op, l.providerSku);
      const next = { ...flags };
      if (cost === null) {
        // القيمة لم تعد معروضة: يتوقف المنتج حتى تعود (لا تكلفة نعرفها)
        if (!flags.gone) counts.gone++;
        next.gone = true;
        await this.writeFlags(p, flags, next);
        continue;
      }
      if (flags.gone) counts.back++;
      next.gone = false;
      const lastCost = Number(p.costPrice);
      const decision = airtimePriceRule({
        sellPrice: Number(p.sellPrice), discountPercent: p.discountPercent,
        fixed: p.prices.map((x) => ({ id: x.id, currencyCode: x.currencyCode, sellPrice: Number(x.sellPrice) })),
        lastCost: lastCost > 0 ? lastCost : cost, cost, providerCost: Number(l.providerCost),
        locked: !!meta.priceLocked, stopped: flags.stopped,
      }, ctx);
      if (decision.action === 'raise') counts.raised++;
      if (decision.action === 'drop') counts.dropped++;
      if (decision.deactivate) {
        counts.stopped++;
        next.stopped = true;
      }
      if (decision.reactivate) {
        counts.resumed++;
        next.stopped = false;
      }
      if (decision.sellPrice !== Number(p.sellPrice) || decision.costPrice !== lastCost) {
        productRows.push({ id: p.id, sell: decision.sellPrice, cost: decision.costPrice });
      }
      if (decision.providerCost !== Number(l.providerCost)) linkRows.push({ id: l.id, providerCost: decision.providerCost });
      for (const f of decision.fixed) {
        await this.prisma.productPrice.update({ where: { id: f.id }, data: { sellPrice: f.to } });
      }
      await this.writeFlags(p, flags, next);
    }
    for (let i = 0; i < productRows.length; i += CHUNK) {
      const c = productRows.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE products p SET "sellPrice" = v.sell, "costPrice" = v.cost, "updatedAt" = now()
        FROM unnest(${c.map((r) => r.id)}::uuid[], ${c.map((r) => r.sell)}::numeric[], ${c.map((r) => r.cost)}::numeric[]) AS v(id, sell, cost)
        WHERE p.id = v.id`;
    }
    for (let i = 0; i < linkRows.length; i += CHUNK) {
      const c = linkRows.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE product_providers pp SET "providerCost" = v.cost, "updatedAt" = now()
        FROM unnest(${c.map((r) => r.id)}::uuid[], ${c.map((r) => r.providerCost)}::numeric[]) AS v(id, cost)
        WHERE pp.id = v.id`;
    }
  }

  /**
   * يكتب أعلام التوقف والظهور لمنتج واحد إن تغيّرت. منتج أخفاه المالك (غير ظاهر بلا أي علامة منّا) يبقى
   * مخفيًا: تُكتب العلامة فقط ولا يُظهر.
   */
  private async writeFlags(p: { id: string; isActive: boolean; metadata: Prisma.JsonValue }, before: Flags, after: Flags) {
    if (before.stopped === after.stopped && before.gone === after.gone) return;
    const ownerHidden = !p.isActive && !anyFlag(before);
    const meta = { ...((p.metadata && typeof p.metadata === 'object' && !Array.isArray(p.metadata) ? p.metadata : {}) as Record<string, unknown>) };
    const now = new Date().toISOString();
    if (after.stopped) meta.airtimeStopped = { reason: 'locked_price_reached', at: now };
    else delete meta.airtimeStopped;
    if (after.gone) meta.airtimeGone = { reason: 'not_offered', at: now };
    else delete meta.airtimeGone;
    await this.prisma.product.update({
      where: { id: p.id },
      data: { metadata: meta as Prisma.InputJsonValue, ...(!ownerHidden && { isActive: !anyFlag(after) }) },
    });
  }

  /** منتجات مشغّلين لم يعودوا في قائمة Reloadly: تتوقف بعلامة airtimeGone (ما أخفاه المالك يبقى كما هو). */
  private async markVanished(providerId: string, seen: Set<number>) {
    const ids = [...seen];
    return this.prisma.$executeRaw`
      UPDATE products p SET "isActive" = false,
        metadata = COALESCE(p.metadata, '{}'::jsonb) || jsonb_build_object('airtimeGone', jsonb_build_object('reason', 'operator_gone', 'at', now())),
        "updatedAt" = now()
      FROM product_providers pp, categories c
      WHERE pp."productId" = p.id AND pp."providerId" = ${providerId}::uuid AND c.id = p."categoryId" AND c.slug = ${AIRTIME_CATEGORY.slug}
        AND p."deletedAt" IS NULL AND NOT (p.metadata ? 'airtimeGone')
        AND (p."isActive" = true OR p.metadata ? 'airtimeHeld' OR p.metadata ? 'airtimeStopped')
        AND split_part(pp."providerSku", ':', 1)::int <> ALL(${ids}::int[])`;
  }

  /**
   * يطبّق البوابة على كل القسم: مفتوحة ← يُرفع الحجب عمّا حجبناه نحن (ويظهر إن لم تبقَ عليه علامة أخرى)؛
   * مغلقة ← يُحجب كل ظاهر بعلامة airtimeHeld، وتنبيه واحد للمالك. مجهولة ← لا شيء.
   */
  private async applyGate(state: GateState): Promise<number> {
    if (state.open === null) return 0;
    if (state.open) {
      const n = await this.prisma.$executeRaw`
        UPDATE products p SET
          "isActive" = NOT (p.metadata ? 'airtimeStopped' OR p.metadata ? 'airtimeGone'),
          metadata = p.metadata - 'airtimeHeld', "updatedAt" = now()
        FROM categories c
        WHERE c.id = p."categoryId" AND c.slug = ${AIRTIME_CATEGORY.slug} AND p."deletedAt" IS NULL AND p.metadata ? 'airtimeHeld'`;
      await this.prisma.systemSetting.deleteMany({ where: { key: AIRTIME_HELD_NOTICE_KEY } });
      if (n) await this.staff.resolve('supplier.intl_airtime.held').catch(() => undefined);
      return n;
    }
    const held = JSON.stringify({ reason: state.reason, at: new Date().toISOString() });
    const n = await this.prisma.$executeRaw`
      UPDATE products p SET "isActive" = false,
        metadata = COALESCE(p.metadata, '{}'::jsonb) || jsonb_build_object('airtimeHeld', ${held}::jsonb), "updatedAt" = now()
      FROM categories c
      WHERE c.id = p."categoryId" AND c.slug = ${AIRTIME_CATEGORY.slug} AND p."deletedAt" IS NULL AND p."isActive" = true`;
    await this.notifyHeld(state.reason);
    return n;
  }

  /** تنبيه واحد: القسم جاهز وينتظر شحن رصيد Reloadly. لا يتكرر حتى يظهر القسم ثم يُحجب من جديد. */
  private async notifyHeld(reason: string) {
    if (await this.prisma.systemSetting.findUnique({ where: { key: AIRTIME_HELD_NOTICE_KEY } })) return;
    const where = { deletedAt: null, category: { slug: AIRTIME_CATEGORY.slug }, metadata: { path: ['airtimeHeld'], not: Prisma.AnyNull } };
    const total = await this.prisma.product.count({ where });
    if (!total) return;
    const countries = await this.prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(DISTINCT p.metadata->>'country')::int AS n FROM products p JOIN categories c ON c.id = p."categoryId"
      WHERE c.slug = ${AIRTIME_CATEGORY.slug} AND p."deletedAt" IS NULL AND p.metadata ? 'airtimeHeld'`;
    const y = countries[0]?.n ?? 0;
    const why = reason === 'low_balance'
      ? `رصيد حساب Reloadly أقل من ${MIN_BALANCE_USD}$.`
      : reason === 'unhealthy' ? 'حساب Reloadly لا يستجيب الآن.' : 'حساب Reloadly غير مفعّل.';
    await this.staff.notify({
      type: 'supplier.intl_airtime.held',
      priority: 'NORMAL',
      title: `قسم رصيد الدول جاهز: ${total} منتجًا في ${y} دولة، ويظهر للزبائن بعد شحن رصيد Reloadly بـ ${MIN_BALANCE_USD}$ على الأقل`,
      body: `${why} المنتجات محجوبة عن الزبائن حتى لا يُباع ما لا يُدفع ثمنه، وتظهر وحدها خلال نصف ساعة من شحن الرصيد. موريتانيا غير مشمولة.`,
      link: '/suppliers',
      dedupeKey: 'supplier.intl_airtime.held',
      data: { total, countries: y, reason } as Prisma.InputJsonValue,
    });
    await this.prisma.systemSetting.create({
      data: { key: AIRTIME_HELD_NOTICE_KEY, group: 'providers', value: { at: new Date().toISOString(), reason } as Prisma.InputJsonValue, description: 'أُرسل تنبيه حجب قسم رصيد الدول' },
    });
  }

  /** ملخص تغيّر الأسعار في اليوم (تنبيه واحد): رُفع، توقف بالسعر المجمّد، رخص. */
  private async notifyPrices(at: string, c: Counts) {
    if (!c.raised && !c.stopped && !c.dropped && !c.resumed) return;
    const parts = [
      c.raised ? `رُفع سعر بيع ${c.raised} منتجًا بنسبة غلاء التكلفة نفسها (بقي الربح كما هو).` : '',
      c.stopped ? `توقف ${c.stopped} منتجًا سعره مجمّد لأن التكلفة بلغت سعر البيع.` : '',
      c.resumed ? `عاد ${c.resumed} منتجًا للبيع بعد نزول التكلفة.` : '',
      c.dropped ? `نزلت تكلفة ${c.dropped} منتجًا؛ لم يُخفَّض أي سعر.` : '',
    ].filter(Boolean);
    await this.staff.notify({
      type: 'supplier.intl_airtime.prices',
      priority: c.stopped ? 'HIGH' : 'NORMAL',
      title: `تغيّر أسعار Reloadly في رصيد الدول`,
      body: parts.join(' '),
      link: '/products',
      dedupeKey: `supplier.intl_airtime.prices:${at.slice(0, 10)}`,
      data: c as unknown as Prisma.InputJsonValue,
    });
  }
}
