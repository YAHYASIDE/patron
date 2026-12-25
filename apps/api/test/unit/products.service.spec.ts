import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DeliveryMode, Prisma } from '@prisma/client';
import { keepInternalMetadata, ownerMetadata, ProductsService, PUBLIC_FIELDS, STORE_FIELDS } from '../../src/modules/catalog/products.service';

const D = (v: any) => new Prisma.Decimal(v);

const query = (over: Partial<any> = {}) =>
  ({ page: 1, limit: 20, skip: 0, order: 'desc', ...over }) as any;

/** شروط عرض المتجر بعد التطبيع (storeViewQuery). */
const storeQuery = (over: { currency?: string; excludeCategory?: string; page?: number } = {}) => {
  const page = over.page ?? 1;
  return { currency: over.currency, excludeCategory: over.excludeCategory, page, limit: 1000, skip: (page - 1) * 1000 };
};

const product = (over: Partial<any> = {}) => ({
  id: 'p1', sku: 'SKU1', nameEn: 'Item', nameAr: 'عنصر',
  categoryId: 'c1', gameId: null, type: 'GIFT_CARD',
  delivery: DeliveryMode.MANUAL, stockQty: 5,
  sellPrice: D('10'), costPrice: D('4'),
  deletedAt: null, isActive: true, prices: [], ...over,
});

