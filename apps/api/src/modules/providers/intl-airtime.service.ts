import { randomUUID } from 'crypto';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DeliveryMode, Prisma, ProductType } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { ProviderRegistry } from './provider-registry.service';
import { ReloadlyAdapter } from './adapters/reloadly.adapter';
import type { ProviderCredentials } from './adapters/provider-adapter.interface';
import { withRetry } from './catalog-census.service';
import { applyReloadlyArt, reloadlyLogo } from './reloadly-art';
import { pageRows, type Paged } from './reloadly-census';
import { followDecision, hasMetaKey, priceLockOf, type FollowContext, type FollowDecision } from './price-follow';
import { currencyStepsOf, usdRatesOf } from './price-context';
import { PRICE_WATCH_KEY, readSettings } from './price-watch';
import {
  AIRTIME_CATEGORY, AIRTIME_GAME_PREFIX, AIRTIME_SKU_PREFIX, airtimeGate, callingCodes, COST_HOLD, countryName, currentCost,
  BALANCE_SHARE, effectiveCost, EXCLUDED_COUNTRIES, MIN_BALANCE_USD, overBalance, phoneSchema, PIN_HOLD, planOperator,
  SECTION_HOLD_REASONS, STOP_FLAGS,
  type AirtimeOffer, type AirtimeOperator, type GateState,
} from './intl-airtime';

/** نتيجة آخر مزامنة (والعلامة التي تمنع تكرارها في اليوم نفسه). */
export const AIRTIME_KEY = 'supplier.intl_airtime';
/** أُرسل تنبيه «القسم جاهز وينتظر الرصيد» مرة: لا يتكرر حتى يظهر القسم ثم يُحجب من جديد. */
export const AIRTIME_HELD_NOTICE_KEY = 'supplier.intl_airtime.held_notice';
/**
 * قفل المزامنة والبوابة (صف في system_settings): لا يعملان معًا ولو في عمليتين (الخادم والعامل)، فلا تكتب
 * إحداهما فوق علامة كتبتها الأخرى. قفل لم يُجدَّد منذ LOCK_STALE_MIN دقيقة يُعدّ ميتًا (عملية انتهت فجأة).
 */
export const AIRTIME_LOCK_KEY = 'supplier.intl_airtime.lock';
const LOCK_STALE_MIN = 60;
/** بعد الإقلاع بـ 15 دقيقة: بعد إحصاء GamesDrop والأقسام الكبيرة وإحصاء Reloadly. */
const BOOT_DELAY_MS = 15 * 60_000;
/** لا مزامنة كاملة مرتين في أقل من هذا (الإقلاع + المهمة اليومية). */
const MIN_GAP_MS = 20 * 3600_000;
/** صفحة مشغّلين من Reloadly، وحدّ أمان لعدد الصفحات. */
const OPERATOR_PAGE = 200;
const MAX_OPERATOR_PAGES = 20;
/** منتجات تُكتب في معاملة واحدة. */
const CHUNK = 500;

type Reloadly = { provider: { id: string; isActive: boolean; isHealthy: boolean }; adapter: ReloadlyAdapter; creds: ProviderCredentials };
type LinkRow = {
  providerSku: string; providerCost: Prisma.Decimal;
  product: {
    id: string; isActive: boolean; sellPrice: Prisma.Decimal; costPrice: Prisma.Decimal | null; discountPercent: number | null;
    metadata: Prisma.JsonValue; prices: Array<{ id: string; currencyCode: string; sellPrice: Prisma.Decimal }>;
  };
};
type Raise = { productId: string; from: number; sellPrice: number; cost: number; fixed: FollowDecision['fixed']; limit: number | null };
type Counts = {
  created: number; existing: number; raised: number; dropped: number; stopped: number; jumps: number; resumed: number; gone: number; back: number;
};

/** مصفوفة أعلام التوقف لـ SQL. */
const STOP_SQL = Prisma.sql`ARRAY[${Prisma.join(STOP_FLAGS.map((f) => Prisma.sql`${f}`))}]::text[]`;

