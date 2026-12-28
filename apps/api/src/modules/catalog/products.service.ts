import { BadRequestException, Injectable, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DEFAULT_MARGIN_PERCENT, MARGIN_KEY, marginOf, marginPrices, priceLockOf } from '../providers/price-follow';
import { currencyStepsOf, usdRatesOf } from '../providers/price-context';
import { funded, type BalanceSnapshot } from '../providers/supplier-balance';
import { COST_SLACK } from '../../bootstrap/supplier-pack';
import { PrismaService } from '../../common/prisma/prisma.service';
import { paginate, type Paginated } from '../../common/dto/pagination.dto';
import { PricingService } from './pricing.service';
import { AdminQueryProductsDto, CreateProductDto, QueryCatalogDto, type StoreViewQuery, UpdateProductDto } from './dto/catalog.dto';
import { toAuditJson } from '../../common/audit/audit.service';
import { isUUID } from 'class-validator';
import { availabilityDetails, type AvailabilityProduct } from './availability';
import { StoreCache, StoreCacheBusyError, storeCacheKey } from './store-cache';
import { forAvailability, OWNER_HIDDEN, visibleSql, visibleWhere } from './trial-mode';
import { catalogTerms, escapeCatalogWord, type CatalogTerm } from './catalog-terms';
import { TrialModeService } from './trial-mode.service';
import { resolveCatalogArt } from './catalog-art-source';
import { topupWithoutAccount } from '../providers/sensitive-inputs';

/**
 * Strip the internal fields from a storefront payload.
 *
 * Previously written as `const { costPrice, ...rest } = product`, which reads
 * well but leaves an unused binding — and, more importantly, hid the intent.
 * Naming it makes the rule explicit: provider cost is never exposed publicly,
 * and how the owner delivers (`selfDelivery`) only reaches customers as `inStock`.
 * يُقصّ عدد المخزون عند `maxPerOrder`، ويُحذف حدّ تنبيه نقصه.
 */
function withoutCost<
  T extends {
    costPrice?: unknown;
    selfDelivery?: unknown;
    lowStockAlert?: unknown;
    stockQty?: number | null;
    maxPerOrder?: number | null;
    metadata?: unknown;
  },
>(product: T): Omit<T, 'costPrice' | 'selfDelivery' | 'lowStockAlert'> {
  const rest = { ...product };
  delete rest.costPrice;
  delete rest.selfDelivery;
  // حدّ تنبيه نقص المخزون شأن المالك وحده
  delete rest.lowStockAlert;
  // المتجر يحتاج «كم قطعة يمكن اختيارها» فقط: لا يرى الزائر عدد ما يملكه المالك فوق حدّ الطلب الواحد
  if (typeof rest.stockQty === 'number' && typeof rest.maxPerOrder === 'number') {
    rest.stockQty = Math.min(rest.stockQty, rest.maxPerOrder);
  }
  if ('metadata' in rest) (rest as { metadata?: unknown }).metadata = publicMetadata(rest.metadata);
  return rest;
}

/**
 * ما يصل الزبون من metadata فقط: دليل الاستعمال والعلامة والمنطقة. الباقي داخلي (سعر المورّد
 * والهامش في autoFrozen، ومعرّفات المورّد في gamesdrop*، وعلامات الإيقاف).
 */
export const PUBLIC_METADATA_KEYS = ['guide', 'cardBrand', 'area'] as const;
export function publicMetadata(metadata: unknown): Record<string, unknown> | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const src = metadata as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of PUBLIC_METADATA_KEYS) if (src[k] !== undefined) out[k] = src[k];
  return Object.keys(out).length ? out : null;
}

/** مدة بقاء صفحة عرض المتجر في الذاكرة، وعدد الصفحات المحفوظة. */
export const STORE_CACHE_MS = 30_000;
/** مفاتيح تخزين العلامات ومناطقها. */
const BRAND_CACHE_ENTRIES = 200;
export const STORE_CACHE_ENTRIES = 48;
/** مجموع الصفوف المخزّنة (نحو 40 ميغابايت): يكفي الكتالوج كله بعملتين مع هامش. */
export const STORE_CACHE_ROWS = 20_000;
/** صفحات تُحسب في آن واحد (من 5 اتصالات في الإنتاج)، وأخرى تنتظر دورها؛ ما زاد يُرد بـ 503. */
export const STORE_CACHE_LOADS = 2;
export const STORE_CACHE_WAITING = 32;
/** صفحة انتهت مدتها ولم يجد تحديثها دورًا تُعطى كما هي حتى هذا العمر (عشر دقائق) بدل 503. */
export const STORE_CACHE_STALE_MS = 10 * 60_000;
/** ثوانٍ يطلب رد 503 من المتجر أن ينتظرها قبل الإعادة (Retry-After). */
export const STORE_BUSY_RETRY_AFTER_S = 5;

/** ينسخ الحقول المذكورة وحدها (قائمة سماح)، فلا يصل حقل جديد في الجدول إلى الزبون إلا بإضافته عمدًا. */
function pickFields<T extends object, K extends string>(row: T, fields: readonly K[]): Pick<T, Extract<K, keyof T>> {
  const src = row as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of fields) if (src[k] !== undefined) out[k] = src[k];
  return out as Pick<T, Extract<K, keyof T>>;
}

/**
 * حقول المنتج في العرض العام الكامل (القائمة دون view وصفحة المنتج الواحد): كما كانت تمامًا قبل قائمة السماح
 * (كل أعمدة المنتج إلا التكلفة و«أسلّمه بنفسي» وحد تنبيه المخزون، مع القسم واللعبة والسعر والتوفّر).
 */
export const PUBLIC_FIELDS = [
  'id', 'sku', 'type', 'delivery', 'nameAr', 'nameEn', 'description', 'imageUrl', 'sellPrice', 'listPrice',
  'discountPercent', 'currency', 'priceIsOverride', 'inStock', 'stockQty', 'maxPerOrder', 'isActive', 'isFeatured',
  'sortOrder', 'metadata', 'categoryId', 'gameId', 'etaMinutes', 'createdAt', 'updatedAt', 'deletedAt', 'category', 'game',
  // التسليم المؤجَّل (#89): شارة «يُسلَّم خلال ساعة» في المتجر
  'deferredDelivery', 'deferredMinutes',
] as const;