describe('ProductsService', () => {
  let prisma: any;
  let pricing: any;
  let service: ProductsService;

  beforeEach(() => {
    prisma = {
      product: {
        findMany: jest.fn().mockResolvedValue([product()]),
        count: jest.fn().mockResolvedValue(1),
        findFirst: jest.fn().mockResolvedValue(product()),
        create: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ id: 'p-new', ...data })),
        update: jest.fn().mockImplementation((args: any) => Promise.resolve({ id: 'p1', ...args.data })),
      },
      productCode: {
        groupBy: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      productProvider: {
        groupBy: jest.fn().mockResolvedValue([]),
        // طرق التسليم الآلي بلقطة رصيد مورّدها (supplier-balance.ts)
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      productPrice: {
        deleteMany: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({}),
      },
      orderItem: { count: jest.fn().mockResolvedValue(0) },
      category: { findFirst: jest.fn().mockResolvedValue({ id: 'c1' }) },
      game: { findFirst: jest.fn().mockResolvedValue({ id: 'g1' }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((arg: any) => (Array.isArray(arg) ? Promise.all(arg) : arg(prisma))),
    };
    pricing = {
      baseCurrency: 'USD',
      assertSupported: jest.fn().mockResolvedValue({ code: 'USD' }),
      pricingContext: jest.fn().mockResolvedValue({ currency: {}, rate: D(1), fxRateId: 'fx1', markup: D(1) }),
      priceLoadedProduct: jest.fn().mockResolvedValue({ amount: D('10'), currency: 'USD', isOverride: false }),
      priceProduct: jest.fn().mockResolvedValue({ amount: D('10'), currency: 'USD', isOverride: false }),
    };
    service = new ProductsService(prisma, pricing);
  });

  describe('findStorePage (view=store)', () => {
    const internal = () =>
      product({
        selfDelivery: true, lowStockAlert: 20, stockQty: 250, maxPerOrder: 10, isFeatured: true, sortOrder: 3,
        updatedAt: new Date(), createdAt: new Date('2026-12-01'), etaMinutes: 10, imageUrl: '/art/x.svg',
        metadata: { guide: { after: [] }, cardBrand: { key: 'b' }, gamesdropImport: { productId: 'p' }, priceLocked: { at: 'x' }, autoFrozen: { cost: 1 } },
        category: { id: 'c1', slug: 'games', nameAr: 'ألعاب', nameEn: 'Games' },
        game: { id: 'g1', slug: 'pubg', nameAr: 'ببجي', nameEn: 'PUBG', inputSchema: [] },
      });

    it('returns only the fields the store reads, after the public filter', async () => {
      prisma.product.findMany.mockResolvedValue([internal()]);
      const res = await service.findStorePage(storeQuery({ currency: 'MRU' }));
      const row = res.data[0] as Record<string, unknown>;
      for (const k of Object.keys(row)) expect(STORE_FIELDS).toContain(k);
      for (const k of ['costPrice', 'selfDelivery', 'lowStockAlert', 'prices', 'priceIsOverride', 'updatedAt', 'sortOrder', 'deletedAt']) {
        expect(row).not.toHaveProperty(k);
      }
      // metadata: الدليل والعلامة فقط، لا علامات الأنظمة ولا معرّفات المورّد
      expect(row.metadata).toEqual({ guide: { after: [] }, cardBrand: { key: 'b' } });
      // المخزون مقصوص عند حد الطلب كالعرض الكامل
      expect(row.stockQty).toBe(10);
      expect(row).toMatchObject({ sku: 'SKU1', sellPrice: D('10'), currency: 'USD', isFeatured: true, etaMinutes: 10 });
      expect(row.game).toEqual({ id: 'g1', slug: 'pubg', nameAr: 'ببجي', nameEn: 'PUBG', inputSchema: [] });
      // الاستعلام يختار أعمدة بعينها (select) بالترتيب والصفحة المطلوبين
      const args = prisma.product.findMany.mock.calls[0][0];
      expect(args.include).toBeUndefined();
      expect(args.select.costPrice).toBe(true);
      expect(args.select.lowStockAlert).toBeUndefined();
      expect(args.select.prices).toEqual({ where: { currencyCode: 'MRU', isActive: true } });
      expect(args.take).toBe(1000);
      expect(res.meta).toEqual({ page: 1, limit: 1000, total: 1, pages: 1 });
    });

    it('prices with the same pricing call as the full view (no money logic of its own)', async () => {
      prisma.product.findMany.mockResolvedValue([internal()]);
      await service.findStorePage(storeQuery({ currency: 'MRU' }));
      expect(pricing.pricingContext).toHaveBeenCalledWith('MRU');
      expect(pricing.priceLoadedProduct).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), 'MRU', expect.anything());
    });

    it('computes a page once for every visitor, separately per currency', async () => {
      pricing.priceLoadedProduct.mockImplementation((_p: unknown, currency: string) =>
        Promise.resolve({ amount: D(currency === 'MRU' ? '400' : '10'), currency, isOverride: false }));
      const q = (currency: string) => storeQuery({ currency, excludeCategory: 'pc-keys' });
      const pages = await Promise.all([service.findStorePage(q('MRU')), service.findStorePage(q('MRU')), service.findStorePage(q('MRU'))]);
      await service.findStorePage(q('MRU'));
      expect(prisma.product.findMany).toHaveBeenCalledTimes(1);
      expect(pages.map((p) => (p.data[0] as any).currency)).toEqual(['MRU', 'MRU', 'MRU']);
      // USD تُحسب وحدها، ولا تُعطى صفحة MRU المخزّنة لطلب USD ولا العكس
      const usd = await service.findStorePage(q('USD'));
      expect(prisma.product.findMany).toHaveBeenCalledTimes(2);
      expect(usd.data[0]).toMatchObject({ currency: 'USD', sellPrice: D('10') });
      const mru = await service.findStorePage(q('MRU'));
      expect(prisma.product.findMany).toHaveBeenCalledTimes(2);
      expect(mru.data[0]).toMatchObject({ currency: 'MRU', sellPrice: D('400') });
      // كل صفحة مفتاح مستقل
      await service.findStorePage(storeQuery({ currency: 'MRU', excludeCategory: 'pc-keys', page: 2 }));
      expect(prisma.product.findMany).toHaveBeenCalledTimes(3);
    });

    it('does not keep a failed page (pool timeout): the next visitor recomputes it', async () => {
      prisma.$transaction.mockRejectedValueOnce(new Error('P2024'));
      await expect(service.findStorePage(storeQuery({ currency: 'MRU' }))).rejects.toThrow('P2024');
      await service.findStorePage(storeQuery({ currency: 'MRU' }));
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    });

    it('rejects an unsupported currency like the full view', async () => {
      pricing.assertSupported.mockRejectedValueOnce(new BadRequestException('Currency XYZ is not supported'));
      await expect(service.findStorePage(storeQuery({ currency: 'XYZ' }))).rejects.toThrow(BadRequestException);
    });

    it('answers 503 (retry shortly) when too many uncached pages are loading, instead of queueing on the pool', async () => {
      const releases: Array<() => void> = [];
      prisma.$transaction.mockImplementation(() => new Promise((r) => releases.push(() => r([[product()], 1]))));
      // صفحتان تُحسبان و32 تنتظر: كلها صفحات مختلفة
      const pending = Array.from({ length: 34 }, (_, i) => service.findStorePage(storeQuery({ page: i + 1 })));
      await new Promise((r) => setImmediate(r));
      await expect(service.findStorePage(storeQuery({ page: 40 }))).rejects.toThrow(ServiceUnavailableException);
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      prisma.$transaction.mockImplementation((arg: any) => Promise.all(arg));
      for (const release of releases) release();
      await Promise.all(pending);
    });
  });

  describe('public fields (allowlist)', () => {
    it('the full list and the product page carry exactly the public fields, never a new column', async () => {
      const row = product({
        selfDelivery: true, lowStockAlert: 5, maxPerOrder: 10, sortOrder: 0, isFeatured: false, description: null, imageUrl: null,
        currency: 'USD', metadata: null, etaMinutes: null, createdAt: new Date(), updatedAt: new Date(), discountPercent: null,
        category: { id: 'c1', slug: 'games', nameAr: 'ألعاب', nameEn: 'Games' }, game: null,
        supplierNote: 'internal', futureSecret: 'x',
      });
      prisma.product.findMany.mockResolvedValue([row]);
      prisma.product.findFirst.mockResolvedValue(row);
      pricing.priceLoadedProduct.mockResolvedValue({ amount: D('10'), listAmount: D('10'), discountPercent: 0, currency: 'USD', isOverride: false });
      pricing.priceProduct.mockResolvedValue({ amount: D('10'), listAmount: D('10'), discountPercent: 0, currency: 'USD', isOverride: false });
      const list = (await service.findAllPublic(query())).data[0] as Record<string, unknown>;
      const one = (await service.findOnePublic('SKU1')) as Record<string, unknown>;
      for (const out of [list, one]) {
        // deferredMinutes اختياري: لا يظهر إلا لمنتج مؤجَّل التسليم له مدة
        expect(Object.keys(out).sort()).toEqual(PUBLIC_FIELDS.filter((f) => f !== 'deferredMinutes').sort());
        expect(out).not.toHaveProperty('futureSecret');
        expect(out).not.toHaveProperty('costPrice');
      }
    });
  });

  describe('findAllPublic', () => {
    it('defaults to the base currency and asserts it is supported', async () => {
      await service.findAllPublic(query());
      expect(pricing.assertSupported).toHaveBeenCalledWith('USD');
    });

    it('honours the requested currency and filters to active, non-deleted rows', async () => {
      await service.findAllPublic(query({ currency: 'EUR', categoryId: 'c1', gameId: 'g2', type: 'GIFT_CARD', isFeatured: true, search: 'card' }));
      expect(pricing.assertSupported).toHaveBeenCalledWith('EUR');
      const where = prisma.product.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ deletedAt: null, isActive: true, categoryId: 'c1', gameId: 'g2', type: 'GIFT_CARD', isFeatured: true });
      expect(where.AND).toEqual([{ OR: [
        { nameEn: { contains: 'card', mode: 'insensitive' } },
        { nameAr: { contains: 'card' } },
        { sku: { contains: 'card', mode: 'insensitive' } },
      ] }]);
    });

    it.each(['GTA', '  gta  ', 'جي تي اي', 'جي تي إيه', 'جي تي أيه', 'جي تي ايه', 'جي تي أي', 'جي تي إي'])('matches the GTA alias %s without removing public filters', async (search) => {
      await service.findAllPublic(query({ category: 'pc-keys', search }));
      const where = prisma.product.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ deletedAt: null, isActive: true, category: { slug: 'pc-keys' } });
      expect(where.AND).toHaveLength(1);
      expect(where.AND[0].OR).toEqual(expect.arrayContaining([
        { nameEn: { contains: 'Grand Theft Auto', mode: 'insensitive' } },
        { nameEn: { startsWith: 'GTA ', mode: 'insensitive' } },
        { nameAr: { contains: 'جي تي أيه' } },
        { nameAr: { contains: 'جي تي ايه' } },
        { nameAr: { contains: 'جي تي إيه' } },
      ]));
      expect(where.AND[0].OR).not.toContainEqual({ nameEn: { contains: search.trim(), mode: 'insensitive' } });
    });

    it('a category by its slug, or everything but one (the shop loads the catalog without the Steam keys)', async () => {
      await service.findAllPublic(query({ category: 'pc-keys' }));
      expect(prisma.product.findMany.mock.calls[0][0].where).toMatchObject({ category: { slug: 'pc-keys' } });
      await service.findAllPublic(query({ excludeCategory: 'pc-keys,intl-cards' }));
      expect(prisma.product.findMany.mock.calls[1][0].where).toMatchObject({ NOT: { category: { slug: { in: ['pc-keys', 'intl-cards'] } } } });
    });

    it('one game by its slug, so its page shows before the whole catalogue arrives', async () => {
      await service.findAllPublic(query({ game: 'pubg-mobile' }));
      expect(prisma.product.findMany.mock.calls[0][0].where).toMatchObject({ game: { slug: 'pubg-mobile' } });
    });

    it('the cards of one brand (every value and country of Adidas), cheapest first', async () => {
      await service.findAllPublic(query({ category: 'intl-cards', brand: 'adidas' }));
      const args = prisma.product.findMany.mock.calls[0][0];
      expect(args.where).toMatchObject({ AND: [{ metadata: { path: ['cardBrand', 'key'], equals: 'adidas' } }] });
      expect(args.orderBy).toEqual([{ sellPrice: 'asc' }, { nameAr: 'asc' }, { id: 'asc' }]);
      // ومنطقة واحدة منها: أستراليا
      await service.findAllPublic(query({ category: 'pc-keys', brand: 'elden-ring', area: 'AU' }));
      expect(prisma.product.findMany.mock.calls[1][0].where).toMatchObject({
        AND: [{ metadata: { path: ['cardBrand', 'key'], equals: 'elden-ring' } }, { metadata: { path: ['area', 'code'], equals: 'AU' } }],
      });
      // والبحث داخلها لا يمحو العلامة ولا المنطقة
      await service.findAllPublic(query({ category: 'intl-cards', brand: 'adidas', area: 'DE', search: '25' }));
      const and = prisma.product.findMany.mock.calls[2][0].where.AND;
      expect(and).toHaveLength(3);
      expect(and[2]).toHaveProperty('OR');
      expect(and.slice(0, 2)).toEqual([{ metadata: { path: ['cardBrand', 'key'], equals: 'adidas' } }, { metadata: { path: ['area', 'code'], equals: 'DE' } }]);
      expect(JSON.stringify(and[2])).toContain('"contains":"25"');
    });

    it('strips cost, prices the page and reports stock', async () => {
      prisma.product.findMany.mockResolvedValue([product({ selfDelivery: false })]);
      // a MANUAL product linked to an active supplier
      prisma.productProvider.groupBy.mockResolvedValue([{ productId: 'p1', _count: { _all: 1 } }]);
      const res = await service.findAllPublic(query());
      expect(pricing.pricingContext).toHaveBeenCalledWith('USD');
      const row = res.data[0] as any;
      expect(row.costPrice).toBeUndefined();
      // how the owner delivers stays internal; customers only see inStock
      expect(row.selfDelivery).toBeUndefined();
      expect(row.prices).toBeUndefined();
      expect(row.sellPrice).toEqual(D('10'));
      expect(row.currency).toBe('USD');
      expect(row.priceIsOverride).toBe(false);
      // MANUAL delivery, a supplier link and stockQty 5 -> in stock
      expect(row.inStock).toBe(true);
      expect(res.meta.total).toBe(1);
    });

    it('never tells a visitor how many units the owner holds: stock is capped at the order limit', async () => {
      prisma.product.findMany.mockResolvedValue([
        product({ id: 'big', stockQty: 250, maxPerOrder: 10, lowStockAlert: 20, selfDelivery: true }),
        product({ id: 'few', stockQty: 3, maxPerOrder: 10, lowStockAlert: 5, selfDelivery: true }),
        product({ id: 'open', stockQty: null, maxPerOrder: 10, lowStockAlert: null, selfDelivery: true }),
      ]);
      const res = await service.findAllPublic(query());
      const [big, few, open] = res.data as any[];
      // the store only needs "how many may I pick": never above the per-order limit
      expect(big.stockQty).toBe(10);
      expect(few.stockQty).toBe(3);
      expect(open.stockQty).toBeNull();
      // the owner's restock alert level is internal
      for (const row of res.data as any[]) expect('lowStockAlert' in row).toBe(false);
    });

    it('derives CODE_POOL stock from unused inventory counts', async () => {
      prisma.product.findMany.mockResolvedValue([
        product({ id: 'a', delivery: DeliveryMode.CODE_POOL }),
        product({ id: 'b', delivery: DeliveryMode.CODE_POOL }),
      ]);
      prisma.product.count.mockResolvedValue(2);
      prisma.productCode.groupBy.mockResolvedValue([{ productId: 'a', _count: { _all: 3 } }]);

      const res = await service.findAllPublic(query());
      const byId = new Map(res.data.map((r: any) => [r.id, r.inStock]));
      expect(byId.get('a')).toBe(true);  // has unused codes
      expect(byId.get('b')).toBe(false); // none in groupBy result -> out of stock
    });

    it('derives AUTO_PROVIDER stock from healthy providers', async () => {
      prisma.product.findMany.mockResolvedValue([
        product({ id: 'a', delivery: DeliveryMode.AUTO_PROVIDER }),
        product({ id: 'b', delivery: DeliveryMode.AUTO_PROVIDER }),
      ]);
      prisma.product.count.mockResolvedValue(2);
      prisma.productProvider.findMany.mockResolvedValue([
        { productId: 'b', providerCost: '5', provider: { code: 'gamesdrop', balance: 100, balanceCurrency: 'USD', balanceAt: new Date() } },
      ]);

      const res = await service.findAllPublic(query());
      const byId = new Map(res.data.map((r: any) => [r.id, r.inStock]));
      expect(byId.get('a')).toBe(false);
      expect(byId.get('b')).toBe(true);
    });

    it('shows «unavailable» when no linked supplier has the balance for the cost (owner, 19 Dec 2026)', async () => {
      prisma.product.findMany.mockResolvedValue([
        product({ id: 'poor', delivery: DeliveryMode.AUTO_PROVIDER }),
        product({ id: 'unknown', delivery: DeliveryMode.AUTO_PROVIDER }),
        product({ id: 'mixed', delivery: DeliveryMode.AUTO_PROVIDER }),
        product({ id: 'gd-unknown', delivery: DeliveryMode.AUTO_PROVIDER }),
      ]);
      prisma.product.count.mockResolvedValue(4);
      const now = new Date();
      prisma.productProvider.findMany.mockResolvedValue([
        { productId: 'poor', providerCost: '5', provider: { code: 'bulkepin', balance: 0, balanceCurrency: 'USD', balanceAt: now } },
        { productId: 'unknown', providerCost: '5', provider: { code: 'fazercards', balance: 0, balanceCurrency: null, balanceAt: null } },
        { productId: 'mixed', providerCost: '5', provider: { code: 'bulkepin', balance: 0, balanceCurrency: 'USD', balanceAt: now } },
        { productId: 'mixed', providerCost: '5.2', provider: { code: 'reloadly', balance: 50, balanceCurrency: 'USD', balanceAt: now } },
        { productId: 'gd-unknown', providerCost: '5', provider: { code: 'gamesdrop', balance: 0, balanceCurrency: null, balanceAt: null } },
      ]);
      const res = await service.findAllPublic(query());
      const byId = new Map(res.data.map((r: any) => [r.id, r.inStock]));
      expect(byId.get('poor')).toBe(false);
      expect(byId.get('unknown')).toBe(false);
      expect(byId.get('mixed')).toBe(true);
      expect(byId.get('gd-unknown')).toBe(true);
    });

    it('treats a null stockQty as unlimited for MANUAL products', async () => {
      prisma.product.findMany.mockResolvedValue([
        product({ id: 'a', delivery: DeliveryMode.MANUAL, stockQty: null, selfDelivery: true }),
        product({ id: 'b', delivery: DeliveryMode.MANUAL, stockQty: 0, selfDelivery: true }),
      ]);
      prisma.product.count.mockResolvedValue(2);
      const res = await service.findAllPublic(query());
      const byId = new Map(res.data.map((r: any) => [r.id, r.inStock]));
      expect(byId.get('a')).toBe(true);
      expect(byId.get('b')).toBe(false);
    });

    it('greys out a MANUAL product with no supplier, no code stock and no self-delivery', async () => {
      prisma.product.findMany.mockResolvedValue([
        product({ id: 'none', stockQty: null, selfDelivery: false }),
        product({ id: 'linked', stockQty: null, selfDelivery: false }),
      ]);
      prisma.product.count.mockResolvedValue(2);
      prisma.productProvider.groupBy.mockResolvedValue([{ productId: 'linked', _count: { _all: 1 } }]);
      const res = await service.findAllPublic(query());
      const byId = new Map(res.data.map((r: any) => [r.id, r.inStock]));
      // still listed (greyed in the store), just not orderable
      expect(byId.get('none')).toBe(false);
      expect(byId.get('linked')).toBe(true);
    });
  });

  describe('findOnePublic', () => {
    it('returns a priced, cost-stripped product resolved by id or sku', async () => {
      const res: any = await service.findOnePublic('SKU1');
      const where = prisma.product.findFirst.mock.calls[0][0].where;
      // a SKU is not a UUID, so it must not be compared to the uuid id column (Postgres rejects it)
      expect(where.OR).toEqual([{ sku: 'SKU1' }]);
      expect(res.costPrice).toBeUndefined();
      expect(res.sellPrice).toEqual(D('10'));
      expect(pricing.priceProduct).toHaveBeenCalledWith('p1', 'USD');
    });

    it('caps the stock count at the order limit and hides the restock alert level', async () => {
      prisma.product.findFirst.mockResolvedValue(product({ stockQty: 400, maxPerOrder: 5, lowStockAlert: 30, selfDelivery: true }));
      const res: any = await service.findOnePublic('SKU1');
      expect(res.stockQty).toBe(5);
      expect('lowStockAlert' in res).toBe(false);
    });

    it('matches a UUID against id or sku', async () => {
      const id = '7d052398-e9a0-466b-bda8-ffdd7d2dd940';
      await service.findOnePublic(id);
      expect(prisma.product.findFirst.mock.calls[0][0].where.OR).toEqual([{ id }, { sku: id }]);
    });

    it('uses the requested currency', async () => {
      await service.findOnePublic('SKU1', 'EUR');
      expect(pricing.priceProduct).toHaveBeenCalledWith('p1', 'EUR');
    });

    it('throws NotFound for a missing or inactive product', async () => {
      prisma.product.findFirst.mockResolvedValue(null);
      await expect(service.findOnePublic('ghost')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('checks CODE_POOL stock via unused-code count', async () => {
      prisma.product.findFirst.mockResolvedValue(product({ delivery: DeliveryMode.CODE_POOL }));
      prisma.productCode.groupBy.mockResolvedValue([{ productId: 'p1', _count: { _all: 2 } }]);
      const res: any = await service.findOnePublic('p1');
      expect(res.inStock).toBe(true);
      expect(prisma.productCode.groupBy.mock.calls[0][0].where).toEqual({ productId: { in: ['p1'] }, isUsed: false });
    });

    it('checks AUTO_PROVIDER stock via healthy-provider count', async () => {
      prisma.product.findFirst.mockResolvedValue(product({ delivery: DeliveryMode.AUTO_PROVIDER }));
      const res: any = await service.findOnePublic('p1');
      expect(res.inStock).toBe(false);
    });

    it('applies the same MANUAL rule as the list', async () => {
      prisma.product.findFirst.mockResolvedValue(product({ stockQty: null, selfDelivery: false }));
      expect(((await service.findOnePublic('p1')) as any).inStock).toBe(false);

      prisma.product.findFirst.mockResolvedValue(product({ stockQty: null, selfDelivery: true }));
      const res: any = await service.findOnePublic('p1');
      expect(res.inStock).toBe(true);
      expect(res.selfDelivery).toBeUndefined();
    });
  });

  describe('findOneAdmin', () => {
    it('returns the staff view of one product, or NotFound', async () => {
      prisma.product.findFirst.mockResolvedValue(product());
      expect(await service.findOneAdmin('p1')).toEqual(product());
      expect(prisma.product.findFirst.mock.calls[0][0].where).toEqual({ id: 'p1', deletedAt: null });

      prisma.product.findFirst.mockResolvedValue(null);
      await expect(service.findOneAdmin('ghost')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('findAllAdmin', () => {
    it('includes cost and computes margin percent', async () => {
      const res: any = await service.findAllAdmin(query());
      // the owner sees what customers see: no supplier, no codes, not self-delivered
      expect(res.data[0].inStock).toBe(false);
      // margin = (10 - 4) / 10 * 100 = 60
      expect(res.data[0].marginPercent.toString()).toBe('60');
      expect(res.data[0].costPrice).toEqual(D('4'));
    });

    it('guards against divide-by-zero when sellPrice is 0', async () => {
      prisma.product.findMany.mockResolvedValue([product({ sellPrice: D('0'), costPrice: D('0') })]);
      const res: any = await service.findAllAdmin(query());
      expect(res.data[0].marginPercent.toString()).toBe('0');
    });

    it('filters by isActive and search on name/sku', async () => {
      await service.findAllAdmin(query({ isActive: false, search: 'sku', gameId: 'g1', type: 'GIFT_CARD' }));
      const where = prisma.product.findMany.mock.calls[0][0].where;
      expect(where.isActive).toBe(false);
      expect(where.gameId).toBe('g1');
      expect(where.AND).toEqual([{ OR: [
        { nameEn: { contains: 'sku', mode: 'insensitive' } },
        { nameAr: { contains: 'sku' } }, // the owner searches in Arabic
        { sku: { contains: 'sku', mode: 'insensitive' } },
      ] }]);
    });

    it('matches every word on its own, in any order ("ببجي 60" finds "ببجي موبايل 60 شدة")', async () => {
      await service.findAllAdmin(query({ search: '  ببجي   60 ' }));
      const where = prisma.product.findMany.mock.calls[0][0].where;
      expect(where.AND).toHaveLength(2);
      expect(where.AND[0].OR[1]).toEqual({ nameAr: { contains: 'ببجي' } });
      expect(where.AND[1].OR[1]).toEqual({ nameAr: { contains: '60' } });
    });
  });

  describe('create', () => {
    const dto = () => ({
      sku: 'NEW', type: 'GIFT_CARD', delivery: DeliveryMode.MANUAL,
      nameEn: 'N', nameAr: 'N', categoryId: 'c1', costPrice: 4, sellPrice: 10,
    }) as any;

    it('creates the product in the base currency and audits it', async () => {
      const res: any = await service.create(dto(), 'admin1');
      const data = prisma.product.create.mock.calls[0][0].data;
      expect(data.currency).toBe('USD');
      expect(data.prices).toBeUndefined();
      expect(res.sku).toBe('NEW');
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'catalog.product.create' }) }),
      );
    });

    it('nests price overrides when supplied and validates each currency', async () => {
      await service.create({ ...dto(), prices: [{ currencyCode: 'EUR', sellPrice: 9 }] }, 'admin1');
      expect(pricing.assertSupported).toHaveBeenCalledWith('EUR');
      const data = prisma.product.create.mock.calls[0][0].data;
      expect(data.prices).toEqual({ create: [{ currencyCode: 'EUR', sellPrice: 9 }] });
    });

    it('rejects two fixed prices for the same currency', async () => {
      const prices = [{ currencyCode: 'EUR', sellPrice: 9 }, { currencyCode: 'EUR', sellPrice: 8 }];
      await expect(service.create({ ...dto(), prices }, 'admin1')).rejects.toThrow('same currency');
      expect(prisma.product.create).not.toHaveBeenCalled();
    });

    it('rejects a product that would sell below cost', async () => {
      await expect(service.create({ ...dto(), sellPrice: 3, costPrice: 4 }, 'admin1')).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.product.create).not.toHaveBeenCalled();
    });

    it('stores the owner discount', async () => {
      await service.create({ ...dto(), discountPercent: 20 }, 'admin1');
      expect(prisma.product.create.mock.calls[0][0].data.discountPercent).toBe(20);
    });

    it('rejects a discount that would sell below cost', async () => {
      // 10 at 70% off = 3, below the cost of 4
      await expect(service.create({ ...dto(), discountPercent: 70 }, 'admin1')).rejects.toThrow('discountPercent');
      expect(prisma.product.create).not.toHaveBeenCalled();
    });

    it('rejects an invalid categoryId', async () => {
      prisma.category.findFirst.mockResolvedValue(null);
      await expect(service.create(dto(), 'admin1')).rejects.toThrow('Invalid categoryId');
    });

    it('rejects an invalid gameId', async () => {
      prisma.game.findFirst.mockResolvedValue(null);
      await expect(service.create({ ...dto(), gameId: 'bad' }, 'admin1')).rejects.toThrow('Invalid gameId');
    });

    it('requires a game link for GAME_TOPUP products', async () => {
      await expect(service.create({ ...dto(), type: 'GAME_TOPUP' }, 'admin1')).rejects.toThrow('GAME_TOPUP');
    });
  });

  describe('update', () => {
    it('updates scalars and audits before/after', async () => {
      const res: any = await service.update('p1', { nameEn: 'Renamed', categoryId: 'c1' } as any, 'admin1');
      expect(prisma.product.update).toHaveBeenCalled();
      expect(res.nameEn).toBe('Renamed');
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'catalog.product.update' }) }),
      );
    });

    it('applies the loss guard on update too, including the discount', async () => {
      await expect(
        service.update('p1', { categoryId: 'c1', sellPrice: 10, costPrice: 4, discountPercent: 70 } as any, 'admin1'),
      ).rejects.toThrow('discountPercent');
      await expect(
        service.update('p1', { categoryId: 'c1', sellPrice: 3, costPrice: 4 } as any, 'admin1'),
      ).rejects.toThrow('sellPrice is below costPrice');
      expect(prisma.product.update).not.toHaveBeenCalled();
    });

    it('takes a partial edit and checks it against the saved product', async () => {
      prisma.product.findFirst.mockResolvedValue({
        id: 'p1', categoryId: 'c1', gameId: null, type: 'GIFT_CARD', sellPrice: 10, costPrice: 8, discountPercent: null, prices: [],
      });
      // hiding a product sends nothing else
      await service.update('p1', { isActive: false } as any, 'admin1');
      expect(prisma.product.update.mock.calls[0][0].data).toMatchObject({ isActive: false });
      expect(prisma.product.update.mock.calls[0][0].data).not.toHaveProperty('sellPrice');
      // a new price alone is still compared with the saved cost
      await expect(service.update('p1', { sellPrice: 5 } as any, 'admin1')).rejects.toThrow('sellPrice is below costPrice');
      await expect(service.update('p1', { discountPercent: 50 } as any, 'admin1')).rejects.toThrow('discountPercent');
    });

    it('throws NotFound when the product is missing', async () => {
      prisma.product.findFirst.mockResolvedValue(null);
      await expect(service.update('nope', { categoryId: 'c1' } as any, 'admin1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('replaces price overrides transactionally', async () => {
      await service.update('p1', { categoryId: 'c1', prices: [{ currencyCode: 'EUR', sellPrice: 8 }] } as any, 'admin1');
      expect(pricing.assertSupported).toHaveBeenCalledWith('EUR');
      expect(prisma.productPrice.deleteMany).toHaveBeenCalledWith({ where: { productId: 'p1' } });
      expect(prisma.productPrice.createMany).toHaveBeenCalledWith({ data: [{ currencyCode: 'EUR', sellPrice: 8, productId: 'p1' }] });
    });

    it('an empty list clears every fixed price, so each currency goes back to automatic', async () => {
      await service.update('p1', { categoryId: 'c1', prices: [] } as any, 'admin1');
      expect(prisma.productPrice.deleteMany).toHaveBeenCalledWith({ where: { productId: 'p1' } });
      expect(prisma.productPrice.createMany).toHaveBeenCalledWith({ data: [] });
    });

    it('a currency left out of the list loses its fixed price; the others are rewritten', async () => {
      await service.update('p1', { categoryId: 'c1', prices: [{ currencyCode: 'XOF', sellPrice: 1500 }] } as any, 'admin1');
      expect(prisma.productPrice.deleteMany).toHaveBeenCalledWith({ where: { productId: 'p1' } });
      expect(prisma.productPrice.createMany).toHaveBeenCalledWith({ data: [{ currencyCode: 'XOF', sellPrice: 1500, productId: 'p1' }] });
    });

    it('rejects two fixed prices for the same currency before touching the database', async () => {
      const prices = [{ currencyCode: 'MRU', sellPrice: 100 }, { currencyCode: 'MRU', sellPrice: 120 }];
      await expect(service.update('p1', { categoryId: 'c1', prices } as any, 'admin1')).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.productPrice.deleteMany).not.toHaveBeenCalled();
      expect(prisma.product.update).not.toHaveBeenCalled();
    });

    it('leaves prices untouched when the dto omits them', async () => {
      await service.update('p1', { categoryId: 'c1' } as any, 'admin1');
      expect(prisma.productPrice.deleteMany).not.toHaveBeenCalled();
      expect(prisma.productPrice.createMany).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('soft-deletes when no fulfilment is in flight', async () => {
      const res = await service.remove('p1', 'admin1');
      const call = prisma.product.update.mock.calls[0][0];
      expect(call.data.isActive).toBe(false);
      expect(call.data.deletedAt).toBeInstanceOf(Date);
      expect(res).toEqual({ message: 'Product deleted' });
    });

    it('refuses to delete while order items are pending/processing', async () => {
      prisma.orderItem.count.mockResolvedValue(2);
      await expect(service.remove('p1', 'admin1')).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.product.update).not.toHaveBeenCalled();
    });
  });

  describe('تجميد سعر البيع', () => {
    it('locks: merges metadata.priceLocked in the database (jsonb), with an audit entry, in one transaction', async () => {
      prisma.product.findFirst.mockResolvedValue({ id: 'p1', metadata: { guide: 1 } });
      prisma.$executeRaw = jest.fn().mockResolvedValue(1);
      const res = await service.setPriceLock('p1', true, 'owner');
      expect(res).toEqual({ id: 'p1', priceLocked: { at: expect.any(String), by: 'owner' } });
      const sql = prisma.$executeRaw.mock.calls[0][0].join('?');
      expect(sql).toContain("jsonb_build_object('priceLocked'");
      // لا كتابة للبيانات كاملة من قراءة سابقة
      expect(prisma.product.update).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'owner', action: 'catalog.product.price_lock', entityId: 'p1' }) });
    });

    it('unlocks by removing only the lock key, and does nothing when already in the asked state', async () => {
      prisma.product.findFirst.mockResolvedValue({ id: 'p1', metadata: { priceLocked: { at: 'x', by: 'o' }, lockedStop: { at: 'y' } } });
      prisma.$executeRaw = jest.fn().mockResolvedValue(1);
      await service.setPriceLock('p1', false, 'owner');
      expect(prisma.$executeRaw.mock.calls[0][0].join('?')).toContain("- 'priceLocked'");
      prisma.$executeRaw.mockClear();
      prisma.product.findFirst.mockResolvedValue({ id: 'p1', metadata: {} });
      expect(await service.setPriceLock('p1', false, 'owner')).toEqual({ id: 'p1', priceLocked: null });
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
    });

    it('the owner showing or hiding a product by hand clears the automatic stop marks (the lock stays)', () => {
      const meta = { priceLocked: { at: 'x' }, lockedStop: { at: 'y' }, autoFrozen: {}, keyPaused: true, priceJumpStop: {}, guide: 1 };
      expect(ownerMetadata({ metadata: meta, isActive: false }, { isActive: true })).toEqual({ priceLocked: { at: 'x' }, guide: 1 });
      // إخفاء المالك بيده يُعلَّم ownerHidden: وضع التجربة لا يُظهره أبدًا
      expect(ownerMetadata({ metadata: { keyPaused: true }, isActive: true }, { isActive: false })).toEqual({ ownerHidden: true });
      // الظهور لم يتغيّر: لا شيء يُمحى
      expect(ownerMetadata({ metadata: meta, isActive: false }, { isActive: false })).toBeUndefined();
    });

    it('marks a hand-hidden product for trial mode, and showing it again lifts the mark (and trialOnly)', () => {
      expect(ownerMetadata({ metadata: null, isActive: true }, { isActive: false })).toEqual({ ownerHidden: true });
      // قرار المالك بيده يحسم المسودة والمفتاح المخفي آليًا
      expect(ownerMetadata({ metadata: { gamesdropDraft: { brand: 'x' }, keyPruned: true }, isActive: true }, { isActive: false }))
        .toEqual({ ownerHidden: true });
      expect(ownerMetadata({ metadata: { gamesdropDraft: { brand: 'x' }, guide: 1 }, isActive: false }, { isActive: true })).toEqual({ guide: 1 });
      expect(ownerMetadata({ metadata: { ownerHidden: true, guide: 1 }, isActive: false }, { isActive: true })).toEqual({ guide: 1 });
      expect(ownerMetadata({ metadata: { trialOnly: { at: 'x' } }, isActive: false }, { isActive: true })).toEqual({});
      // نفس الظهور ولا علامة: لا تغيير في البيانات
      expect(ownerMetadata({ metadata: { guide: 1 }, isActive: false }, { isActive: true })).toBeUndefined();
      // تعديل عادي يرسل metadata لا يمحو العلامة
      expect(keepInternalMetadata({ ownerHidden: true }, { guide: 2 })).toEqual({ guide: 2, ownerHidden: true });
    });

    it('owner showing or hiding by hand clears the «supplier charged above the cap» stop; ordinary edits keep it', () => {
      const stop = { supplierCapStop: { 'prov-1': { hidProduct: true } } };
      expect(ownerMetadata({ metadata: { ...stop, guide: 1 }, isActive: false }, { isActive: true })).toEqual({ guide: 1 });
      expect(ownerMetadata({ metadata: stop, isActive: true }, { isActive: false })).toEqual({ ownerHidden: true });
      expect(keepInternalMetadata(stop, { guide: 2 })).toEqual({ guide: 2, ...stop });
    });

    it('a deleted or unknown product is a 404', async () => {
      prisma.product.findFirst.mockResolvedValue(null);
      await expect(service.setPriceLock('nope', true, 'owner')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('an ordinary edit that sends metadata keeps the lock and the stop marks', () => {
      expect(keepInternalMetadata({ priceLocked: { at: 'x' }, lockedStop: { at: 'y' }, guide: 1 }, { guide: 2 }))
        .toEqual({ guide: 2, priceLocked: { at: 'x' }, lockedStop: { at: 'y' } });
      expect(keepInternalMetadata({ priceLocked: { at: 'x' } }, undefined)).toBeUndefined();
    });
  });
});