/**
 * قسم «رصيد الهاتف للدول» من Reloadly (intl-airtime): مرة في اليوم (وبعد الإقلاع بربع ساعة) تُقرأ قائمة
 * المشغّلين صفحةً صفحة، فيُضاف ما لم يُضف من قبل (ولو حذفه المالك)، وتُطبّق قاعدة تغيّر السعر المشتركة
 * (followDecision) على الموجود. لا يشتري شيئًا: الشراء بعد دفع زبون فقط، بفحص السعر الحي قبله في المحوّل.
 *
 * بوابة الظهور (gate): المنتجات تظهر للزبائن فقط وحساب Reloadly سليم ورصيده 10$ على الأقل، وكل منتج
 * أقصى تكلفة شرائه لا تتجاوز الرصيد، ورموز PIN بعد أول تسليم ناجح لرمز؛ غير ذلك تُحجب بعلامة
 * metadata.airtimeHeld (وتنبيه واحد للمالك عند حجب القسم كله)، وتعود وحدها. ما أخفاه المالك بنفسه
 * (غير ظاهر وبلا علاماتنا) لا يُظهره شيء هنا.
 *
 * كل كتابة تُحرس بالصف الحالي في SQL: الأعلام تُضاف وتُحذف بعوامل jsonb (لا تُكتب metadata كاملة من لقطة
 * قديمة)، والظهور يُحسب من أعلام الصف بعد التعديل، ورفع السعر لا يتم إلا إن بقي السعر كما قُرئ.
 */
@Injectable()
export class IntlAirtimeService implements OnApplicationBootstrap {
  private readonly log = new Logger(IntlAirtimeService.name);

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

  /** يأخذ القفل المشترك أو يعيد null إن كان عملٌ آخر جاريًا. */
  private async lock(): Promise<string | null> {
    const token = randomUUID();
    const rows = await this.prisma.$queryRaw<Array<{ key: string }>>`
      INSERT INTO system_settings (key, value, "group", description, "isPublic", "updatedAt")
      VALUES (${AIRTIME_LOCK_KEY}, jsonb_build_object('by', ${token}::text, 'at', now()), 'providers', 'قفل مزامنة رصيد الدول', false, now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now()
      WHERE system_settings."updatedAt" < now() - make_interval(mins => ${LOCK_STALE_MIN}::int)
      RETURNING key`;
    return rows.length ? token : null;
  }

  /** يجدّد القفل أثناء مزامنة طويلة. */
  private async touch(token: string) {
    await this.prisma.$executeRaw`
      UPDATE system_settings SET "updatedAt" = now() WHERE key = ${AIRTIME_LOCK_KEY} AND value->>'by' = ${token}`;
  }

  private async unlock(token: string) {
    await this.prisma.$executeRaw`DELETE FROM system_settings WHERE key = ${AIRTIME_LOCK_KEY} AND value->>'by' = ${token}`;
  }

  /** يشغّل `work` تحت القفل المشترك، أو يعيد { skipped: 'running' }. */
  private async exclusive<T>(work: (token: string) => Promise<T>): Promise<T | { skipped: 'running' }> {
    const token = await this.lock();
    if (!token) return { skipped: 'running' };
    try {
      return await work(token);
    } finally {
      await this.unlock(token).catch((e: Error) => this.log.warn(`intl airtime unlock failed: ${e.message}`));
    }
  }

  /** حساب Reloadly ومحوّله، أو null. */
  private async reloadly(): Promise<Reloadly | null> {
    const provider = await this.prisma.provider.findFirst({
      where: { code: 'reloadly' }, select: { id: true, isActive: true, isHealthy: true },
    });
    if (!provider) return null;
    const { adapter, creds } = await this.registry.credentialsFor(provider.id);
    if (!(adapter instanceof ReloadlyAdapter)) return null;
    return { provider, adapter, creds };
  }

  /** حالة البوابة الآن: الحساب ورصيده (قراءة فقط). */
  private async gateState(r: Reloadly | null): Promise<GateState> {
    if (!r || !r.provider.isActive) return airtimeGate(r?.provider ?? null, null);
    const balance = await r.adapter.getBalance(r.creds).catch((e: Error) => {
      this.log.warn(`intl airtime balance unknown: ${e.message}`);
      return null;
    });
    return airtimeGate(r.provider, balance);
  }