/**
 * حقول عرض المتجر (view=store): ما يقرؤه المتجر من المنتج فقط. قائمة سماح تُطبَّق بعد withoutCost، فلا يصل
 * حقل جديد في الجدول إلى الزبون من هذا المسار إلا بإضافته هنا عمدًا.
 */
export const STORE_FIELDS = [
  'id', 'sku', 'type', 'delivery', 'nameAr', 'nameEn', 'description', 'imageUrl', 'categoryId', 'gameId', 'stockQty',
  'maxPerOrder', 'metadata', 'isActive', 'isFeatured', 'etaMinutes', 'createdAt', 'category', 'game',
  'sellPrice', 'listPrice', 'discountPercent', 'currency', 'inStock', 'deferredDelivery', 'deferredMinutes',
] as const;
export type StoreProduct = Partial<Record<(typeof STORE_FIELDS)[number], unknown>>;

export function storeFields(product: Record<string, unknown>): StoreProduct {
  return pickFields(product, STORE_FIELDS);
}

/** ما يضيفه التسعير إلى صف القائمة العامة (prices الداخلية تُحذف). */
type PricedFields = {
  prices: undefined;
  sellPrice: Prisma.Decimal;
  listPrice: Prisma.Decimal;
  discountPercent: number;
  currency: string;
  priceIsOverride: boolean;
  inStock: boolean;
  deferredDelivery: boolean;
  deferredMinutes?: number;
};
/** صف القائمة العامة: المنتج بعد withoutCost، وحقول السعر مكان حقوله الأصلية. */
type PublicRow<P> = Omit<P, 'costPrice' | 'selfDelivery' | 'lowStockAlert' | keyof PricedFields> & PricedFields;

/** شروط القائمة العامة التي يقرؤها publicWhere. */
type PublicFilter = Partial<
  Pick<QueryCatalogDto, 'categoryId' | 'category' | 'excludeCategory' | 'gameId' | 'type' | 'isFeatured' | 'brand' | 'area' | 'game' | 'search'>
> & { match?: 'prefix' };

/** شرط ظهور قائمة المتجر العامة، مشترك بين العرض الكامل وعرض المتجر. */
function publicWhere(query: PublicFilter, trial: boolean): Prisma.ProductWhereInput {
  const where: Prisma.ProductWhereInput = {
    deletedAt: null,
    ...visibleWhere(trial),
    ...(query.categoryId && { categoryId: query.categoryId }),
    ...(query.category && { category: { slug: query.category } }),
    ...(query.excludeCategory && { NOT: { category: { slug: { in: query.excludeCategory.split(',') } } } }),
    ...(query.gameId && { gameId: query.gameId }),
    ...(query.game && { game: { slug: query.game } }),
    ...(query.type && { type: query.type }),
    ...(query.isFeatured !== undefined && { isFeatured: query.isFeatured }),
  };
  // العلامة والمنطقة والبحث كلها شروط AND: تُجمع في مصفوفة واحدة كي لا يمحو أحدها الآخر
  const and: Prisma.ProductWhereInput[] = [
    ...(query.brand ? [{ metadata: { path: ['cardBrand', 'key'], equals: query.brand } }] : []),
    ...(query.area ? [{ metadata: { path: ['area', 'code'], equals: query.area } }] : []),
    ...(query.search ? (searchWords(query.search, true, query.category === 'intl-airtime', query.match === 'prefix').AND as Prisma.ProductWhereInput[]) : []),
  ];
  if (and.length) where.AND = and;
  return where;
}

/** بطاقات علامة واحدة: مرتبة بالاسم (الدولة والفئة فيه) ثم السعر. */
function publicOrder(query: Pick<PublicFilter, 'brand'>): Prisma.ProductOrderByWithRelationInput[] {
  // فئات العلامة الواحدة بالسعر (1 ثم 2 ثم 10 ثم 100 يورو)، لا بالاسم الذي يضع 100 قبل 10
  return query.brand ? [{ sellPrice: 'asc' }, { nameAr: 'asc' }, { id: 'asc' }] : [{ sortOrder: 'asc' }, { nameEn: 'asc' }, { id: 'asc' }];
}

@Injectable()
export class ProductsService {
  constructor(
    private prisma: PrismaService,
    private pricing: PricingService,
    // وضع التجربة (إظهار كل منتجات الموردين)؛ غيابه في الاختبارات = السلوك العادي
    @Optional() private trial?: TrialModeService,
  ) {}

  private async trialOn(): Promise<boolean> {
    return (await this.trial?.enabled()) ?? false;
  }

  /**
   * علامات قسم كبير (بطاقات الدول الأخرى): بطاقة واحدة لكل علامة مع عدد بطاقاتها، المعروفة (لها صورة)
   * أولًا ثم الأكثر بطاقات. البحث في اسم العلامة وأسماء بطاقاتها (فـ«تركيا» يجد علامات لها بطاقات تركية).
   */
  async cardBrands(query: QueryCatalogDto) {
    const slug = query.category ?? 'intl-cards';
    const trial = await this.trialOn();
    const key = JSON.stringify(['brands', slug, trial, query.search?.trim().toLowerCase() ?? '', query.page, query.limit]);
    return this.cachedBrands(key, () => this.loadCardBrands(query, slug, trial));
  }

  /**
   * العلامات ومناطقها واحدة لكل الزوار، وحسابها يمسح قسمًا كاملًا بطلبين؛ بلا تخزين انتهت مهلة مجمع
   * الاتصالات في الإنتاج (P2024 على card-brands، 26 ديسمبر 2026).
   */
  private readonly brandCache = new StoreCache<unknown>({
    ttlMs: STORE_CACHE_MS,
    maxEntries: BRAND_CACHE_ENTRIES,
    maxLoads: STORE_CACHE_LOADS,
    maxWaiting: STORE_CACHE_WAITING,
    maxStaleMs: STORE_CACHE_STALE_MS,
  });

  private async cachedBrands<T>(key: string, load: () => Promise<T>): Promise<T> {
    try {
      return (await this.brandCache.get(key, load)) as T;
    } catch (e) {
      if (e instanceof StoreCacheBusyError) throw new ServiceUnavailableException('The catalogue is busy, retry shortly');
      throw e;
    }
  }

