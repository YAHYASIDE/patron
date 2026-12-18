import { Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { DeliveryMode, Prisma, ProductType } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { artUrl } from '../../bootstrap/catalog-pack';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { TrialModeService } from '../catalog/trial-mode.service';
import { CatalogCensusService, CATEGORIES, withRetry } from './catalog-census.service';
import { CatalogImportService, IMPORT_BATCH } from './catalog-import.service';
import { INTL_CATEGORY } from './intl-cards';
import { ProviderRegistry } from './provider-registry.service';
import { ReloadlyAdapter } from './adapters/reloadly.adapter';
import { pageRows, type Paged, type RlGiftProduct } from './reloadly-census';
import { GIFT_SKU_PREFIX, giftPlan, type GiftSkip } from './trial-gift-cards';

/** نتيجة آخر تعبئة (للوحة الإدارة والتقرير). */
export const TRIAL_FILL_KEY = 'store.trial_show_all.fill';
/** أقصى دفعات استيراد GamesDrop المتتالية في تعبئة واحدة (500 لكل دفعة). */
const MAX_IMPORT_BATCHES = 40;
const GIFT_PAGE = 200;
const MAX_GIFT_PAGES = 100;
const CHUNK = 200;

/**
 * وضع التجربة: يضيف ما يعرضه المورّدون ولم يُستورد بعد، حين يُشغَّل الوضع وبعد كل إقلاع ما دام مفعّلًا.
 * - GamesDrop (الشحن والبطاقات المقبولة لموريتانيا): الدفعات التي كانت تنتظر زر «أضف الناقص من المورّد»
 *   تُضاف كلها الآن بالطريقة نفسها (ظاهرة، شراء تلقائي بفحص السعر الحي، سعر المورّد + 10%).
 * - Reloadly (البطاقات): تُضاف بتسليم يدوي وعلامة trialOnly، فلا يُظهرها إلا الوضع ولا يشتريها النظام آليًا.
 * لا يعدّل منتجًا موجودًا ولا يحذف شيئًا، ولا يشتري شيئًا.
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
    // بعد الإحصاء والاستيراد التلقائي والأقسام الكبيرة، حتى لا تتزاحم قراءات الكتالوج في الذاكرة
    setTimeout(() => {
      void this.fill('boot').catch((e) => this.log.error(`trial fill failed: ${(e as Error).message}`));
    }, 25 * 60_000).unref();
  }

  async fill(source: string) {
    if (this.running) return { skipped: 'running' as const };
    if (!((await this.trial?.enabled()) ?? false)) return { skipped: 'off' as const };
    this.running = true;
    try {
      const at = new Date().toISOString();
      const gamesdrop = await this.importGamesDrop().catch((e: Error) => ({ error: e.message.slice(0, 200) }));
      const reloadly = await this.importReloadlyGifts(at).catch((e: Error) => ({ error: e.message.slice(0, 200) }));
      const summary = { at, source, gamesdrop, reloadly };
      await this.prisma.systemSetting.upsert({
        where: { key: TRIAL_FILL_KEY },
        create: { key: TRIAL_FILL_KEY, group: 'store', value: summary as Prisma.InputJsonValue, description: 'وضع التجربة: آخر إضافة لمنتجات الموردين' },
        update: { value: summary as Prisma.InputJsonValue },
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

    const existing = await this.prisma.product.findMany({ where: { sku: { startsWith: GIFT_SKU_PREFIX } }, select: { sku: true } });
    const taken = new Set(existing.map((p) => p.sku));
    const category = await this.prisma.category.upsert({ where: { slug: INTL_CATEGORY.slug }, create: INTL_CATEGORY, update: {}, select: { id: true } });
    const skipped: Record<GiftSkip, number> = { excluded: 0, currency: 0, no_amounts: 0, no_cost: 0, too_expensive: 0, taken: 0, bad_row: 0 };
    let created = 0;
    let pages = 0;
    for (let page = 1; page <= MAX_GIFT_PAGES; page++) {
      const res = await withRetry(() =>
        adapter.read<Paged<RlGiftProduct> | RlGiftProduct[]>(creds, 'giftcards', `/products?size=${GIFT_PAGE}&page=${page}`));
      pages++;
      const rows = pageRows(res);
      const plan = giftPlan(rows, taken, at);
      for (const [k, v] of Object.entries(plan.skipped)) skipped[k as GiftSkip] += v;
      for (const o of plan.offers) taken.add(o.sku);
      created += await this.create(provider.id, category.id, plan.offers);
      const total = Array.isArray(res) ? 1 : Number(res?.totalPages ?? 0);
      if (!rows.length || Array.isArray(res) || page >= total) break;
    }
    return { created, pages, skipped };
  }

  private async create(providerId: string, categoryId: string, offers: ReturnType<typeof giftPlan>['offers']) {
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
