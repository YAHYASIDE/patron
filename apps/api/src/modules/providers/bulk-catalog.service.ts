import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { DeliveryMode, Prisma, ProductType } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { artUrl } from '../../bootstrap/catalog-pack';
import { regionAr } from '../../bootstrap/supplier-names';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { CatalogCensusService, CATEGORIES } from './catalog-census.service';
import type { CensusOffer } from './catalog-census';
import { cardBrand, INTL_CATEGORY, INTL_PER_DAY, intlArea, intlNames, intlPlan, nameCountry } from './intl-cards';
import {
  KEY_SKU_PREFIX, KEYS_CATEGORY, KEYS_PER_DAY, keyArea, keyCountry, keyGame, keyNames, keyRegion, keysPlan, keysPriceCheck, keysPrune, platformOf,
  type KeysPriceCheck,
} from './game-keys';
import { hasMetaKey, priceLockOf, usd, type FollowContext } from './price-follow';
import { currencyStepsOf, usdRatesOf } from './price-context';
import { PRICE_WATCH_KEY, readSettings } from './price-watch';
import { TrialModeService } from '../catalog/trial-mode.service';

export const BULK_KEY = 'supplier.bulk_catalog';
/** أقسام آلاف المنتجات: تُفحص أسعارها من الكتالوج يوميًا، ولا يحمّلها المتجر كاملة. */
export const BULK_CATEGORIES = [KEYS_CATEGORY.slug, INTL_CATEGORY.slug];
/** صفحات الكتالوج الكامل (1000 عرض للصفحة): GamesDrop يعرض قرابة 100 ألف عرض. */
const ALL_PAGES = 150;
/** منتجات تُكتب في استعلام واحد. */
const CHUNK = 500;
/**
 * روابط تُقرأ في صفحة واحدة. Prisma يجلب المنتج وأسعاره الثابتة بقائمة معرّفات (IN) فيها كل روابط الصفحة،
 * وPostgres لا يقبل أكثر من 32767 متغيّرًا في الاستعلام: قراءة الأقسام الكبيرة (عشرات الآلاف) دفعةً واحدة تفشل.
 */
const LINK_PAGE = 5000;
/** لا يعمل مرتين في أقل من هذا (إعادة تشغيل الخدمة + المهمة اليومية). */
const MIN_GAP_MS = 20 * 3600_000;
/**
 * علامة محاولة تُكتب قبل قراءة الكتالوج وتُحذف بعد انتهائها، نجحت أو فشلت. بقاؤها يعني أن العملية
 * ماتت أثناء التشغيل (نفاد الذاكرة غالبًا): لا يُعاد خلال ATTEMPT_GAP_MS، وإلا أعادتها المهمة
 * المعلّقة في BullMQ ومؤقّت الإقلاع بعد كل إعادة تشغيل فتدور الخدمة في حلقة انهيار.
 */
export const BULK_ATTEMPT_KEY = 'supplier.bulk_catalog.attempt';
const ATTEMPT_GAP_MS = 6 * 3600_000;
/**
 * في وضع التجربة (إظهار كل منتجات الموردين) لا سقف يومي: يُضاف كل ما بقي في تشغيل واحد. هي نفسها
 * المنتجات التي كانت ستُضاف ظاهرة في الأيام التالية (طلب المالك 17 ديسمبر: «أضف أكثر ما يمكن»)، فلا تُخفى بإطفاء الوضع.
 */
export const TRIAL_PER_RUN = 100_000;
/** أول فحص لجودة المفاتيح (يُخفي ما أُضيف قبله دون انتظار التشغيل اليومي). */
const QUALITY_KEY = 'supplier.keys_quality.v1';
/** أول تجميع للبطاقات تحت علاماتها وللمفاتيح تحت ألعابها (metadata.cardBrand) لما أُضيف قبله. */
const CARD_BRANDS_KEY = 'supplier.card_brands.v3';
/**
 * أول تصحيح لدول البطاقات والمفاتيح التي يكتب المورّد دولتها في اسم العرض ومنطقتها «Other» أو قارة
 * («Steam Wallet USD 2 Gift Card HN - Steam - Other» ← هندوراس، لا «دول محددة»).
 */
const NAME_COUNTRIES_KEY = 'supplier.name_countries.v1';

/** يقرأ كل الصفوف صفحةً صفحة بترتيب المعرّف (`after`: آخر معرّف في الصفحة السابقة). */
async function readPaged<T extends { id: string }>(page: (after: string | undefined) => Promise<T[]>, size = LINK_PAGE): Promise<T[]> {
  const out: T[] = [];
  let after: string | undefined;
  for (;;) {
    const rows = await page(after);
    for (const r of rows) out.push(r);
    if (rows.length < size) return out;
    after = rows[rows.length - 1].id;
  }
}

