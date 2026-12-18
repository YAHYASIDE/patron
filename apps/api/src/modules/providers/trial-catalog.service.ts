import { Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { DeliveryMode, Prisma, ProductType } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { artUrl } from '../../bootstrap/catalog-pack';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { TRIAL_FILL_KEY, TrialModeService } from '../catalog/trial-mode.service';
import { CatalogCensusService, CATEGORIES, withRetry } from './catalog-census.service';
import { CatalogImportService, IMPORT_BATCH } from './catalog-import.service';
import { INTL_CATEGORY } from './intl-cards';
import { ProviderRegistry } from './provider-registry.service';
import { ReloadlyAdapter } from './adapters/reloadly.adapter';
import { pageRows, type Paged, type RlGiftProduct } from './reloadly-census';
import { emptySkips, GIFT_SKU_PREFIX, giftPlan, type GiftOffer, type GiftSkip } from './trial-gift-cards';

/** أقصى دفعات استيراد GamesDrop المتتالية في تعبئة واحدة (500 لكل دفعة). */
const MAX_IMPORT_BATCHES = 40;
const GIFT_PAGE = 200;
const MAX_GIFT_PAGES = 100;
const CHUNK = 200;
/** تعبئة تلقائية (بعد الإقلاع، ثم كل 6 ساعات تُفحص) لا تتكرر في أقل من هذا؛ تشغيل المالك للوضع يعمل فورًا. */
const MIN_GAP_HOURS = 20;
const TICK_MS = 6 * 3600_000;

/**
 * وضع التجربة: يضيف ما يعرضه المورّدون ولم يُستورد بعد، حين يُشغَّل الوضع، وبعد الإقلاع، ومرة يوميًا ما دام مفعّلًا.
 * - GamesDrop (الشحن والبطاقات المقبولة لموريتانيا): الدفعات التي كانت تنتظر زر «أضف الناقص من المورّد»
 *   تُضاف كلها الآن بالطريقة نفسها (ظاهرة، شراء تلقائي بفحص السعر الحي، سعر المورّد + 10%). منتجات عادية
 *   تبقى بعد إطفاء الوضع.
 * - Reloadly (البطاقات): تُضاف بتسليم يدوي وعلامة trialOnly، فلا يُظهرها إلا الوضع ولا يشتريها النظام آليًا.
 *   كل تشغيل يعيد تسعير الموجود منها (التكلفة + 10%) ويعلّم «غير متوفّر» (giftGone) ما لم يعد يُعرض،
 *   ولا يلمس إلا صفوف trialOnly التي لم يغيّر المالك سعرها.
 * لا يحذف شيئًا ولا يشتري شيئًا. كل تشغيل يُسجَّل في سجل التدقيق بأعداده.
 */
@Injectable()
export class TrialCatalogService implements OnApplicationBootstrap {
  private readonly log = new Logger(TrialCatalogService.name);
  private running = false;

  constructor(
    private prisma: PrismaService,
    private census: CatalogCensusService,
    private catalogImport: CatalogImportService,
    private registry: ProviderRegistry,
    private staff: StaffNotificationsService,
    @Optional() private trial?: TrialModeService,
  ) {}

  onApplicationBootstrap() {
    this.trial?.onEnabled(() => {
      void this.fill('switch').catch((e) => this.log.error(`trial fill failed: ${(e as Error).message}`));
    });
    if (process.env.NODE_ENV === 'test') return;
    const run = (source: string) => {
      void this.fill(source).catch((e) => this.log.error(`trial fill failed: ${(e as Error).message}`));
    };
    // بعد الإحصاء والاستيراد التلقائي والأقسام الكبيرة، حتى لا تتزاحم قراءات الكتالوج في الذاكرة؛ ثم يوميًا
    setTimeout(() => run('boot'), 25 * 60_000).unref();
    setInterval(() => run('daily'), TICK_MS).unref();
  }

  /**
   * يحجز التشغيل في قاعدة البيانات (عمليتا الخادم والعامل، أو إقلاع ومؤقّت معًا): التلقائي لا يعمل إن عمل
   * غيره خلال 20 ساعة؛ force (تشغيل المالك للوضع) يعمل دائمًا. true = حُجز لهذا التشغيل.
   */
  private async claim(at: string, source: string, force: boolean): Promise<boolean> {
    const value = JSON.stringify({ at, source, running: true });
    const rows = force
      ? await this.prisma.$queryRaw<Array<{ key: string }>>`
          INSERT INTO system_settings ("key", "value", "group", "description", "isPublic", "updatedAt")
          VALUES (${TRIAL_FILL_KEY}, ${value}::jsonb, 'store', 'وضع التجربة: آخر إضافة لمنتجات الموردين', false, now())
          ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = now()
          RETURNING "key"`
      : await this.prisma.$queryRaw<Array<{ key: string }>>`
          INSERT INTO system_settings ("key", "value", "group", "description", "isPublic", "updatedAt")
          VALUES (${TRIAL_FILL_KEY}, ${value}::jsonb, 'store', 'وضع التجربة: آخر إضافة لمنتجات الموردين', false, now())
          ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = now()
          WHERE (system_settings."value"->>'at') IS NULL
             OR (system_settings."value"->>'at')::timestamptz < now() - make_interval(hours => ${MIN_GAP_HOURS}::int)
          RETURNING "key"`;
    return rows.length > 0;
  }

  async fill(source: string, force = source === 'switch') {
    if (this.running) return { skipped: 'running' as const };
    if (!((await this.trial?.enabled()) ?? false)) return { skipped: 'off' as const };
    this.running = true;
    try {
      const at = new Date().toISOString();
      if (!(await this.claim(at, source, force))) return { skipped: 'recent' as const };
      const gamesdrop = await this.importGamesDrop().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
      const reloadly = await this.importReloadlyGifts(at).catch((e: Error) => ({ error: e.message.slice(0, 200) }));
      const summary = { at, source, gamesdrop, reloadly };
      await this.prisma.systemSetting.update({ where: { key: TRIAL_FILL_KEY }, data: { value: summary as Prisma.InputJsonValue } });
      // سجل تدقيق لكل تشغيل (فاعل النظام): ما أُضيف وما أُعيد تسعيره وما عُلّم غير متوفّر
      await this.prisma.auditLog.create({
        data: { userId: null, action: 'store.trial_fill', entityType: 'SystemSetting', entityId: TRIAL_FILL_KEY, after: summary as Prisma.InputJsonValue },
      });
      const gdCreated = (gamesdrop as { created?: number }).created ?? 0;
      const rlCreated = (reloadly as { created?: number }).created ?? 0;
      const added = gdCreated + rlCreated;
      if (added) {
        await this.staff.notify({
          type: 'store.trial_fill',
          priority: 'NORMAL',
          title: `وضع التجربة: أُضيف ${added} منتجًا من الموردين`,
          body:
            (gdCreated ? `من GamesDrop: ${gdCreated} (ظاهرة بالشراء التلقائي). ` : '') +
            (rlCreated
              ? `بطاقات Reloadly: ${rlCreated}، تظهر في وضع التجربة فقط وتُسلَّم يدويًا (تشتريها أنت من Reloadly بعد الدفع). `
              : '') +
            'أطفئ وضع التجربة من الإعدادات قبل طرح المتجر.',
          link: '/settings',
          dedupeKey: `store.trial_fill:${at.slice(0, 10)}`,
          data: summary as Prisma.InputJsonValue,
        });
      }
      this.log.log(`trial fill ${JSON.stringify(summary)}`);
      return summary;
    } finally {
      this.running = false;
    }
  }

  /** كل ما بقي من دفعات «أضف الناقص من المورّد»، بقراءة واحدة للكتالوج. */
  private async importGamesDrop() {
    const read = await this.census.readCatalog(CATEGORIES);
    if (!read) return { skipped: 'no_provider' as const };
    let created = 0;
    let remaining: number | null = null;
    for (let i = 0; i < MAX_IMPORT_BATCHES; i++) {
      const r = await this.catalogImport.run(null, IMPORT_BATCH, read);
      if (!('created' in r)) return { created, remaining, skipped: r.skipped };
      created += r.created;
      remaining = r.remaining;
      if (!r.created || !r.remaining) break;
    }
    return { created, remaining };
  }

  /** بطاقات Reloadly كلها، صفحةً صفحةً (لا يُحفظ الكتالوج في الذاكرة). */
  private async importReloadlyGifts(at: string) {
    const provider = await this.prisma.provider.findUnique({ where: { code: 'reloadly' }, select: { id: true, isActive: true } });
    if (!provider?.isActive) return { skipped: 'no_provider' as const };
    const { adapter, creds } = await this.registry.credentialsFor(provider.id);
    if (!(adapter instanceof ReloadlyAdapter)) return { skipped: 'no_provider' as const };
    // أسعار حساب التجربة عند Reloadly ليست حقيقية: لا تُعرض للزبائن
    if (adapter.isSandbox(creds)) return { skipped: 'sandbox' as const };

    const existing = await this.prisma.product.findMany({
      where: { sku: { startsWith: GIFT_SKU_PREFIX } },
      select: { id: true, sku: true, sellPrice: true, deletedAt: true, metadata: true },
    });
    const taken = new Set(existing.map((p) => p.sku));
    // ما يُعاد تسعيره: صفوف trialOnly غير محذوفة ولم يغيّر المالك سعرها عمّا وضعه الاستيراد
    const ours = new Map(existing.filter((p) => !p.deletedAt && trialOwned(p)).map((p) => [p.sku, p]));
    const category = await this.prisma.category.upsert({ where: { slug: INTL_CATEGORY.slug }, create: INTL_CATEGORY, update: {}, select: { id: true } });
    const skipped = emptySkips();
    const seen = new Set<string>();
    let created = 0;
    let repriced = 0;
    let pages = 0;
    let complete = false;
    for (let page = 1; page <= MAX_GIFT_PAGES; page++) {
      const res = await withRetry(() =>
        adapter.read<Paged<RlGiftProduct> | RlGiftProduct[]>(creds, 'giftcards', `/products?size=${GIFT_PAGE}&page=${page}`));
      pages++;
      const rows = pageRows(res);
      const plan = giftPlan(rows, taken, at);
      for (const [k, v] of Object.entries(plan.skipped)) skipped[k as GiftSkip] += v;
      for (const o of plan.offers) {
        taken.add(o.sku);
        seen.add(o.sku);
      }
      for (const o of plan.existing) seen.add(o.sku);
      created += await this.create(provider.id, category.id, plan.offers);
      repriced += await this.reprice(provider.id, plan.existing, ours);
      const total = Array.isArray(res) ? 1 : Number(res?.totalPages ?? 0);
      if (!rows.length || Array.isArray(res) || page >= total) {
        complete = true;
        break;
      }
    }
    // لم يعد يُعرض (أو لم يعد يُسعَّر بثقة): «غير متوفّر حاليًا»، فقط بعد قراءة الكتالوج كاملًا
    const gone = complete ? await this.markGone([...ours.values()].filter((p) => !seen.has(p.sku)).map((p) => p.id), at) : 0;
    return { created, repriced, gone, pages, complete, skipped };
  }

  /** يعيد تسعير بطاقات trialOnly الموجودة (التكلفة + 10% مقرّبًا لأعلى) ويرفع علامة giftGone إن عادت. */
  private async reprice(providerId: string, offers: GiftOffer[], ours: Map<string, { id: string; sellPrice: Prisma.Decimal; metadata: Prisma.JsonValue }>) {
    let done = 0;
    for (const o of offers) {
      const row = ours.get(o.sku);
      if (!row) continue;
      const gone = hasKey(row.metadata, 'giftGone');
      if (!gone && Number(row.sellPrice) === o.sell) continue;
      // مشروط بالصف كما قُرئ: ما زال trialOnly وبالسعر نفسه، فلا يُمسّ ما غيّره المالك في الأثناء
      const n = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.$executeRaw`
          UPDATE products SET "sellPrice" = ${o.sell}, "costPrice" = ${o.cost},
            metadata = (COALESCE(metadata, '{}'::jsonb) - 'giftGone')
              || jsonb_build_object('reloadlyGift', COALESCE(metadata->'reloadlyGift', '{}'::jsonb) || jsonb_build_object('sell', ${o.sell}::numeric)),
            "updatedAt" = now()
          WHERE id = ${row.id}::uuid AND "deletedAt" IS NULL AND COALESCE(metadata, '{}'::jsonb) ? 'trialOnly'
            AND NOT (COALESCE(metadata, '{}'::jsonb) ? 'ownerHidden') AND "sellPrice" = ${row.sellPrice}`;
        if (updated) {
          await tx.productProvider.updateMany({ where: { productId: row.id, providerId }, data: { providerCost: o.maxCost } });
        }
        return updated;
      });
      done += n;
    }
    return done;
  }

  private async markGone(ids: string[], at: string) {
    let n = 0;
    for (let i = 0; i < ids.length; i += CHUNK) {
      n += await this.prisma.$executeRaw`
        UPDATE products SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('giftGone', jsonb_build_object('at', ${at}::text)),
          "updatedAt" = now()
        WHERE id = ANY(${ids.slice(i, i + CHUNK)}::uuid[]) AND "deletedAt" IS NULL AND COALESCE(metadata, '{}'::jsonb) ? 'trialOnly'
          AND NOT (COALESCE(metadata, '{}'::jsonb) ? 'giftGone')`;
    }
    return n;
  }

  private async create(providerId: string, categoryId: string, offers: GiftOffer[]) {
    let created = 0;
    for (let i = 0; i < offers.length; i += CHUNK) {
      const chunk = offers.slice(i, i + CHUNK);
      await this.prisma.$transaction(async (tx) => {
        const res = await tx.product.createMany({
          data: chunk.map((o) => ({
            sku: o.sku, nameAr: o.nameAr, nameEn: o.nameEn, description: o.description, type: ProductType.GIFT_CARD, categoryId,
            imageUrl: o.brandSlug ? artUrl(`sup-${o.brandSlug}`) : null, currency: 'USD', maxPerOrder: 5, etaMinutes: 60,
            // تسليم يدوي ومخفي: لا يُظهره إلا وضع التجربة (trialOnly)، ولا يشتريه النظام آليًا
            delivery: DeliveryMode.MANUAL, costPrice: o.cost, sellPrice: o.sell, isActive: false, selfDelivery: false, sortOrder: 1000,
            metadata: o.metadata as Prisma.InputJsonValue,
          })),
          skipDuplicates: true,
        });
        const ids = await tx.product.findMany({ where: { sku: { in: chunk.map((o) => o.sku) } }, select: { id: true, sku: true } });
        const bySku = new Map(chunk.map((o) => [o.sku, o]));
        // ربط بالمورّد بالشراء التلقائي مطفأ: يعرف المالك من أين يشتريه، ويُحسب المنتج قابلًا للتسليم يدويًا
        await tx.productProvider.createMany({
          data: ids.map((p) => {
            const o = bySku.get(p.sku)!;
            return { productId: p.id, providerId, providerSku: o.providerSku, providerCost: o.maxCost, isActive: false };
          }),
          skipDuplicates: true,
        });
        created += res.count;
      }, { timeout: 120_000 });
    }
    return created;
  }
}

const hasKey = (metadata: unknown, key: string) =>
  !!metadata && typeof metadata === 'object' && !Array.isArray(metadata) && (metadata as Record<string, unknown>)[key] !== undefined;

/** صف أضافه وضع التجربة وما زال كما وضعه: trialOnly، لم يخفه المالك، وسعره هو ما سجّله الاستيراد. */
function trialOwned(p: { sellPrice: Prisma.Decimal; metadata: Prisma.JsonValue }): boolean {
  if (!hasKey(p.metadata, 'trialOnly') || hasKey(p.metadata, 'ownerHidden')) return false;
  const gift = (p.metadata as Record<string, unknown>).reloadlyGift as { sell?: unknown } | undefined;
  const recorded = Number(gift?.sell);
  return Number.isFinite(recorded) && Number(p.sellPrice) === recorded;
}