  private async loadCardBrands(query: QueryCatalogDto, slug: string, trial: boolean) {
    // نطبّق شروط كل الكلمات على صف المنتج نفسه، كي لا يجتمع المشغّل من بلد مع اسم بلد آخر.
    const terms = catalogTerms(query.search ?? '');
    const match = terms.length
      ? Prisma.sql`AND ${Prisma.join(terms.map(({ names, phone, countryKey }) => {
        // الاسم الجزئي قد يطابق بلدًا آخر مثل Mali وSomalia. مفتاح البلد ثابت في عروض الشحن الدولي.
        if (slug === 'intl-airtime' && countryKey) return Prisma.sql`p.metadata->'cardBrand'->>'key' = ${countryKey}`;
        const choices = names.map((name) => {
          const w = `%${escapeCatalogWord(name)}%`;
          return Prisma.sql`(p."nameAr" ILIKE ${w} OR p."nameEn" ILIKE ${w}
            OR p.metadata->'cardBrand'->>'ar' ILIKE ${w} OR p.metadata->'cardBrand'->>'en' ILIKE ${w}
            OR p.metadata->'area'->>'ar' ILIKE ${w} OR p.metadata->'area'->>'en' ILIKE ${w})`;
        });
        if (phone) choices.push(Prisma.sql`c.slug IN ('intl-airtime', 'mobile-topup')`);
        return Prisma.sql`(${Prisma.join(choices, ' OR ')})`;
      }), ' AND ')}`
      : Prisma.empty;
    const visible = visibleSql(trial);
    const from = Prisma.sql`
      FROM products p JOIN categories c ON c.id = p."categoryId"
      WHERE c.slug = ${slug} AND p."deletedAt" IS NULL AND ${visible} AND p.metadata ? 'cardBrand' ${match}`;
    const [rows, totals] = await Promise.all([
      this.prisma.$queryRaw<Array<{ key: string; nameAr: string; nameEn: string; imageUrl: string | null; count: number }>>`
        SELECT p.metadata->'cardBrand'->>'key' AS key, max(p.metadata->'cardBrand'->>'ar') AS "nameAr",
               max(p.metadata->'cardBrand'->>'en') AS "nameEn", max(p."imageUrl") AS "imageUrl", count(*)::int AS count
        ${from}
        GROUP BY 1
        ORDER BY (max(p."imageUrl") IS NULL), count(*) DESC, 1
        LIMIT ${query.limit} OFFSET ${query.skip}`,
      this.prisma.$queryRaw<Array<{ total: number }>>`SELECT count(DISTINCT p.metadata->'cardBrand'->>'key')::int AS total ${from}`,
    ]);
    const total = totals[0]?.total ?? 0;
    return { data: rows.map((row) => ({ ...row, imageUrl: slug === 'intl-airtime' ? null : resolveCatalogArt(row, slug) })), meta: { page: query.page, limit: query.limit, total, pages: Math.ceil(total / query.limit) } };
  }

  /**
   * مناطق علامة واحدة (طلب المالك: «في الأعلى العالمي وأوروبا، وتحتها كل دولة بعلمها»): العالمي
   * وأوروبا وباقي العالم أولًا، ثم المناطق الأخرى، ثم الدول بأسمائها، مع عدد ما في كل منطقة.
   */
  async brandAreas(key: string, category = 'intl-cards') {
    const trial = await this.trialOn();
    return this.cachedBrands(JSON.stringify(['areas', key, category, trial]), () => this.loadBrandAreas(key, category, trial));
  }

  private async loadBrandAreas(key: string, category: string, trial: boolean) {
    const visible = visibleSql(trial);
    const rows = await this.prisma.$queryRaw<Array<{ code: string; nameAr: string; nameEn: string; count: number; brandAr: string; brandEn: string }>>`
      SELECT p.metadata->'area'->>'code' AS code, max(p.metadata->'area'->>'ar') AS "nameAr",
             max(p.metadata->'area'->>'en') AS "nameEn", count(*)::int AS count,
             max(p.metadata->'cardBrand'->>'ar') AS "brandAr", max(p.metadata->'cardBrand'->>'en') AS "brandEn"
      FROM products p JOIN categories c ON c.id = p."categoryId"
      WHERE c.slug = ${category} AND p."deletedAt" IS NULL AND ${visible}
        AND p.metadata->'cardBrand'->>'key' = ${key} AND p.metadata ? 'area'
      GROUP BY 1
      ORDER BY min((p.metadata->'area'->>'rank')::int), max(p.metadata->'area'->>'ar'), 1
      LIMIT 300`;
    return {
      key,
      nameAr: rows[0]?.brandAr ?? null,
      nameEn: rows[0]?.brandEn ?? null,
      areas: rows.map(({ code, nameAr, nameEn, count }) => ({ code, nameAr, nameEn, count })),
    };
  }