/** شرط صفحة الروابط وترتيبها لـ readPaged. */
const linkPage = (after: string | undefined) => ({
  where: after ? { id: { gt: after } } : {}, orderBy: { id: 'asc' as const }, take: LINK_PAGE,
});

type NewProduct = {
  offerId: string; sku: string; nameAr: string; nameEn: string; description: string; imageUrl: string | null;
  type: ProductType; cost: number; sell: number; maxCost: number; metadata: Prisma.InputJsonValue;
};

/**
 * أقسام المورّد الكبيرة (مفاتيح الألعاب، بطاقات الدول الأخرى). كل يوم يُقرأ كتالوج المورّد مرة:
 * يُفحص سعر كل منتج مضاف من القائمة نفسها (يُوقف ما نفد ويعيد ما رجع، ويرفع سعر بيع ما غلا ليحفظ الربح،
 * ولا يوقف بسبب السعر إلا منتجًا جمّد المالك سعر بيعه وبلغت تكلفته ذلك السعر)،
 * ثم تُضاف دفعة جديدة من كل قسم حتى تكتمل. لا يشتري شيئًا: الشراء بعد دفع زبون فقط، وبفحص
 * السعر الحي قبله.
 */
@Injectable()
export class BulkCatalogService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(BulkCatalogService.name);
  private running = false;
  /** علامة محاولة كتبتها هذه العملية ولم تُحذف بعد. */
  private attemptOpen = false;

  constructor(
    private prisma: PrismaService,
    private census: CatalogCensusService,
    private staff: StaffNotificationsService,
    @Optional() private trial?: TrialModeService,
  ) {}

  /** أول دفعة بعد النشر دون انتظار المهمة اليومية، بعد إحصاء الكتالوج والإضافات الأخرى. */
  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => {
      void this.run('boot').catch((e) => this.log.error(`bulk catalog failed: ${(e as Error).message}`));
    }, 8 * 60_000).unref();
  }

  /**
   * إيقاف منظّم (نشر جديد يرسل SIGTERM): المحاولة لم تمت بنفاد الذاكرة، فلا داعي
   * لحجب الدفعة التالية ست ساعات. موت العملية الفعلي (SIGKILL) لا يصل هنا فتبقى العلامة.
   */
  async onModuleDestroy() {
    if (!this.attemptOpen) return;
    try {
      await this.prisma.systemSetting.deleteMany({ where: { key: BULK_ATTEMPT_KEY } });
      this.attemptOpen = false;
    } catch (e) {
      this.log.warn(`bulk catalog attempt marker not cleared on shutdown: ${(e as Error).message}`);
    }
  }

  async run(source: 'boot' | 'schedule', limits = { keys: KEYS_PER_DAY, intl: INTL_PER_DAY }) {
    if (this.running) return { skipped: 'running' as const };
    this.running = true;
    try {
      const last = await this.prisma.systemSetting.findUnique({ where: { key: BULK_KEY } });
      const at = (last?.value as { at?: string } | null)?.at;
      if (at && Date.now() - Date.parse(at) < MIN_GAP_MS) {
        // فحص جديد للعلامات لا ينتظر التشغيل التالي: قراءة واحدة للفحص وحده
        // وكذلك فحص جودة المفاتيح أول مرة: لا تبقى المفاتيح المجهولة الغالية ظاهرة يومًا كاملًا
        // وتجميع البطاقات تحت علاماتها أول مرة
        const quality = !(await this.prisma.systemSetting.findUnique({ where: { key: QUALITY_KEY } }));
        const brands = !(await this.prisma.systemSetting.findUnique({ where: { key: CARD_BRANDS_KEY } }));
        // وتصحيح الدول من أسماء العروض أول مرة
        const countries = !(await this.prisma.systemSetting.findUnique({ where: { key: NAME_COUNTRIES_KEY } }));
        if (quality || brands || countries || (await this.census.hasPendingChecks())) {
          if (await this.recentAttempt()) return { skipped: 'recent_attempt' as const };
          await this.attempt(source, async () => {
            const read = await this.census.readCatalog([...CATEGORIES, null], ALL_PAGES);
            if (read) {
              await this.census.brandChecks(read.provider.id, read.unique);
              if (quality) await this.pruneKeys(read.provider.id, read.unique);
              if (brands) await this.brandCards(read.provider.id, read.unique);
              if (countries) await this.nameCountries(read.provider.id, read.unique);
            }
          });
        }
        return { skipped: 'recent' as const };
      }
      if (await this.recentAttempt()) return { skipped: 'recent_attempt' as const };
      const all = (await this.trial?.enabled()) ?? false;
      const caps = all ? { keys: Math.max(limits.keys, TRIAL_PER_RUN), intl: Math.max(limits.intl, TRIAL_PER_RUN) } : limits;
      return await this.attempt(source, () => this.runOnce(source, caps));
    } finally {
      this.running = false;
    }
  }

  /** محاولة سابقة لم تنتهِ (لم تُحذف علامتها) وبدأت قبل أقل من ست ساعات. */
  private async recentAttempt() {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: BULK_ATTEMPT_KEY } });
    const at = (row?.value as { at?: string } | null)?.at;
    if (!at || Date.now() - Date.parse(at) >= ATTEMPT_GAP_MS) return false;
    this.log.warn(`bulk catalog skipped: an attempt started at ${at} did not finish (the process probably died)`);
    return true;
  }

  /** يكتب علامة المحاولة، يشغّل العمل، ثم يحذفها. موت العملية في الوسط يُبقيها. */
  private async attempt<T>(source: string, work: () => Promise<T>): Promise<T> {
    const value = { at: new Date().toISOString(), source } as Prisma.InputJsonValue;
    await this.prisma.systemSetting.upsert({
      where: { key: BULK_ATTEMPT_KEY },
      create: { key: BULK_ATTEMPT_KEY, group: 'providers', value, description: 'محاولة جارية لأقسام المورّد الكبيرة' },
      update: { value },
    });
    this.attemptOpen = true;
    try {
      return await work();
    } finally {
      await this.prisma.systemSetting.deleteMany({ where: { key: BULK_ATTEMPT_KEY } });
      this.attemptOpen = false;
    }
  }

  private async runOnce(source: string, limits: { keys: number; intl: number }) {
    const read = await this.census.readCatalog([...CATEGORIES, null], ALL_PAGES);
    if (!read) return { skipped: 'no_provider' as const };
    const { provider, unique } = read;
    const at = new Date().toISOString();
    // فحوص العلامات المطلوبة (مرة لكل فحص) من القراءة نفسها
    await this.census.brandChecks(provider.id, unique).catch((e) => this.log.warn(`brand checks failed: ${(e as Error).message}`));

    // 1) أسعار ما أُضيف في الأقسام الكبيرة (قاعدة المالك: ارتفاع السعر يرفع سعر البيع، لا يوقف المنتج)
    const { keyLinks, pruned } = await this.pruneKeys(provider.id, unique);
    const prunedSet = new Set(pruned);
    const ctx = await this.priceContext(keyLinks);
    const check = keysPriceCheck(unique, keyLinks.filter((l) => !prunedSet.has(l.productId)), ctx);
    const raisedDone = await this.applyPriceCheck(provider.id, check);
    const names = new Map(keyLinks.map((l) => [l.productId, l.name]));

    // 2) دفعات جديدة؛ ما أُضيف مرة لا يعود ولو حُذف
    const skus = await this.prisma.product.findMany({
      where: { OR: [{ sku: { startsWith: 'GD-' } }, { sku: { contains: '-GD' } }, { sku: { startsWith: KEY_SKU_PREFIX } }] },
      select: { sku: true },
    });
    const takenKeys = new Set(skus.filter((p) => p.sku.startsWith(KEY_SKU_PREFIX)).map((p) => p.sku.slice(p.sku.lastIndexOf('-') + 1)));
    const takenCards = new Set(skus.filter((p) => !p.sku.startsWith(KEY_SKU_PREFIX)).map((p) => /(?:^|-)GD-?(.+)$/.exec(p.sku)?.[1]).filter((x): x is string => !!x));

    const keys = keysPlan(unique, takenKeys, limits.keys);
    const keyImage = artUrl('pc-key');
    const keysCreated = await this.create(provider.id, KEYS_CATEGORY, keys.offers.map((o) => ({
      offerId: o.offerId, sku: o.sku, nameAr: o.nameAr, nameEn: o.nameEn, description: o.description,
      imageUrl: keyImage, type: ProductType.LICENSE, cost: o.cost, sell: o.sell, maxCost: o.maxCost,
      metadata: { gamesdropKey: { region: o.region, at }, cardBrand: o.game, area: o.area },
    })));

    const intl = intlPlan(unique, takenCards, limits.intl);
    const intlCreated = await this.create(provider.id, INTL_CATEGORY, intl.offers.map((o) => ({
      offerId: o.offerId, sku: 'GD-' + o.offerId, nameAr: o.nameAr, nameEn: o.nameEn, description: o.description,
      imageUrl: o.brandSlug ? artUrl(`sup-${o.brandSlug}`) : null, type: ProductType.GIFT_CARD,
      cost: o.cost, sell: o.sell, maxCost: o.maxCost, metadata: { gamesdropImport: { region: o.region, intl: true, at }, cardBrand: o.brand, area: o.area },
    })));

    await this.brandCards(provider.id, unique);
    await this.nameCountries(provider.id, unique);

    const summary = {
      at, source,
      keys: { created: keysCreated, total: keys.total, remaining: keys.remaining },
      intl: { created: intlCreated, total: intl.total, remaining: intl.remaining },
      paused: check.pause.length, resumed: check.resume.length, pruned: pruned.length, checked: keyLinks.length,
      raised: raisedDone, dropped: check.dropped, stopped: check.stop.filter((r) => r.kind === 'locked').length,
      jumped: check.stop.filter((r) => r.kind === 'jump').length, thin: check.thin, limitRaised: check.limits.length,
      raisedExamples: check.raise.slice(0, 20).map((r) => ({ productId: r.productId, from: r.from, to: r.sellPrice, cost: r.cost, lastCost: r.lastCost })),
    };
    await this.prisma.systemSetting.upsert({
      where: { key: BULK_KEY },
      create: { key: BULK_KEY, group: 'providers', value: summary as Prisma.InputJsonValue, description: 'أقسام المورّد الكبيرة: مفاتيح الألعاب وبطاقات الدول الأخرى' },
      update: { value: summary as Prisma.InputJsonValue },
    });
    await this.prisma.auditLog.create({
      data: { userId: null, action: 'providers.bulk_catalog', entityType: 'Provider', entityId: provider.id, after: summary as Prisma.InputJsonValue },
    });
    const created = keysCreated + intlCreated;
    const lockedStops = check.stop.filter((r) => r.kind === 'locked');
    const jumps = check.stop.filter((r) => r.kind === 'jump');
    const priced = raisedDone + check.dropped + check.stop.length + check.resume.length;
    if (created || check.pause.length || pruned.length || priced) {
      // رسالة واحدة لكل تشغيل مهما كثرت المنتجات، مع أمثلة قليلة
      const remaining = keys.remaining + intl.remaining;
      const examples = check.raise.slice(0, 3).map((r) => `${names.get(r.productId) ?? r.productId} (${usd(r.from)} ← ${usd(r.sellPrice)})`).join('، ');
      const nameList = (rows: typeof check.stop) => rows.slice(0, 3).map((r) => names.get(r.productId) ?? r.productId).join('، ');
      await this.staff.notify({
        type: 'supplier.bulk_catalog',
        // توقّف منتج سعره مجمّد لأن التكلفة بلغت سعر البيع: عاجل
        priority: check.stop.length ? 'URGENT' : 'NORMAL',
        title: created
          ? `أُضيف ${created} منتجًا من المورّد (مفاتيح الألعاب وبطاقات الدول الأخرى)`
          : `تحديث أسعار وتوفّر منتجات المورّد الكبيرة`,
        body:
          (created ? `مفاتيح الألعاب: ${keysCreated}، بطاقات الدول الأخرى: ${intlCreated}. ظاهرة وتُشترى تلقائيًا بعد الدفع، بسعر المورّد + 10%. ` : '') +
          (remaining ? `بقي ${remaining} تُضاف في الأيام التالية. ` : '') +
          (raisedDone ? `رُفع سعر بيع ${raisedDone} منتجًا لأن سعر المورّد ارتفع (أو نزل سعر البيع بالدولار بسبب سعر الصرف)، ليبقى الربح كما كان، منها: ${examples}. عدّلها من صفحة المنتج إن أردت. ` : '') +
          (check.dropped ? `انخفض سعر المورّد لـ ${check.dropped} منتجًا ولم تُخفَّض أسعار بيعها (ربحك فيها زاد). ` : '') +
          (lockedStops.length ? `توقف بيع ${lockedStops.length} منتجًا سعرها مجمّد لأن سعر الشراء بلغ سعر البيع: ${nameList(lockedStops)}. ` : '') +
          (jumps.length ? `توقف بيع ${jumps.length} منتجًا قفز سعر مورّدها أكثر من 3 أضعاف (قد يكون العرض تغيّر)، فلم تُرفع أسعارها وتنتظرك: ${nameList(jumps)}. ` : '') +
          (check.thin ? `${check.thin} منتجًا سعرها مجمّد وربحها تحت الحد الأدنى، والبيع مستمر. ` : '') +
          (check.resume.length ? `عاد ${check.resume.length} منتجًا للبيع (رجع عند المورّد أو أُعيد بالقاعدة الجديدة). ` : '') +
          (check.pause.length ? `أُوقف ${check.pause.length} منتجًا نفد أو اختفى عند المورّد، ويعود وحده إن رجع. ` : '') +
          (pruned.length ? `أُخفي ${pruned.length} مفتاحًا لألعاب مجهولة بأسعار مبالغ فيها.` : ''),
        link: '/products',
        dedupeKey: `supplier.bulk_catalog:${at.slice(0, 10)}`,
        data: summary as Prisma.InputJsonValue,
      });
    }
    this.log.log(`bulk catalog ${JSON.stringify(summary)}`);
    return summary;
  }

  /** أسعار الصرف وخطوات التقريب والحد الأدنى للربح (إعدادات الفحص اليومي) لقاعدة متابعة السعر. */
  private async priceContext(links: Array<{ price: { fixed: Array<{ currencyCode: string }> } }>): Promise<FollowContext> {
    const codes = [...new Set(links.flatMap((l) => l.price.fixed.map((f) => f.currencyCode)))];
    const [rates, steps, setting] = await Promise.all([
      usdRatesOf(this.prisma, codes),
      currencyStepsOf(this.prisma, codes),
      this.prisma.systemSetting.findUnique({ where: { key: PRICE_WATCH_KEY } }),
    ]);
    return { rates, steps, minMarginPercent: readSettings(setting?.value).minMarginPercent };
  }

  /**
   * يكتب نتيجة فحص الأسعار بالجملة (500 في كل استعلام): الإيقاف والعودة، الأسعار المرفوعة، آخر سعر مورّد،
   * وأقصى تكلفة للشراء التلقائي. كل استعلام يتخطّى المحذوف. الرفع يكتب سعر البيع والتكلفة الجديدة معًا في
   * استعلام واحد (ومعهما الأسعار الثابتة وحدّ الشراء في المعاملة نفسها)، فانقطاعٌ في الوسط لا يجعل التشغيل
   * التالي يرى «غلاءً» جديدًا فيضرب السعر مرة ثانية. ولا يُرفع ما جُمّد سعره أو غيّر المالك سعره أثناء التشغيل.
   * يعيد عدد ما رُفع فعلًا.
   */
  private async applyPriceCheck(providerId: string, check: KeysPriceCheck): Promise<number> {
    for (let i = 0; i < check.pause.length; i += CHUNK) {
      const ids = check.pause.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE products SET "isActive" = false, metadata = COALESCE(metadata, '{}'::jsonb) || '{"keyPaused": true}'::jsonb, "updatedAt" = now()
        WHERE id = ANY(${ids}::uuid[]) AND "deletedAt" IS NULL`;
    }
    const at = new Date().toISOString();
    for (let i = 0; i < check.stop.length; i += CHUNK) {
      const chunk = check.stop.slice(i, i + CHUNK);
      const keys = chunk.map((r) => (r.kind === 'jump' ? 'priceJumpStop' : 'lockedStop'));
      const info = chunk.map((r) => JSON.stringify(
        r.kind === 'jump' ? { at, cost: r.cost, lastCost: r.lastCost, sellUsd: r.sellUsd } : { at, cost: r.cost, sellUsd: r.sellUsd },
      ));
      // قفزة السعر الكبيرة تُسجَّل تكلفتها الجديدة: حين يعيد المالك المنتج لا يراها الفحص قفزة مرة أخرى
      const costs = chunk.map((r) => (r.kind === 'jump' ? r.cost : null));
      await this.prisma.$executeRaw`
        UPDATE products p SET "isActive" = false, "costPrice" = COALESCE(v.cost, p."costPrice"),
          metadata = (COALESCE(p.metadata, '{}'::jsonb) - 'keyPaused') || jsonb_build_object(v.key, v.info::jsonb), "updatedAt" = now()
        FROM unnest(${chunk.map((r) => r.productId)}::uuid[], ${keys}::text[], ${info}::text[], ${costs}::numeric[]) AS v(id, key, info, cost)
        WHERE p.id = v.id AND p."deletedAt" IS NULL`;
    }
    for (let i = 0; i < check.resume.length; i += CHUNK) {
      const ids = check.resume.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE products SET "isActive" = true, metadata = metadata - 'keyPaused' - 'lockedStop' - 'autoFrozen', "updatedAt" = now()
        WHERE id = ANY(${ids}::uuid[]) AND "deletedAt" IS NULL`;
    }
    const limitOf = new Map(check.limits.map((l) => [l.productId, l.providerCost]));
    let raised = 0;
    for (let i = 0; i < check.raise.length; i += CHUNK) {
      const chunk = check.raise.slice(i, i + CHUNK);
      raised += await this.prisma.$transaction(async (tx) => {
        // السعر والتكلفة معًا، وفقط إن بقي السعر كما قُرئ ولم يُجمَّد ولم يُحذف
        const done = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE products p SET "sellPrice" = v.sell, "costPrice" = v.cost, "updatedAt" = now()
          FROM unnest(
            ${chunk.map((r) => r.productId)}::uuid[], ${chunk.map((r) => r.sellPrice)}::numeric[],
            ${chunk.map((r) => r.cost)}::numeric[], ${chunk.map((r) => r.from)}::numeric[]
          ) AS v(id, sell, cost, old)
          WHERE p.id = v.id AND p."sellPrice" = v.old AND p."deletedAt" IS NULL
            AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? 'priceLocked')
          RETURNING p.id`;
        const ok = new Set(done.map((r) => r.id));
        const fixed = chunk.filter((r) => ok.has(r.productId)).flatMap((r) => r.fixed);
        if (fixed.length) {
          await tx.$executeRaw`
            UPDATE product_prices pp SET "sellPrice" = v.sell, "updatedAt" = now()
            FROM unnest(${fixed.map((f) => f.id)}::uuid[], ${fixed.map((f) => f.to)}::numeric[], ${fixed.map((f) => f.from)}::numeric[]) AS v(id, sell, old)
            WHERE pp.id = v.id AND pp."isActive" = true AND pp."sellPrice" = v.old`;
        }
        const limits = chunk.filter((r) => ok.has(r.productId) && limitOf.has(r.productId));
        if (limits.length) {
          await tx.$executeRaw`
            UPDATE product_providers pp SET "providerCost" = v.cost, "updatedAt" = now()
            FROM unnest(${limits.map((r) => r.productId)}::uuid[], ${limits.map((r) => limitOf.get(r.productId)!)}::numeric[]) AS v(id, cost)
            WHERE pp."productId" = v.id AND pp."providerId" = ${providerId}::uuid`;
        }
        return ok.size;
      }, { timeout: 120_000 });
    }
    // التكلفة وحدّ الشراء لما لم يُرفع سعره (ما رُفع كُتب معه أعلاه، وما تخطّاه الرفع يُعاد في التشغيل التالي)
    const raising = new Set(check.raise.map((r) => r.productId));
    const jumped = new Set(check.stop.filter((s) => s.kind === 'jump').map((s) => s.productId));
    const costs = check.costs.filter((c) => !raising.has(c.productId) && !jumped.has(c.productId));
    for (let i = 0; i < costs.length; i += CHUNK) {
      const chunk = costs.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE products p SET "costPrice" = v.cost, "updatedAt" = now()
        FROM unnest(${chunk.map((r) => r.productId)}::uuid[], ${chunk.map((r) => r.cost)}::numeric[]) AS v(id, cost)
        WHERE p.id = v.id AND p."deletedAt" IS NULL`;
    }
    const limits = check.limits.filter((l) => !raising.has(l.productId));
    for (let i = 0; i < limits.length; i += CHUNK) {
      const chunk = limits.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE product_providers pp SET "providerCost" = v.cost, "updatedAt" = now()
        FROM unnest(${chunk.map((r) => r.productId)}::uuid[], ${chunk.map((r) => r.providerCost)}::numeric[]) AS v(id, cost)
        WHERE pp."productId" = v.id AND pp."providerId" = ${providerId}::uuid`;
    }
    return raised;
  }

  /**
   * روابط الأقسام الكبيرة، مع إخفاء المفاتيح التي لا تستحق الظهور (مجهولة غالية أو عشوائية أو بسعر شاذ)
   * بعلامة keyPruned: لا تُحذف، ولا يعيدها فحص الأسعار.
   */
  private async pruneKeys(providerId: string, unique: CensusOffer[]) {
    const links = await readPaged((after) => {
      const page = linkPage(after);
      return this.prisma.productProvider.findMany({
        ...page,
        where: { ...page.where, providerId, product: { deletedAt: null, category: { slug: { in: BULK_CATEGORIES } } } },
        select: {
          id: true, productId: true, providerSku: true, providerCost: true,
          product: {
            select: {
              isActive: true, metadata: true, nameAr: true, sellPrice: true, costPrice: true, discountPercent: true,
              prices: { where: { isActive: true }, select: { id: true, currencyCode: true, sellPrice: true } },
            },
          },
        },
      });
    });
    const keyLinks = links.map((l) => {
      const m = l.product.metadata;
      const lockedStop = hasMetaKey(m, 'lockedStop');
      const oldFreeze = hasMetaKey(m, 'autoFrozen');
      return {
        productId: l.productId, providerSku: l.providerSku, maxCost: Number(l.providerCost), isActive: l.product.isActive,
        pausedByUs: hasMetaKey(m, 'keyPaused') || lockedStop || oldFreeze,
        name: l.product.nameAr,
        price: {
          sellPrice: Number(l.product.sellPrice), discountPercent: l.product.discountPercent,
          fixed: l.product.prices.map((f) => ({ id: f.id, currencyCode: f.currencyCode, sellPrice: Number(f.sellPrice) })),
          lastCost: l.product.costPrice !== null ? Number(l.product.costPrice) : null,
          providerCost: Number(l.providerCost), locked: !!priceLockOf(m), lockedStop, oldFreeze,
        },
      };
    });
    const pruned = keysPrune(unique, keyLinks);
    for (let i = 0; i < pruned.length; i += CHUNK) {
      const ids = pruned.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE products SET "isActive" = false, metadata = (COALESCE(metadata, '{}'::jsonb) - 'keyPaused') || '{"keyPruned": true}'::jsonb, "updatedAt" = now()
        WHERE id = ANY(${ids}::uuid[])`;
    }
    const value = { at: new Date().toISOString(), pruned: pruned.length } as Prisma.InputJsonValue;
    await this.prisma.systemSetting.upsert({
      where: { key: QUALITY_KEY },
      create: { key: QUALITY_KEY, group: 'providers', value, description: 'إخفاء مفاتيح الألعاب المجهولة الغالية' },
      update: { value },
    });
    if (pruned.length) this.log.log(`keys pruned ${pruned.length}`);
    return { keyLinks, pruned };
  }

  /**
   * بطاقات ومفاتيح بلا منطقة (أُضيفت قبل ذلك): تُعطى metadata.cardBrand من اسم المورّد، فتظهر البطاقة
   * تحت علامتها (أديداس، نتفليكس…) والمفتاح تحت لعبته، وmetadata.area (عالمي، أوروبا، أستراليا…)
   * لتُعرض مناطق كل علامة بأعلامها.
   */
  private async brandCards(providerId: string, unique: CensusOffer[]) {
    const links = await readPaged((after) => {
      const page = linkPage(after);
      return this.prisma.productProvider.findMany({
        ...page,
        where: {
          ...page.where,
          providerId,
          product: { deletedAt: null, category: { slug: { in: [INTL_CATEGORY.slug, KEYS_CATEGORY.slug] } }, NOT: { metadata: { path: ['area'], not: Prisma.AnyNull } } },
        },
        select: { id: true, productId: true, providerSku: true, product: { select: { sku: true } } },
      });
    });
    const bySku = new Map<string, CensusOffer>();
    for (const r of unique) if (!bySku.has(r.sku)) bySku.set(r.sku, r);
    const rows = links.flatMap((l) => {
      const o = bySku.get(l.providerSku);
      if (!o) return [];
      const key = l.product.sku.startsWith(KEY_SKU_PREFIX);
      const group = key ? keyGame(o) : cardBrand(o);
      const area = key ? keyArea(o) : intlArea(o);
      return [{ id: l.productId, brand: JSON.stringify(group), area: JSON.stringify(area) }];
    });
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE products p SET metadata = COALESCE(p.metadata, '{}'::jsonb) || jsonb_build_object('cardBrand', v.brand::jsonb, 'area', v.area::jsonb), "updatedAt" = now()
        FROM unnest(${chunk.map((r) => r.id)}::uuid[], ${chunk.map((r) => r.brand)}::text[], ${chunk.map((r) => r.area)}::text[]) AS v(id, brand, area)
        WHERE p.id = v.id`;
    }
    const value = { at: new Date().toISOString(), branded: rows.length } as Prisma.InputJsonValue;
    await this.prisma.systemSetting.upsert({
      where: { key: CARD_BRANDS_KEY },
      create: { key: CARD_BRANDS_KEY, group: 'providers', value, description: 'تجميع البطاقات تحت علاماتها والمفاتيح تحت ألعابها' },
      update: { value },
    });
    if (rows.length) this.log.log(`card brands ${rows.length}`);
    return rows.length;
  }

  /**
   * بطاقات ومفاتيح أُضيفت قبل قراءة الدولة من اسم العرض: تُعطى دولتها في الاسمين والوصف وmetadata.area
   * («رصيد ستيم 10$ (أفريقيا)» ← «(المغرب)»). الاسم يُعاد فقط إن كان كما كتبه الاستيراد (لم يعدّله المالك).
   * لا يمسّ السعر ولا التكلفة ولا الظهور. يُعاد كل تشغيل ولا يكتب إلا ما تغيّر.
   */
  private async nameCountries(providerId: string, unique: CensusOffer[]) {
    const links = await readPaged((after) => {
      const page = linkPage(after);
      return this.prisma.productProvider.findMany({
        ...page,
        where: { ...page.where, providerId, product: { deletedAt: null, category: { slug: { in: BULK_CATEGORIES } } } },
        select: { id: true, productId: true, providerSku: true, product: { select: { sku: true, nameAr: true, metadata: true } } },
      });
    });
    const bySku = new Map<string, CensusOffer>();
    for (const r of unique) if (!bySku.has(r.sku)) bySku.set(r.sku, r);
    const rows = links.flatMap((l) => {
      const o = bySku.get(l.providerSku);
      if (!o) return [];
      const isKey = l.product.sku.startsWith(KEY_SKU_PREFIX);
      const platform = isKey ? platformOf(o) : null;
      if (isKey && !platform) return [];
      const country = platform ? keyCountry(o, platform) : nameCountry(o);
      if (!country) return [];
      const names = platform ? keyNames(o, platform, country) : intlNames(o, country);
      const before = platform ? keyNames(o, platform, null) : intlNames(o, null);
      const wide = platform ? regionAr(keyRegion(o.region)) : regionAr(o.region);
      // اسم الاستيراد السابق: كما يُحسب الآن بالمنطقة وحدها، أو منتهٍ بالمنطقة بين قوسين (أسماء أقدم)
      const imported = l.product.nameAr === before.nameAr || (!!wide && l.product.nameAr.endsWith(` (${wide})`));
      const rename = imported && l.product.nameAr !== names.nameAr;
      const area = (l.product.metadata as { area?: { code?: unknown; ar?: unknown } } | null)?.area;
      if (!rename && area?.code === country.code && area?.ar === country.ar) return [];
      return [{
        id: l.productId, area: JSON.stringify(country),
        nameAr: rename ? names.nameAr : null, nameEn: rename ? names.nameEn : null, description: rename ? names.description : null,
      }];
    });
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      await this.prisma.$executeRaw`
        UPDATE products p SET
          "nameAr" = COALESCE(v.name_ar, p."nameAr"), "nameEn" = COALESCE(v.name_en, p."nameEn"),
          description = COALESCE(v.description, p.description),
          metadata = COALESCE(p.metadata, '{}'::jsonb) || jsonb_build_object('area', v.area::jsonb), "updatedAt" = now()
        FROM unnest(
          ${chunk.map((r) => r.id)}::uuid[], ${chunk.map((r) => r.area)}::text[], ${chunk.map((r) => r.nameAr)}::text[],
          ${chunk.map((r) => r.nameEn)}::text[], ${chunk.map((r) => r.description)}::text[]
        ) AS v(id, area, name_ar, name_en, description)
        WHERE p.id = v.id`;
    }
    const value = { at: new Date().toISOString(), fixed: rows.length } as Prisma.InputJsonValue;
    await this.prisma.systemSetting.upsert({
      where: { key: NAME_COUNTRIES_KEY },
      create: { key: NAME_COUNTRIES_KEY, group: 'providers', value, description: 'دول البطاقات والمفاتيح من أسماء عروض المورّد' },
      update: { value },
    });
    if (rows.length) this.log.log(`name countries ${rows.length}`);
    return rows.length;
  }

  /** يكتب المنتجات وروابطها بالمورّد بالجملة، 500 في كل معاملة. */
  private async create(providerId: string, cat: typeof KEYS_CATEGORY, rows: NewProduct[]) {
    if (!rows.length) return 0;
    const category = await this.prisma.category.upsert({ where: { slug: cat.slug }, create: cat, update: {}, select: { id: true } });
    let created = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      await this.prisma.$transaction(async (tx) => {
        const res = await tx.product.createMany({
          data: chunk.map((o) => ({
            sku: o.sku, nameAr: o.nameAr, nameEn: o.nameEn, description: o.description, type: o.type, categoryId: category.id,
            imageUrl: o.imageUrl, currency: 'USD', maxPerOrder: 5, etaMinutes: 5, delivery: DeliveryMode.AUTO_PROVIDER,
            costPrice: o.cost, sellPrice: o.sell, isActive: true, selfDelivery: false, sortOrder: 1000, metadata: o.metadata,
          })),
          skipDuplicates: true,
        });
        const ids = await tx.product.findMany({ where: { sku: { in: chunk.map((o) => o.sku) } }, select: { id: true, sku: true } });
        const bySku = new Map(chunk.map((o) => [o.sku, o]));
        await tx.productProvider.createMany({
          data: ids.map((p) => {
            const o = bySku.get(p.sku)!;
            return { productId: p.id, providerId, providerSku: o.offerId, providerCost: o.maxCost, isActive: true };
          }),
          skipDuplicates: true,
        });
        created += res.count;
      }, { timeout: 120_000 });
    }
    return created;
  }
}
