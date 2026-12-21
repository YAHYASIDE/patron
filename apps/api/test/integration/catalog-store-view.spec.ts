import { PrismaService } from '../../src/common/prisma/prisma.service';
import { PricingService } from '../../src/modules/catalog/pricing.service';
import { ProductsService, STORE_FIELDS } from '../../src/modules/catalog/products.service';
import { PublicProductsQueryDto, storeViewQuery } from '../../src/modules/catalog/dto/catalog.dto';
import { plainToInstance } from 'class-transformer';

/**
 * عرض المتجر (view=store) على قاعدة حقيقية: الكتالوج كله خارج الأقسام الكبيرة في صفحة واحدة فوق 100،
 * بالحقول المسموحة فقط، وبالسعر نفسه الذي يعطيه العرض الكامل (سعر ثابت بالأوقية وخصم)، ومخزّن لكل عملة وحدها.
 */
describe('Catalogue store view (view=store)', () => {
  let prisma: PrismaService;
  let pricing: PricingService;
  let products: ProductsService;
  let cards: string;
  let keys: string;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    pricing = new PricingService(prisma, { get: () => undefined } as any);
  });

  afterAll(() => prisma.$disconnect());

  /** طلب المتجر كما يصل بعد storeViewQuery في المتحكم. */
  const q = (over: Record<string, unknown> = {}) => {
    const parsed = storeViewQuery(plainToInstance(PublicProductsQueryDto, { view: 'store', excludeCategory: 'pc-keys', ...over }));
    if ('error' in parsed) throw new Error(parsed.error);
    return parsed;
  };
  const full = (over: Record<string, unknown> = {}) => ({ page: 1, limit: 100, skip: 0, ...over }) as any;

  beforeEach(async () => {
    products = new ProductsService(prisma, pricing);
    await prisma.currency.create({ data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    await prisma.currency.create({ data: { code: 'MRU', nameAr: 'أوقية', nameEn: 'Ouguiya', symbol: 'MRU', decimals: 0 } });
    await prisma.fxRate.create({ data: { baseCurrency: 'USD', quoteCurrency: 'MRU', rate: 40, source: 'MANUAL' } });
    cards = (await prisma.category.create({ data: { slug: 'gift-cards', nameAr: 'بطاقات', nameEn: 'Cards' } })).id;
    keys = (await prisma.category.create({ data: { slug: 'pc-keys', nameAr: 'مفاتيح', nameEn: 'Keys' } })).id;
    const game = await prisma.game.create({
      data: {
        slug: 'pubg', nameAr: 'ببجي', nameEn: 'PUBG', categoryId: cards,
        inputSchema: [{ key: 'player_id', type: 'text', labelAr: 'المعرّف', labelEn: 'ID', required: true }],
      },
    });
    // 140 منتجًا عاديًا (أكثر من صفحة العرض الكامل)، ومفتاح في قسم كبير، ومنتج أخفاه المالك
    await prisma.product.createMany({
      data: Array.from({ length: 140 }, (_, i) => ({
        sku: `GC-X-${String(i).padStart(3, '0')}`, type: 'GIFT_CARD' as const, delivery: 'MANUAL' as const,
        nameAr: `بطاقة ${i}`, nameEn: `Card ${i}`, costPrice: 1, sellPrice: 2, currency: 'USD', categoryId: cards,
        selfDelivery: true,
      })),
    });
    await prisma.product.create({
      data: {
        sku: 'PUBG-660', type: 'GAME_TOPUP', delivery: 'MANUAL', nameAr: 'ببجي 660 شدة', nameEn: 'PUBG 660 UC',
        costPrice: 8, sellPrice: 10, discountPercent: 10, currency: 'USD', categoryId: cards, gameId: game.id,
        selfDelivery: true, stockQty: 500, maxPerOrder: 5, lowStockAlert: 50,
        metadata: {
          guide: { after: [{ ar: 'افتح اللعبة' }] }, gamesdropImport: { productId: 'secret' }, priceLocked: { at: 'x' },
          autoFrozen: { cost: 8 }, margin: 25,
        },
        prices: { create: { currencyCode: 'MRU', sellPrice: 450 } },
      },
    });
    await prisma.product.create({
      data: { sku: 'KEY-STEAM-1', type: 'LICENSE', delivery: 'MANUAL', nameAr: 'مفتاح', nameEn: 'Key', costPrice: 1, sellPrice: 2, currency: 'USD', categoryId: keys, selfDelivery: true },
    });
    await prisma.product.create({
      data: { sku: 'HIDDEN-1', type: 'GIFT_CARD', delivery: 'MANUAL', nameAr: 'مخفي', nameEn: 'Hidden', costPrice: 1, sellPrice: 2, currency: 'USD', categoryId: cards, isActive: false },
    });
  });

  it('serves the whole catalogue (bulk sections excluded) in one page above 100, with the store fields only', async () => {
    const page = await products.findStorePage(q({ currency: 'MRU' }));
    expect(page.meta).toEqual({ page: 1, limit: 1000, total: 141, pages: 1 });
    expect(page.data).toHaveLength(141);
    const skus = page.data.map((p) => p.sku);
    expect(skus).not.toContain('KEY-STEAM-1');
    expect(skus).not.toContain('HIDDEN-1');

    for (const row of page.data) {
      for (const k of Object.keys(row)) expect(STORE_FIELDS).toContain(k);
    }
    const pubg = page.data.find((p) => p.sku === 'PUBG-660') as Record<string, any>;
    for (const k of ['costPrice', 'selfDelivery', 'lowStockAlert', 'prices', 'providers']) expect(pubg).not.toHaveProperty(k);
    expect(pubg.metadata).toEqual({ guide: { after: [{ ar: 'افتح اللعبة' }] } });
    expect(JSON.stringify(page)).not.toContain('secret');
    expect(pubg.stockQty).toBe(5);
    expect(pubg.game.inputSchema).toHaveLength(1);
  });

  it('prices exactly like the full view: fixed ouguiya price with the discount, and the dollar price', async () => {
    for (const currency of ['MRU', 'USD']) {
      const store = await products.findStorePage(q({ currency }));
      const fullPage = await products.findAllPublic(full({ currency, search: 'PUBG' }));
      const a = store.data.find((p) => p.sku === 'PUBG-660') as Record<string, any>;
      const b = fullPage.data.find((p) => p.sku === 'PUBG-660') as Record<string, any>;
      expect({ sell: a.sellPrice, list: a.listPrice, off: a.discountPercent, cur: a.currency, inStock: a.inStock }).toEqual({
        sell: b.sellPrice, list: b.listPrice, off: b.discountPercent, cur: b.currency, inStock: b.inStock,
      });
      expect(a.currency).toBe(currency);
    }
    const mru = await products.findStorePage(q({ currency: 'MRU' }));
    expect(String((mru.data.find((p) => p.sku === 'PUBG-660') as any).sellPrice)).toBe('405'); // 450 أوقية − 10%
  });

  it('keeps each currency in its own cache entry for the TTL', async () => {
    const mru = await products.findStorePage(q({ currency: 'MRU' }));
    const usd = await products.findStorePage(q({ currency: 'USD' }));
    expect(new Set(mru.data.map((p) => p.currency))).toEqual(new Set(['MRU']));
    expect(new Set(usd.data.map((p) => p.currency))).toEqual(new Set(['USD']));

    // تغيير في القاعدة لا يظهر قبل انقضاء المدة (الحساب مخزّن)، وعرض السعر يقرأ القاعدة دائمًا
    await prisma.productPrice.updateMany({ where: { currencyCode: 'MRU' }, data: { sellPrice: 500 } });
    const cached = await products.findStorePage(q({ currency: 'MRU' }));
    expect(String((cached.data.find((p) => p.sku === 'PUBG-660') as any).sellPrice)).toBe('405');
    const fresh = await new ProductsService(prisma, pricing).findStorePage(q({ currency: 'MRU' }));
    expect(String((fresh.data.find((p) => p.sku === 'PUBG-660') as any).sellPrice)).toBe('450');
  });
  it('the full view (list and product page) carries exactly the public field list', async () => {
    const expected = [
      'category', 'categoryId', 'createdAt', 'currency', 'deferredDelivery', 'deletedAt', 'delivery', 'description', 'discountPercent',
      'etaMinutes', 'game', 'gameId', 'id', 'imageUrl', 'inStock', 'isActive', 'isFeatured', 'listPrice', 'maxPerOrder',
      'metadata', 'nameAr', 'nameEn', 'priceIsOverride', 'sellPrice', 'sku', 'sortOrder', 'stockQty', 'type', 'updatedAt',
    ];
    const list = await products.findAllPublic(full({ currency: 'MRU', search: 'PUBG' }));
    const one = await products.findOnePublic('PUBG-660', 'MRU');
    for (const row of [list.data[0], one] as Array<Record<string, unknown>>) {
      expect(Object.keys(row).sort()).toEqual(expected);
      expect(JSON.stringify(row)).not.toContain('secret');
    }
  });
  it('يمر عبر جميع الأقسام والصفحات دون تكرار أو كشف عناصر مخفية', async () => {
    const ids = new Set<string>();
    let after: string | undefined;
    for (let i = 0; i < 6; i++) {
      const page = await products.findAllPublic(full({ currency: 'MRU', limit: 32, after }));
      expect(page.meta.total).toBe(142);
      for (const p of page.data) {
        expect(ids.has(p.id as string)).toBe(false);
        expect(p.sku).not.toBe('HIDDEN-1');
        ids.add(p.id as string);
      }
      if (page.data.length < 32) break;
      after = page.data.at(-1)?.id as string;
    }
    expect(ids.size).toBe(142);
  });

});