  /** Storefront listing — every product priced in the requested currency. */
  async findAllPublic(query: QueryCatalogDto & { after?: string; match?: 'prefix' }) {
    const currency = query.currency ?? this.pricing.baseCurrency;
    await this.pricing.assertSupported(currency);
    const trial = await this.trialOn();
    const where = publicWhere(query, trial);

    const [products, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        ...(query.after ? { cursor: { id: query.after }, skip: 1 } : { skip: query.skip }),
        take: query.limit,
        orderBy: publicOrder(query),
        include: {
          category: { select: { id: true, slug: true, nameAr: true, nameEn: true } },
          game: { select: { id: true, slug: true, nameAr: true, nameEn: true, inputSchema: true } },
          prices: { where: { currencyCode: currency, isActive: true } },
        },
      }),
      this.prisma.product.count({ where }),
    ]);

    const priced = await this.pricePublic(products, currency, trial);
    return paginate(priced.map((row) => pickFields(row, PUBLIC_FIELDS)), total, query);
  }

  /** صفحات عرض المتجر (view=store) مخزّنة في الذاكرة لكل (عملة، وضع التجربة، صفحة، أقسام مستبعدة). */
  private readonly storeCache = new StoreCache<Paginated<StoreProduct>>({
    ttlMs: STORE_CACHE_MS,
    maxEntries: STORE_CACHE_ENTRIES,
    maxWeight: STORE_CACHE_ROWS,
    weigh: (page) => page.data.length,
    maxLoads: STORE_CACHE_LOADS,
    maxWaiting: STORE_CACHE_WAITING,
    maxStaleMs: STORE_CACHE_STALE_MS,
  });

  /**
   * عرض المتجر: المنتجات نفسها بالشروط والترتيب والسعر نفسها، لكن بالحقول التي يقرؤها المتجر فقط (STORE_FIELDS)
   * وبصفحات من STORE_PAGE_MAX، فيحمّل المتجر كتالوجه بطلبات قليلة بدل عشرات. يقبل الشروط المطبّعة وحدها
   * (storeViewQuery في المتحكم)، وتُحسب الصفحة مرة كل STORE_CACHE_MS مهما كثر الزوار (store-cache.ts).
   */
  async findStorePage(query: StoreViewQuery): Promise<Paginated<StoreProduct>> {
    const currency = query.currency ?? this.pricing.baseCurrency;
    const trial = await this.trialOn();
    try {
      return await this.storeCache.get(storeCacheKey(currency, trial, query), () => this.loadStorePage(query, currency, trial));
    } catch (e) {
      // صفحات كثيرة تُحسب الآن: يُعاد الطلب بعد قليل (المتجر يعيد 503 وحده) بدل أن ينتظر اتصالًا من المجمع
      if (e instanceof StoreCacheBusyError) throw new ServiceUnavailableException('The catalogue is busy, retry shortly');
      throw e;
    }
  }

  private async loadStorePage(query: StoreViewQuery, currency: string, trial: boolean): Promise<Paginated<StoreProduct>> {
    await this.pricing.assertSupported(currency);
    const where = publicWhere(query, trial);
    const [products, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        skip: query.skip,
        take: query.limit,
        orderBy: publicOrder({}),
        // ما يلزم للعرض وللسعر والتوفّر فقط؛ التكلفة و«أسلّمه بنفسي» يحذفهما withoutCost قبل الرد كالعادة
        select: {
          id: true, sku: true, type: true, delivery: true, nameAr: true, nameEn: true, description: true, imageUrl: true,
          categoryId: true, gameId: true, stockQty: true, maxPerOrder: true, metadata: true, isActive: true,
          isFeatured: true, etaMinutes: true, createdAt: true, costPrice: true, sellPrice: true, discountPercent: true,
          selfDelivery: true,
          category: { select: { id: true, slug: true, nameAr: true, nameEn: true } },
          game: { select: { id: true, slug: true, nameAr: true, nameEn: true, inputSchema: true } },
          prices: { where: { currencyCode: currency, isActive: true } },
        },
      }),
      this.prisma.product.count({ where }),
    ]);
    const priced = await this.pricePublic(products, currency, trial);
    return paginate(priced.map(storeFields), total, query);
  }

  /**
   * سعر الصفحة بالعملة المطلوبة وتوفّرها، بعد منقّي الحقول العامة (withoutCost). مشترك بين العرض الكامل
   * وعرض المتجر، فلا يختلف السعر ولا ما يُكشف بينهما.
   */
  private async pricePublic<
    P extends AvailabilityProduct & {
      imageUrl?: string | null;
      nameEn?: string | null;
      category?: { slug?: string | null } | null;
      game?: { nameEn?: string | null; inputSchema?: unknown } | null;
      costPrice?: Prisma.Decimal;
      sellPrice: Prisma.Decimal;
      discountPercent: number | null;
      isActive: boolean;
      metadata: Prisma.JsonValue;
      maxPerOrder: number;
      prices: Array<{ currencyCode: string; sellPrice: Prisma.Decimal; isActive: boolean }>;
    },
  >(products: P[], currency: string, trial: boolean): Promise<Array<PublicRow<P>>> {
    // One rate lookup, one markup read and one stock query for the whole page.
    // Previously each product triggered its own product fetch plus rate lookup:
    // 20 products meant ~41 queries to render one page.
    const ctx = await this.pricing.pricingContext(currency);
    // ما فتحه وضع التجربة يُحسب توفّره كمنتج ظاهر، إلا النافد عند المورّد فيبقى «غير متوفّر»
    const stock = await availabilityDetails(this.prisma, products.map((p) => forAvailability(p, trial)), trial);

    return Promise.all(
      products.map(async (product) => {
        const price = await this.pricing.priceLoadedProduct(product, currency, ctx);
        // شحن بلا حقل حساب يُعرض «غير متوفّر» كما يرفضه عرض السعر
        const sellable = !topupWithoutAccount(product);
        const priced: PricedFields = {
          prices: undefined,
          sellPrice: price.amount,
          listPrice: price.listAmount,
          discountPercent: price.discountPercent,
          currency: price.currency,
          priceIsOverride: price.isOverride,
          inStock: sellable && stock.get(product.id)?.available === true,
          // «⏱ يُسلَّم خلال ساعة»: لا مورّد رصيده يكفي الآن (عام لكل الزبائن، لا يكسر ذاكرة الكتالوج)
          deferredDelivery: sellable && stock.get(product.id)?.deferred === true,
          ...(sellable && stock.get(product.id)?.deferredMinutes && { deferredMinutes: stock.get(product.id)!.deferredMinutes }),
        };
        return { ...withoutCost(product), imageUrl: resolveCatalogArt(product), ...priced } as PublicRow<P>;
      }),
    );
  }

  async findOnePublic(idOrSku: string, currencyCode?: string) {
    const currency = currencyCode ?? this.pricing.baseCurrency;
    const trial = await this.trialOn();
    const product = await this.prisma.product.findFirst({
      where: { deletedAt: null, AND: [visibleWhere(trial)], OR: [...(isUUID(idOrSku) ? [{ id: idOrSku }] : []), { sku: idOrSku }] },
      include: {
        category: { select: { id: true, slug: true, nameAr: true, nameEn: true } },
        game: { select: { id: true, slug: true, nameAr: true, nameEn: true, inputSchema: true } },
      },
    });
    if (!product) throw new NotFoundException('Product not found');

    const price = await this.pricing.priceProduct(product.id, currency);
    const stock = await availabilityDetails(this.prisma, [forAvailability(product, trial)], trial);

    // قائمة السماح نفسها للقائمة الكاملة: حقل جديد في الجدول لا يصل الزبون إلا بإضافته إلى PUBLIC_FIELDS
    return pickFields(
      {
        ...withoutCost(product),
        imageUrl: resolveCatalogArt(product),
        sellPrice: price.amount,
        listPrice: price.listAmount,
        discountPercent: price.discountPercent,
        currency: price.currency,
        priceIsOverride: price.isOverride,
        inStock: !topupWithoutAccount(product) && stock.get(product.id)?.available === true,
        deferredDelivery: !topupWithoutAccount(product) && stock.get(product.id)?.deferred === true,
        ...(!topupWithoutAccount(product) && stock.get(product.id)?.deferredMinutes && { deferredMinutes: stock.get(product.id)!.deferredMinutes }),
      },
      PUBLIC_FIELDS,
    );
  }

  /** Admin listing — includes cost, margin and inactive rows. */
  async findAllAdmin(query: AdminQueryProductsDto) {
    const filters: Prisma.ProductWhereInput[] = [];
    if (query.status === 'active') filters.push({ isActive: true });
    if (query.status === 'stopped') filters.push({ isActive: false });
    // التلقائي لا مخزون له عندنا، فلا يُعدّ «نافدًا»
    if (query.status === 'sold_out') filters.push({ stockQty: { lte: 0 }, delivery: { not: 'AUTO_PROVIDER' } });
    if (query.delivery) filters.push({ delivery: query.delivery });
    if (query.supplier === 'none') filters.push({ providers: { none: { isActive: true } } });
    else if (query.supplier) filters.push({ providers: { some: { providerId: query.supplier, isActive: true } } });
    // شروط البحث تبقى في AND نفسها مع الفلاتر
    if (query.search) filters.unshift(...[searchWords(query.search, false).AND ?? []].flat());
    const where: Prisma.ProductWhereInput = {
      deletedAt: null,
      ...(filters.length && { AND: filters }),
      ...(query.categoryId && { categoryId: query.categoryId }),
      ...(query.gameId && { gameId: query.gameId }),
      ...(query.type && { type: query.type }),
      ...(query.isActive !== undefined && { isActive: query.isActive }),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        skip: query.skip,
        take: query.limit,
        orderBy: [{ sortOrder: 'asc' }, { nameEn: 'asc' }],
        include: {
          category: { select: { id: true, nameEn: true } },
          game: { select: { id: true, nameEn: true } },
          prices: { include: { currency: { select: { code: true, symbol: true } } } },
          providers: { include: { provider: { select: { id: true, code: true, name: true, isActive: true } } } },
          // codes still in stock (unused), not every code ever uploaded
          _count: { select: { codes: { where: { isUsed: false } } } },
        },
      }),
      this.prisma.product.count({ where }),
    ]);
    // what the store shows: the owner sees which products customers find greyed out
    const stock = await availabilityDetails(this.prisma, data);

    return paginate(
      data.map((p) => ({
        ...p,
        marginPercent: p.sellPrice.gt(0)
          ? p.sellPrice.minus(p.costPrice).div(p.sellPrice).mul(100).toDecimalPlaces(2)
          : new Prisma.Decimal(0),
        inStock: stock.get(p.id)?.available === true,
        deferredDelivery: stock.get(p.id)?.deferred === true,
      })),
      total,
      query,
    );
  }

  /** One product as staff see it (cost included), for the edit page. */
  async findOneAdmin(id: string) {
    const product = await this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      include: {
        category: { select: { id: true, nameEn: true } },
        game: { select: { id: true, nameEn: true } },
        prices: { include: { currency: { select: { code: true, symbol: true } } } },
        _count: { select: { codes: { where: { isUsed: false } } } },
      },
    });
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }

  async create(dto: CreateProductDto, actorId: string) {
    await this.assertValidRelations(dto);
    this.assertNotAtLoss(dto);
    this.assertOnePricePerCurrency(dto.prices);
    for (const p of dto.prices ?? []) await this.pricing.assertSupported(p.currencyCode);

    const { prices, ...scalars } = dto;
    const product = await this.prisma.product.create({
      data: {
        ...scalars,
        currency: this.pricing.baseCurrency,
        metadata: dto.metadata as Prisma.InputJsonValue,
        prices: prices?.length ? { create: prices } : undefined,
      },
      include: { prices: true },
    });

    await this.audit(actorId, 'catalog.product.create', product.id, null, product);
    return product;
  }

  async update(id: string, dto: UpdateProductDto, actorId: string) {
    const before = await this.prisma.product.findFirst({ where: { id, deletedAt: null }, include: { prices: true } });
    if (!before) throw new NotFoundException('Product not found');
    // only the changed fields arrive: check what the product will be, not the edit alone
    const merged = {
      categoryId: before.categoryId,
      gameId: before.gameId ?? undefined,
      type: before.type,
      sellPrice: Number(before.sellPrice),
      costPrice: Number(before.costPrice),
      discountPercent: before.discountPercent === null ? undefined : Number(before.discountPercent),
      ...Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)),
    } as CreateProductDto;
    await this.assertValidRelations(merged);
    this.assertNotAtLoss(merged);
    this.assertOnePricePerCurrency(dto.prices);

    const { prices, ...scalars } = dto;

    // `prices` replaces every fixed price: a currency left out (or []) goes back
    // to automatic. Omitting the field keeps the fixed prices as they are.
    const after = await this.prisma.$transaction(async (tx) => {
      if (prices) {
        for (const p of prices) await this.pricing.assertSupported(p.currencyCode);
        await tx.productPrice.deleteMany({ where: { productId: id } });
        await tx.productPrice.createMany({ data: prices.map((p) => ({ ...p, productId: id })) });
      }
      return tx.product.update({
        where: { id },
        data: { ...scalars, metadata: ownerMetadata(before, dto) },
        include: { prices: true },
      });
    });

    await this.audit(actorId, 'catalog.product.update', id, before, after);
    return after;
  }

  /**
   * «تجميد سعر البيع» (قاعدة المالك، 18 ديسمبر 2026): metadata.priceLocked = {at, by}. المجمّد لا يرفع
   * الفحص اليومي سعره، ويوقف بيعه إن بلغ سعر الشراء سعر البيع. فكّ التجميد يُبقي المنتج كما هو، والفحص
   * التالي يطبّق عليه القاعدة العادية (يرفع السعر ويعيده للبيع إن كان التجميد قد أوقفه).
   */
  async setPriceLock(id: string, locked: boolean, actorId: string) {
    const before = await this.prisma.product.findFirst({ where: { id, deletedAt: null }, select: { id: true, metadata: true } });
    if (!before) throw new NotFoundException('Product not found');
    const current = priceLockOf(before.metadata);
    if (locked === !!current) return { id, priceLocked: current };
    const lock = locked ? { at: new Date().toISOString(), by: actorId } : null;
    // دمج في قاعدة البيانات نفسها (jsonb) لا قراءة ثم كتابة: لا يمحو علامة كتبها الفحص في اللحظة نفسها
    await this.prisma.$transaction(async (tx) => {
      if (lock) {
        await tx.$executeRaw`
          UPDATE products SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('priceLocked', ${JSON.stringify(lock)}::jsonb),
            "updatedAt" = now()
          WHERE id = ${id}::uuid AND "deletedAt" IS NULL`;
      } else {
        await tx.$executeRaw`
          UPDATE products SET metadata = COALESCE(metadata, '{}'::jsonb) - 'priceLocked', "updatedAt" = now()
          WHERE id = ${id}::uuid AND "deletedAt" IS NULL`;
      }
      await tx.auditLog.create({
        data: {
          userId: actorId, action: locked ? 'catalog.product.price_lock' : 'catalog.product.price_unlock',
          entityType: 'Product', entityId: id,
          before: { priceLocked: !!current }, after: { priceLocked: locked },
        },
      });
    });
    return { id, priceLocked: lock };
  }

  /**
   * ما سيحدث لسعر المنتج بهذا الهامش، من صف مقروء (للمعاينة وللحفظ معًا):
   * - أساس التكلفة = الأكبر بين costPrice وأرخص حدّ شراء لرابط مفعّل عند مورّد مموّل ÷ 1.03 (حدّ الشراء = التكلفة
   *   + 3%)، فلا يُسعَّر على تكلفة قديمة أقل من سعر المورّد اليوم؛ costStale = استُعمل حدّ الرابط؛
   * - السعر المجمّد لا يتغيّر (locked)، والتكلفة المجهولة لا تُسعَّر (no_cost)، وإلغاء الهامش لا يغيّر السعر (default).
   */
  private async marginPlan(
    p: {
      sellPrice: Prisma.Decimal; costPrice: Prisma.Decimal | null; discountPercent: number | null; metadata: Prisma.JsonValue;
      prices: Array<{ id: string; currencyCode: string; sellPrice: Prisma.Decimal }>;
      providers: Array<{ providerCost: Prisma.Decimal; isActive: boolean; provider: BalanceSnapshot & { isActive: boolean; isHealthy: boolean } }>;
    },
    marginPercent: number | null,
  ) {
    const now = Date.now();
    const caps = p.providers
      .filter((l) => l.isActive && l.provider.isActive && l.provider.isHealthy && funded(l.provider, Number(l.providerCost), now))
      .map((l) => Number(l.providerCost));
    const fromLinks = caps.length ? Math.round((Math.min(...caps) / COST_SLACK) * 10_000) / 10_000 : null;
    const cost = p.costPrice !== null ? Number(p.costPrice) : null;
    const costBase = cost !== null && cost > 0 ? Math.max(cost, fromLinks ?? 0) : fromLinks;
    const costStale = costBase !== null && fromLinks !== null && costBase === fromLinks && (cost ?? 0) < fromLinks;
    const locked = !!priceLockOf(p.metadata);
    const reason: 'locked' | 'no_cost' | 'default' | null = marginPercent === null ? 'default' : locked ? 'locked' : !costBase || costBase <= 0 ? 'no_cost' : null;
    const fixed = p.prices.map((x) => ({ id: x.id, currencyCode: x.currencyCode, sellPrice: Number(x.sellPrice) }));
    const codes = [...new Set(['MRU', ...fixed.map((f) => f.currencyCode)])];
    const [rates, steps] = await Promise.all([usdRatesOf(this.prisma, codes), currencyStepsOf(this.prisma, codes)]);
    const next = reason === null ? marginPrices({ discountPercent: p.discountPercent, fixed }, costBase!, marginPercent!, rates, steps) : null;
    const sellPrice = next?.sellPrice ?? Number(p.sellPrice);
    // الأوقية كما يراها الزبون: السعر الثابت إن وُجد، وإلا المحسوب من الدولار مقرّبًا لأعلى
    const mruFixed = fixed.find((f) => f.currencyCode === 'MRU');
    const mruRate = rates.get('MRU');
    const mru = mruFixed
      ? (next?.fixed.find((f) => f.id === mruFixed.id)?.to ?? mruFixed.sellPrice)
      : mruRate ? Math.ceil(Math.round(sellPrice * mruRate * 1e6) / 1e6) : null;
    return { next, reason, costBase, costStale, sellPrice, currentSellPrice: Number(p.sellPrice), mru, lowers: !!next && next.sellPrice < Number(p.sellPrice) };
  }

  private readonly marginSelect = {
    id: true, sellPrice: true, costPrice: true, discountPercent: true, metadata: true,
    prices: { where: { isActive: true }, select: { id: true, currencyCode: true, sellPrice: true } },
    providers: {
      select: {
        providerCost: true, isActive: true,
        provider: { select: { code: true, balance: true, balanceCurrency: true, balanceAt: true, isActive: true, isHealthy: true } },
      },
    },
  } as const;

  /** معاينة الهامش قبل حفظه: السعر الجديد بالدولار والأوقية، وهل ينخفض، دون أي كتابة. */
  async previewMargin(id: string, marginPercent: number | null) {
    const p = await this.prisma.product.findFirst({ where: { id, deletedAt: null }, select: this.marginSelect });
    if (!p) throw new NotFoundException('Product not found');
    const plan = await this.marginPlan(p, marginPercent);
    return {
      id, marginPercent, currentMarginPercent: marginOf(p.metadata), defaultMarginPercent: DEFAULT_MARGIN_PERCENT,
      currentSellPrice: plan.currentSellPrice, sellPrice: plan.sellPrice, mru: plan.mru, lowers: plan.lowers,
      costBase: plan.costBase, costStale: plan.costStale, ...(plan.reason && { reason: plan.reason }),
    };
  }

  /**
   * هامش ربح هذا المنتج (طلب المالك، 19 ديسمبر 2026). في معاملة واحدة يُقفل صف المنتج (FOR UPDATE) ثم يُقرأ ويُحسب،
   * فلا يكتب فحص الأسعار فوقه في اللحظة نفسها (وكتابته محروسة بالسعر المقروء فتتخطّاه بعدها). يُحفظ الهامش في
   * metadata.marginPercent بدمج jsonb، ثم يُعاد التسعير: سعر الدولار وكل سعر ثابت مفعّل = أساس التكلفة × (1 + الهامش)
   * بعد الخصم، مقرّبًا لأعلى، وقد يرفع السعر أو يخفضه (marginPlan يذكر الحالات التي لا يتغيّر فيها).
   */
  async setMargin(id: string, marginPercent: number | null, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM products WHERE id = ${id}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
      if (!locked.length) throw new NotFoundException('Product not found');
      const p = await tx.product.findFirst({ where: { id, deletedAt: null }, select: this.marginSelect });
      if (!p) throw new NotFoundException('Product not found');
      const before = { marginPercent: marginOf(p.metadata), sellPrice: Number(p.sellPrice) };
      const plan = await this.marginPlan(p, marginPercent);
      if (marginPercent === null) {
        await tx.$executeRaw`
          UPDATE products SET metadata = COALESCE(metadata, '{}'::jsonb) - ${MARGIN_KEY}::text, "updatedAt" = now()
          WHERE id = ${id}::uuid AND "deletedAt" IS NULL`;
      } else {
        await tx.$executeRaw`
          UPDATE products SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(${MARGIN_KEY}::text, ${marginPercent}::numeric),
            "updatedAt" = now()
          WHERE id = ${id}::uuid AND "deletedAt" IS NULL`;
      }
      if (plan.next) {
        await tx.$executeRaw`
          UPDATE products SET "sellPrice" = ${plan.next.sellPrice}, "updatedAt" = now()
          WHERE id = ${id}::uuid AND "deletedAt" IS NULL`;
        for (const f of plan.next.fixed) {
          await tx.productPrice.updateMany({ where: { id: f.id, isActive: true, sellPrice: f.from }, data: { sellPrice: f.to } });
        }
      }
      await tx.auditLog.create({
        data: {
          userId: actorId, action: 'catalog.product.margin', entityType: 'Product', entityId: id,
          before,
          after: {
            marginPercent, sellPrice: plan.sellPrice, fixed: plan.next?.fixed ?? [], reason: plan.reason, costBase: plan.costBase, costStale: plan.costStale,
          },
        },
      });
      return {
        id, marginPercent, defaultMarginPercent: DEFAULT_MARGIN_PERCENT, repriced: !!plan.next, sellPrice: plan.sellPrice, mru: plan.mru,
        lowered: plan.lowers, costBase: plan.costBase, costStale: plan.costStale, ...(plan.reason && { reason: plan.reason }),
      };
    }, { timeout: 20_000 });
  }

  async remove(id: string, actorId: string) {
    const open = await this.prisma.orderItem.count({
      where: { productId: id, status: { in: ['PENDING', 'PROCESSING'] } },
    });
    if (open > 0) throw new BadRequestException(`${open} order item(s) are still being fulfilled`);

    await this.prisma.product.update({ where: { id }, data: { deletedAt: new Date(), isActive: false } });
    await this.audit(actorId, 'catalog.product.delete', id, null, null);
    return { message: 'Product deleted' };
  }

  /**
   * The price a customer actually pays (after the owner's discount) must not
   * fall below cost. Checked on create and on update.
   */
  private assertNotAtLoss(dto: Pick<CreateProductDto, 'sellPrice' | 'costPrice' | 'discountPercent'>) {
    if (typeof dto.sellPrice !== 'number' || typeof dto.costPrice !== 'number') return;
    if (dto.sellPrice < dto.costPrice) {
      throw new BadRequestException('sellPrice is below costPrice — this product would sell at a loss');
    }
    const effective = dto.sellPrice * (1 - (dto.discountPercent ?? 0) / 100);
    if (effective < dto.costPrice) {
      throw new BadRequestException('discountPercent brings the price below costPrice — this product would sell at a loss');
    }
  }

  /** Two fixed prices for one currency would hit the unique index as a 500. */
  private assertOnePricePerCurrency(prices?: Array<{ currencyCode: string }>) {
    const codes = (prices ?? []).map((p) => p.currencyCode);
    if (new Set(codes).size !== codes.length) {
      throw new BadRequestException('prices lists the same currency more than once');
    }
  }

  private async assertValidRelations(dto: CreateProductDto | UpdateProductDto) {
    const category = await this.prisma.category.findFirst({ where: { id: dto.categoryId, deletedAt: null } });
    if (!category) throw new BadRequestException('Invalid categoryId');

    if (dto.gameId) {
      const game = await this.prisma.game.findFirst({ where: { id: dto.gameId, deletedAt: null } });
      if (!game) throw new BadRequestException('Invalid gameId');
    }
    if (dto.type === 'GAME_TOPUP' && !dto.gameId) {
      throw new BadRequestException('GAME_TOPUP products must be linked to a game');
    }
  }

  private audit(userId: string, action: string, entityId: string, before: unknown, after: unknown) {
    return this.prisma.auditLog.create({
      data: { userId, action, entityType: 'Product', entityId, before: toAuditJson(before), after: toAuditJson(after) },
    });
  }
}