  /** المزامنة اليومية: إضافة وأسعار ثم البوابة. */
  run(source: 'boot' | 'schedule' | 'manual') {
    return this.exclusive(async (token) => {
      const last = await this.prisma.systemSetting.findUnique({ where: { key: AIRTIME_KEY } });
      const at = (last?.value as { at?: string } | null)?.at;
      if (source !== 'manual' && at && Date.now() - Date.parse(at) < MIN_GAP_MS) {
        await this.applyGate(await this.gateState(await this.reloadly()));
        return { skipped: 'recent' as const };
      }
      const r = await this.reloadly();
      if (!r || !r.provider.isActive) {
        await this.applyGate(await this.gateState(r));
        return { skipped: 'no_provider' as const };
      }
      return this.sync(source, r, token);
    });
  }

  /** البوابة وحدها (كل نصف ساعة): قراءة الرصيد وإظهار القسم أو حجبه. لا تعمل أثناء المزامنة. */
  gate(source = 'schedule') {
    return this.exclusive(async () => {
      const state = await this.gateState(await this.reloadly());
      const changed = await this.applyGate(state);
      if (changed) this.log.log(`intl airtime gate ${JSON.stringify({ source, state, changed })}`);
      return { state, changed };
    });
  }

  private async sync(source: string, r: Reloadly, token: string) {
    const { provider, adapter, creds } = r;
    const at = new Date().toISOString();
    const state = await this.gateState(r);
    const pinVerified = await this.pinVerified(provider.id);
    const category = await this.prisma.category.upsert({
      where: { slug: AIRTIME_CATEGORY.slug }, create: AIRTIME_CATEGORY, update: {}, select: { id: true },
    });
    const codes = await this.countryCodes(adapter, creds);
    const minMarginPercent = readSettings((await this.prisma.systemSetting.findUnique({ where: { key: PRICE_WATCH_KEY } }))?.value).minMarginPercent;
    const games = new Map<string, string>();
    const counts: Counts = { created: 0, existing: 0, raised: 0, dropped: 0, stopped: 0, jumps: 0, resumed: 0, gone: 0, back: 0 };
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
      counts.created += await this.create(provider.id, category.id, offers, games, state, pinVerified);
      await this.syncPrices(provider.id, rows, minMarginPercent, counts);
      if (!adapter.isSandbox(creds)) {
        const images = new Map<number, string>();
        for (const op of rows) {
          const logo = reloadlyLogo(op.logoUrls, 'airtime');
          const id = Number(op.operatorId ?? op.id);
          if (logo && Number.isSafeInteger(id) && id > 0) images.set(id, logo);
        }
        await applyReloadlyArt(this.prisma, provider.id, images, 'airtime')
          .catch(() => this.log.warn('تعذر تحديث صور مشغلي Reloadly'));
      }
      await this.touch(token);
      const pages = Array.isArray(res) ? 1 : Number(res?.totalPages ?? 0);
      if (Array.isArray(res) || !pageRows(res).length || page >= pages) {
        complete = true;
        break;
      }
    }
    // مشغّل اختفى من Reloadly كليًا: منتجاته تتوقف (تعود إن رجع). فقط بعد قراءة كاملة بلا أخطاء
    if (complete && seenOps.size) counts.gone += await this.markVanished(provider.id, seenOps);
    counts.existing = await this.prisma.product.count({ where: { deletedAt: null, category: { slug: AIRTIME_CATEGORY.slug } } });