/** علامات تضعها الأنظمة وحدها (التجميد وإيقافاته): تعديل المنتج العادي لا يمحوها. */
const INTERNAL_METADATA_KEYS = [
  'priceLocked', 'lockedStop', 'autoFrozen', 'keyPaused', 'keyPruned', 'priceJumpStop', 'airtimeHeld', 'airtimeStopped', 'airtimeGone',
  OWNER_HIDDEN, 'trialOnly', 'giftGone', 'supplierCapStop', MARGIN_KEY, 'supplierGone', 'supplierLinkGone', 'supplierTopup', 'supplierUnlinked',
] as const;
/**
 * علامات «أوقفه نظام آليًا وسيعيده»: إن أظهر المالك المنتج أو أخفاه بيده تُمحى، فلا يعكس الفحص قراره لاحقًا.
 * trialOnly (منتج أضافه وضع التجربة): إظهار المالك له بيده يجعله منتجًا عاديًا يبقى بعد إطفاء الوضع.
 * keyPruned وgamesdropDraft: قرار المالك بيده يحسم أمر المفتاح المخفي آليًا والمسودة (تفعيل «أظهر وفعّل»
 * لا يقرأ علامة المسودة، فمحوها لا يغيّره).
 */
export const AUTO_STOP_KEYS = [
  'autoFrozen', 'lockedStop', 'keyPaused', 'priceJumpStop', 'airtimeHeld', 'airtimeStopped', 'airtimeGone', 'trialOnly',
  'keyPruned', 'gamesdropDraft', 'giftGone', 'supplierCapStop', 'supplierGone',
] as const;

/**
 * بيانات المنتج بعد تعديل المالك: علامات الأنظمة محفوظة، إلا إن غيّر المالك الظهور بنفسه، فتُمحى علامات
 * الإيقاف الآلي (يبقى التجميد priceLocked). undefined = لا تغيير.
 */
export function ownerMetadata(
  before: { metadata: Prisma.JsonValue; isActive: boolean },
  dto: { metadata?: Record<string, unknown>; isActive?: boolean },
): Prisma.InputJsonValue | undefined {
  const manualToggle = dto.isActive !== undefined && dto.isActive !== before.isActive;
  const kept = keepInternalMetadata(before.metadata, dto.metadata);
  if (!manualToggle) return kept;
  const raw = kept ?? before.metadata ?? {};
  const base = (typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const out = { ...base };
  for (const k of AUTO_STOP_KEYS) delete out[k];
  // إخفاء المالك بيده يُعلَّم، فلا يُظهره وضع التجربة ولو بقيت عليه علامة آلية (مسودة مثلًا)؛ إظهاره يرفع العلامة
  if (dto.isActive === false) out[OWNER_HIDDEN] = true;
  else delete out[OWNER_HIDDEN];
  const changed = Object.keys(out).length !== Object.keys(base).length || out[OWNER_HIDDEN] !== base[OWNER_HIDDEN];
  return changed ? (out as Prisma.InputJsonValue) : kept;
}

export function keepInternalMetadata(before: Prisma.JsonValue, next: Record<string, unknown> | undefined): Prisma.InputJsonValue | undefined {
  if (next === undefined) return undefined;
  const old = before && typeof before === 'object' && !Array.isArray(before) ? (before as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { ...next };
  for (const k of INTERNAL_METADATA_KEYS) if (old[k] !== undefined && out[k] === undefined) out[k] = old[k];
  return out as Prisma.InputJsonValue;
}

/**
 * Every word must appear somewhere (name in either language or SKU), in any
 * order: "ببجي 60" finds "ببجي موبايل 60 شدة", and "pubg 60" finds it too.
 */
export function searchWords(search: string, expand = true, airtime = false, prefix = false): Prisma.ProductWhereInput {
  // GTA is a standalone alias, not a substring of unrelated names (e.g. NotGTAV).
  // Retain the AND wrapper used by publicWhere and all existing visibility filters.
  const normalized = search.trim().replace(/\s+/g, ' ');
  const arabicGta = ['جي تي اي', 'جي تي أي', 'جي تي إي', 'جي تي ايه', 'جي تي إيه', 'جي تي أيه'];
  if (expand && (catalogTerms(normalized).length === 1 && catalogTerms(normalized)[0].names.includes('Grand Theft Auto'))) {
    return {
      AND: [{ OR: [
        { nameEn: { contains: 'Grand Theft Auto', mode: 'insensitive' as const } },
        { nameAr: { contains: 'Grand Theft Auto', mode: 'insensitive' as const } },
        { nameEn: { equals: 'GTA', mode: 'insensitive' as const } },
        { nameEn: { startsWith: 'GTA ', mode: 'insensitive' as const } },
        { nameEn: { contains: ' GTA ', mode: 'insensitive' as const } },
        { nameEn: { startsWith: 'GTA:', mode: 'insensitive' as const } },
        ...arabicGta.map((name) => ({ nameAr: { contains: name } })),
      ] }],
    };
  }
  // بحث الإدارة يظل حرفيًا لتسهيل اختيار منتج بعينه أثناء التعديل.
  const terms: CatalogTerm[] = expand ? catalogTerms(search)
    : search.trim().split(/\s+/).filter(Boolean).slice(0, 6).map((word) => ({ names: [word] }));
  return {
    AND: terms.map(({ names, phone, countryKey }) => {
      if (airtime && countryKey) return { metadata: { path: ['cardBrand', 'key'], equals: countryKey } };
      const choices: Prisma.ProductWhereInput[] = names.flatMap<Prisma.ProductWhereInput>((name) => {
        const w = escapeCatalogWord(name);
        if (prefix && !airtime) return [
          { nameEn: { startsWith: w, mode: 'insensitive' as const } },
          { nameEn: { contains: ' ' + w, mode: 'insensitive' as const } },
          { nameAr: { startsWith: w } },
          { nameAr: { contains: ' ' + w } },
          { sku: { startsWith: w, mode: 'insensitive' as const } },
        ];
        return [
          { nameEn: { contains: w, mode: 'insensitive' as const } },
          { nameAr: { contains: w } },
          { sku: { contains: w, mode: 'insensitive' as const } },
          // بعض عروض الشحن تذكر المشغّل داخل بيانات المنطقة فقط. نحصر بحث الحقول الإضافية بهذا القسم.
          ...(airtime ? ['ar', 'en'].map((lang) => ({
            metadata: { path: ['area', lang], string_contains: w, mode: 'insensitive' as const },
          })) : []),
        ];
      });
      // بلد الشحن مستقل عن بلد الدفع، وفلاتر القسم والعلامة والمشغّل تبقى مفروضة خارجيًا.
      if (phone) choices.push({ category: { slug: { in: ['intl-airtime', 'mobile-topup'] } } });
      return { OR: choices };
    }),
  };
}