    // البوابة بحالة الرصيد الآن (قد يتغيّر أثناء المزامنة)
    const gate = await this.gateState(r);
    await this.applyGate(gate);
    const summary = { at, source, operators, countries: countries.size, ...counts, gate, complete, errors };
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
   * يُنشأ محجوبًا: كل شيء والبوابة مغلقة (أو الرصيد مجهول)، ورموز PIN قبل التحقق، وما تتجاوز تكلفته الرصيد.
   */
  private async create(
    providerId: string, categoryId: string, offers: AirtimeOffer[], games: Map<string, string>, state: GateState, pinVerified: boolean,
  ) {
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
    const now = new Date().toISOString();
    const holdOf = (o: AirtimeOffer): string | null => {
      if (o.kind === 'pin' && !pinVerified) return PIN_HOLD;
      if (state.open === null) return 'balance_unknown';
      if (state.open === false) return state.reason;
      return overBalance(o.maxCost, state.balance) ? COST_HOLD : null;
    };
    let created = 0;
    for (let i = 0; i < fresh.length; i += CHUNK) {
      const chunk = fresh.slice(i, i + CHUNK);
      await this.prisma.$transaction(async (tx) => {
        const res = await tx.product.createMany({
          data: chunk.map((o) => {
            const hold = holdOf(o);
            return {
              sku: o.sku, nameAr: o.nameAr, nameEn: o.nameEn, description: o.description,
              type: o.kind === 'pin' ? ProductType.GIFT_CARD : ProductType.GAME_TOPUP,
              categoryId, gameId: o.needsPhone ? games.get(o.country) ?? null : null, imageUrl: null, currency: 'USD',
              // شحنة واحدة لكل بند (المحوّل يرفض الكمية الأكبر)
              maxPerOrder: 1, etaMinutes: 5, delivery: DeliveryMode.AUTO_PROVIDER, costPrice: o.cost, sellPrice: o.sell,
              isActive: !hold, selfDelivery: false, sortOrder: 1000,
              metadata: (hold ? { ...o.metadata, airtimeHeld: { reason: hold, at: now } } : o.metadata) as Prisma.InputJsonValue,
            };
          }),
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

  /**
   * قاعدة تغيّر السعر المشتركة (followDecision) على منتجات مشغّلي هذه الصفحة. القرار من لقطة القراءة،
   * والكتابة محروسة بالصف الحالي (writePrices، setFlag، clearFlag).
   */
  private async syncPrices(providerId: string, ops: AirtimeOperator[], minMarginPercent: number, counts: Counts) {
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
        providerSku: true, providerCost: true,
        product: {
          select: {
            id: true, isActive: true, sellPrice: true, costPrice: true, discountPercent: true, metadata: true,
            prices: { where: { isActive: true }, select: { id: true, currencyCode: true, sellPrice: true } },
          },
        },
      },
    });
    if (!links.length) return;
    const codes = [...new Set(links.flatMap((l) => l.product.prices.map((x) => x.currencyCode)))];
    const [rates, steps] = await Promise.all([usdRatesOf(this.prisma, codes), currencyStepsOf(this.prisma, codes)]);
    const ctx: FollowContext = { rates, steps, minMarginPercent };

    const raises: Raise[] = [];
    // locked: القرار حُسب والسعر مجمّد؛ لا تُكتب تكلفته إلا إن بقي مجمّدًا (فكّ التجميد أثناء المزامنة لا يبتلع الرفع)
    const costs: Array<{ productId: string; cost: number; locked: boolean }> = [];
    const limits: Array<{ productId: string; providerCost: number }> = [];
    const stops: Array<{ productId: string; key: 'lockedStop' | 'priceJumpStop'; info: Record<string, unknown>; cost: number | null }> = [];
    const resumes: string[] = [];
    const gone: string[] = [];
    const back: string[] = [];
    const at = new Date().toISOString();

    for (const l of links) {
      const op = byId.get(Number(l.providerSku.split(':')[0]));
      if (!op) continue;
      const p = l.product;
      const now = currentCost(op, l.providerSku);
      if (now === null) {
        // القيمة لم تعد معروضة: يتوقف المنتج حتى تعود (لا تكلفة نعرفها)
        if (!hasMetaKey(p.metadata, 'airtimeGone')) gone.push(p.id);
        continue;
      }
      if (hasMetaKey(p.metadata, 'airtimeGone')) back.push(p.id);
      const lastCost = p.costPrice !== null ? Number(p.costPrice) : null;
      const cost = effectiveCost(lastCost, now);
      const d = followDecision({
        sellPrice: Number(p.sellPrice), discountPercent: p.discountPercent,
        fixed: p.prices.map((x) => ({ id: x.id, currencyCode: x.currencyCode, sellPrice: Number(x.sellPrice) })),
        lastCost, providerCost: Number(l.providerCost), locked: !!priceLockOf(p.metadata),
        lockedStop: hasMetaKey(p.metadata, 'lockedStop'), oldFreeze: false,
      }, cost, ctx);
      if (d.action === 'raise') {
        raises.push({ productId: p.id, from: Number(p.sellPrice), sellPrice: d.sellPrice, cost, fixed: d.fixed, limit: d.newProviderCost });
        // فكّ المالك التجميد عن منتج أوقفه التجميد: يعود للبيع في التشغيل نفسه بالسعر المرفوع
        if (d.reactivate && hasMetaKey(p.metadata, 'lockedStop')) {
          counts.resumed++;
          resumes.push(p.id);
        }
        continue;
      }
      if (d.action === 'jump_stop') {
        counts.jumps++;
        stops.push({ productId: p.id, key: 'priceJumpStop', info: { at, cost, lastCost, sellUsd: d.sellUsdBefore }, cost });
        continue;
      }
      if (d.action === 'stop' && d.deactivate) {
        counts.stopped++;
        stops.push({ productId: p.id, key: 'lockedStop', info: { at, cost, sellUsd: d.sellUsdBefore }, cost: null });
      }
      if (d.action === 'drop') counts.dropped++;
      if (d.reactivate && hasMetaKey(p.metadata, 'lockedStop')) {
        counts.resumed++;
        resumes.push(p.id);
      }
      if (lastCost === null || Math.abs(cost - lastCost) > 1e-9) costs.push({ productId: p.id, cost, locked: !!priceLockOf(p.metadata) });
      if (d.newProviderCost !== null) limits.push({ productId: p.id, providerCost: d.newProviderCost });
    }

    const written = await this.writePrices(providerId, raises);
    counts.raised += written.size;
    // ما تخطّت الحراسةُ رفعَه لا يعود للبيع الآن: يُعاد في التشغيل التالي
    const skipped = new Set(raises.filter((r) => !written.has(r.productId)).map((r) => r.productId));
    for (let i = resumes.length - 1; i >= 0; i--) {
      if (skipped.has(resumes[i])) {
        resumes.splice(i, 1);
        counts.resumed--;
      }
    }
    for (const s of stops) {
      await this.setFlag([s.productId], s.key, s.info, s.key === 'lockedStop' ? 'locked' : 'any');
      if (s.cost !== null) await this.writeCosts([{ productId: s.productId, cost: s.cost, locked: false }]);
    }
    await this.clearFlag(resumes, 'lockedStop');
    counts.gone += await this.setFlag(gone, 'airtimeGone', { reason: 'not_offered', at }, 'ours');
    counts.back += await this.clearFlag(back, 'airtimeGone');
    await this.writeCosts(costs);
    await this.writeLimits(providerId, limits);
  }

  /**
   * رفع الأسعار: لكل دفعة معاملة واحدة تكتب سعر البيع والتكلفة الجديدة معًا، ثم الأسعار الثابتة وحدّ الشراء
   * للصفوف التي كُتبت فقط. لا يُرفع منتج حُذف أو جُمّد سعره أو تغيّر سعره منذ القراءة، ولا سعر ثابت تغيّر
   * أو أُوقف. انقطاعٌ في الوسط لا يترك سعرًا مرفوعًا مع تكلفة قديمة، فلا يتضاعف الرفع في التشغيل التالي.
   * يعيد معرّفات ما رُفع فعلًا.
   */
  private async writePrices(providerId: string, raises: Raise[]): Promise<Set<string>> {
    const done = new Set<string>();
    for (let i = 0; i < raises.length; i += CHUNK) {
      const chunk = raises.slice(i, i + CHUNK);
      const ok = await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE products p SET "sellPrice" = v.sell, "costPrice" = v.cost, "updatedAt" = now()
          FROM unnest(
            ${chunk.map((r) => r.productId)}::uuid[], ${chunk.map((r) => r.sellPrice)}::numeric[],
            ${chunk.map((r) => r.cost)}::numeric[], ${chunk.map((r) => r.from)}::numeric[]
          ) AS v(id, sell, cost, old)
          WHERE p.id = v.id AND p."sellPrice" = v.old AND p."deletedAt" IS NULL
            AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? 'priceLocked')
          RETURNING p.id`;
        const ok = new Set(rows.map((r) => r.id));
        const fixed = chunk.filter((r) => ok.has(r.productId)).flatMap((r) => r.fixed);
        if (fixed.length) {
          await tx.$executeRaw`
            UPDATE product_prices pp SET "sellPrice" = v.sell, "updatedAt" = now()
            FROM unnest(${fixed.map((f) => f.id)}::uuid[], ${fixed.map((f) => f.to)}::numeric[], ${fixed.map((f) => f.from)}::numeric[]) AS v(id, sell, old)
            WHERE pp.id = v.id AND pp."isActive" = true AND pp."sellPrice" = v.old`;
        }
        const limits = chunk.filter((r) => ok.has(r.productId) && r.limit !== null);
        if (limits.length) {
          await tx.$executeRaw`
            UPDATE product_providers pp SET "providerCost" = v.cost, "updatedAt" = now()
            FROM unnest(${limits.map((r) => r.productId)}::uuid[], ${limits.map((r) => r.limit!)}::numeric[]) AS v(id, cost)
            WHERE pp."productId" = v.id AND pp."providerId" = ${providerId}::uuid AND pp."providerCost" < v.cost`;
        }
        return ok;
      }, { timeout: 120_000 });
      for (const id of ok) done.add(id);
    }
    return done;
  }

  /** آخر تكلفة لما لم يُرفع سعره (قيمة مطلقة: إعادتها لا تضاعف شيئًا). */
  private async writeCosts(costs: Array<{ productId: string; cost: number; locked: boolean }>) {
    for (let i = 0; i < costs.length; i += CHUNK) {
      const c = costs.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE products p SET "costPrice" = v.cost, "updatedAt" = now()
        FROM unnest(${c.map((r) => r.productId)}::uuid[], ${c.map((r) => r.cost)}::numeric[], ${c.map((r) => r.locked)}::boolean[]) AS v(id, cost, locked)
        WHERE p.id = v.id AND p."deletedAt" IS NULL
          AND (NOT v.locked OR COALESCE(p.metadata, '{}'::jsonb) ? 'priceLocked')`;
    }
  }

  /** أقصى تكلفة للشراء التلقائي: تُرفع فقط، ولمنتج غير محذوف. */
  private async writeLimits(providerId: string, limits: Array<{ productId: string; providerCost: number }>) {
    for (let i = 0; i < limits.length; i += CHUNK) {
      const c = limits.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE product_providers pp SET "providerCost" = v.cost, "updatedAt" = now()
        FROM unnest(${c.map((r) => r.productId)}::uuid[], ${c.map((r) => r.providerCost)}::numeric[]) AS v(id, cost), products p
        WHERE pp."productId" = v.id AND pp."providerId" = ${providerId}::uuid AND p.id = pp."productId"
          AND p."deletedAt" IS NULL AND pp."providerCost" < v.cost`;
    }
  }

  /**
   * يضع علامة توقف ويخفي المنتج، على الصف الحالي (لا من لقطة). `when`:
   * - 'locked': فقط ما زال سعره مجمّدًا (إيقاف التجميد)؛
   * - 'ours': فقط ما هو ظاهر أو عليه علامة منّا (ما أخفاه المالك لا يُعلَّم، فلا يُظهره رفعُ العلامة لاحقًا)؛
   * - 'any': كل منتج غير محذوف.
   */
  private async setFlag(ids: string[], key: (typeof STOP_FLAGS)[number], info: Record<string, unknown>, when: 'locked' | 'ours' | 'any') {
    if (!ids.length) return 0;
    const value = JSON.stringify(info);
    const guard = when === 'locked'
      ? Prisma.sql`AND COALESCE(p.metadata, '{}'::jsonb) ? 'priceLocked'`
      : when === 'ours' ? Prisma.sql`AND (p."isActive" = true OR COALESCE(p.metadata, '{}'::jsonb) ?| ${STOP_SQL})` : Prisma.empty;
    let n = 0;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const c = ids.slice(i, i + CHUNK);
      n += await this.prisma.$executeRaw`
        UPDATE products p SET "isActive" = false,
          metadata = COALESCE(p.metadata, '{}'::jsonb) || jsonb_build_object(${key}::text, ${value}::jsonb), "updatedAt" = now()
        WHERE p.id = ANY(${c}::uuid[]) AND p."deletedAt" IS NULL AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? ${key}::text) ${guard}`;
    }
    return n;
  }

  /** يرفع علامة توقف، ويُظهر المنتج فقط إن لم تبقَ عليه علامة أخرى (محسوبة من الصف الحالي). */
  private async clearFlag(ids: string[], key: (typeof STOP_FLAGS)[number]) {
    if (!ids.length) return 0;
    let n = 0;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const c = ids.slice(i, i + CHUNK);
      n += await this.prisma.$executeRaw`
        UPDATE products p SET metadata = p.metadata - ${key}::text,
          "isActive" = NOT ((p.metadata - ${key}::text) ?| ${STOP_SQL}), "updatedAt" = now()
        WHERE p.id = ANY(${c}::uuid[]) AND p."deletedAt" IS NULL AND p.metadata ? ${key}::text`;
    }
    return n;
  }

  /**
   * منتجات مشغّلين لم يعودوا في قائمة Reloadly: تتوقف بعلامة airtimeGone (ما أخفاه المالك يبقى كما هو).
   * رقم المشغّل يُقارن نصًّا، بلا تحويل إلى int: Postgres قد يقيّم الشرط على روابط Reloadly في أقسام أخرى
   * قبل شرط القسم، ورموز بطاقات الهدايا (`gc:<productId>:<القيمة>`) تُفشل التحويل فتسقط المزامنة كلها.
   */
  private async markVanished(providerId: string, seen: Set<number>) {
    const ids = [...seen].map(String);
    return this.prisma.$executeRaw`
      UPDATE products p SET "isActive" = false,
        metadata = COALESCE(p.metadata, '{}'::jsonb) || jsonb_build_object('airtimeGone', jsonb_build_object('reason', 'operator_gone', 'at', now())),
        "updatedAt" = now()
      FROM product_providers pp, categories c
      WHERE pp."productId" = p.id AND pp."providerId" = ${providerId}::uuid AND c.id = p."categoryId" AND c.slug = ${AIRTIME_CATEGORY.slug}
        AND p."deletedAt" IS NULL AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? 'airtimeGone')
        AND (p."isActive" = true OR COALESCE(p.metadata, '{}'::jsonb) ?| ${STOP_SQL})
        AND pp."providerSku" ~ '^[0-9]+:' AND split_part(pp."providerSku", ':', 1) <> ALL(${ids}::text[])`;
  }

  /**
   * هل سلّم Reloadly رمز PIN واحدًا على الأقل من هذا القسم فعلًا؟ بند مسلَّم عبر Reloadly ونتيجته رمز (code)
   * مرجعها رقم عملية Reloadly — لا تسليم يدوي (مرجعه manual) ولا من المخزون (stock:) ولا إيصال وحده.
   */
  private async pinVerified(providerId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ ok: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM order_items oi JOIN products p ON p.id = oi."productId" JOIN categories c ON c.id = p."categoryId"
        WHERE c.slug = ${AIRTIME_CATEGORY.slug} AND p.metadata->>'kind' = 'pin' AND oi.status = 'DELIVERED'
          AND oi."fulfilledByProviderId" = ${providerId}::uuid
          AND EXISTS (
            SELECT 1 FROM order_results r
            WHERE r."orderItemId" = oi.id AND r."resultType" = 'code' AND r."providerRef" ~ '^[0-9]+$'
          )
      ) AS ok`;
    return !!rows[0]?.ok;
  }

  /**
   * يطبّق البوابة على كل القسم، بالصف الحالي في SQL:
   * - مغلقة: كل ظاهر يُحجب بسبب القسم، وتنبيه واحد للمالك؛
   * - مفتوحة: يُرفع الحجب عمّا لا تتجاوز تكلفته نصف الرصيد (ورموز PIN بعد التحقق)، ويُحجب كل ظاهر تتجاوز
   *   تكلفته نصف الرصيد (سعة لطلبات متزامنة). يظهر المرفوع عنه الحجب فقط إن لم تبقَ عليه علامة توقف أخرى؛
   * - مجهولة (الرصيد لم يُقرأ): لا شيء.
   * يعيد عدد المنتجات التي تغيّرت.
   */
  private async applyGate(state: GateState): Promise<number> {
    if (state.open === null) return 0;
    const cat = Prisma.sql`p."categoryId" = (SELECT id FROM categories WHERE slug = ${AIRTIME_CATEGORY.slug}) AND p."deletedAt" IS NULL`;
    if (state.open === false) {
      const held = JSON.stringify({ reason: state.reason, at: new Date().toISOString() });
      const n = await this.prisma.$executeRaw`
        UPDATE products p SET "isActive" = false,
          metadata = COALESCE(p.metadata, '{}'::jsonb) || jsonb_build_object('airtimeHeld', ${held}::jsonb), "updatedAt" = now()
        WHERE ${cat} AND p."isActive" = true`;
      await this.notifyHeld(state.reason);
      return n;
    }
    const balance = state.balance;
    const provider = await this.prisma.provider.findFirst({ where: { code: 'reloadly' }, select: { id: true } });
    const pinOk = provider ? await this.pinVerified(provider.id) : false;
    // نصيب القطعة الواحدة من الرصيد (BALANCE_SHARE)
    const share = Math.round(balance * BALANCE_SHARE * 10_000) / 10_000;
    // أقصى ما قد يُدفع في القطعة: حدّ الشراء عند Reloadly
    const maxCost = Prisma.sql`(SELECT max(pp."providerCost") FROM product_providers pp WHERE pp."productId" = p.id)`;
    const reasons: string[] = [...SECTION_HOLD_REASONS, COST_HOLD, ...(pinOk ? [PIN_HOLD] : [])];
    const releasable = Prisma.sql`ARRAY[${Prisma.join(reasons.map((r) => Prisma.sql`${r}`))}]::text[]`;
    const released = await this.prisma.$executeRaw`
      UPDATE products p SET metadata = p.metadata - 'airtimeHeld',
        "isActive" = NOT ((p.metadata - 'airtimeHeld') ?| ${STOP_SQL}), "updatedAt" = now()
      WHERE ${cat} AND p.metadata ? 'airtimeHeld' AND p.metadata->'airtimeHeld'->>'reason' = ANY(${releasable})
        AND COALESCE(${maxCost}, 0) <= ${share}::numeric`;
    const costHeld = JSON.stringify({ reason: COST_HOLD, at: new Date().toISOString(), balance });
    const held = await this.prisma.$executeRaw`
      UPDATE products p SET "isActive" = false,
        metadata = COALESCE(p.metadata, '{}'::jsonb) || jsonb_build_object('airtimeHeld', ${costHeld}::jsonb), "updatedAt" = now()
      WHERE ${cat} AND p."isActive" = true AND COALESCE(${maxCost}, 0) > ${share}::numeric`;
    if (released) {
      await this.prisma.systemSetting.deleteMany({ where: { key: AIRTIME_HELD_NOTICE_KEY } });
      await this.staff.resolve('supplier.intl_airtime.held').catch(() => undefined);
    }
    return released + held;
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
      body: `${why} المنتجات محجوبة عن الزبائن حتى لا يُباع ما لا يُدفع ثمنه، وتظهر وحدها خلال نصف ساعة من شحن الرصيد ` +
        '(ما تتجاوز تكلفته الرصيد يبقى محجوبًا حتى يكفي). بطاقات الرموز (PIN) تظهر بعد أول تسليم ناجح لرمز. موريتانيا غير مشمولة.',
      link: '/suppliers',
      dedupeKey: 'supplier.intl_airtime.held',
      data: { total, countries: y, reason } as Prisma.InputJsonValue,
    });
    await this.prisma.systemSetting.create({
      data: { key: AIRTIME_HELD_NOTICE_KEY, group: 'providers', value: { at: new Date().toISOString(), reason } as Prisma.InputJsonValue, description: 'أُرسل تنبيه حجب قسم رصيد الدول' },
    });
  }

  /** ملخص تغيّر الأسعار في اليوم (تنبيه واحد): رُفع، توقف، رخص. */
  private async notifyPrices(at: string, c: Counts) {
    if (!c.raised && !c.stopped && !c.dropped && !c.resumed && !c.jumps) return;
    const parts = [
      c.raised ? `رُفع سعر بيع ${c.raised} منتجًا لأن تكلفة Reloadly ارتفعت، فبقي الربح كما كان.` : '',
      c.stopped ? `توقف ${c.stopped} منتجًا سعره مجمّد لأن التكلفة بلغت سعر البيع.` : '',
      c.jumps ? `توقف ${c.jumps} منتجًا قفزت تكلفته أكثر من 3 أضعاف، فلم يُرفع سعره وينتظرك.` : '',
      c.resumed ? `عاد ${c.resumed} منتجًا للبيع بعد نزول التكلفة.` : '',
      c.dropped ? `نزلت تكلفة ${c.dropped} منتجًا؛ لم يُخفَّض أي سعر.` : '',
    ].filter(Boolean);
    await this.staff.notify({
      type: 'supplier.intl_airtime.prices',
      priority: c.jumps ? 'URGENT' : c.stopped ? 'HIGH' : 'NORMAL',
      title: `تغيّر أسعار Reloadly في رصيد الدول`,
      body: parts.join(' '),
      link: '/products',
      dedupeKey: `supplier.intl_airtime.prices:${at.slice(0, 10)}`,
      data: c as unknown as Prisma.InputJsonValue,
    });
  }
}
