import { PrismaService } from '../../src/common/prisma/prisma.service';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { ReferenceService } from '../../src/common/reference/reference.service';
import { PricingService } from '../../src/modules/catalog/pricing.service';
import { ProductsService } from '../../src/modules/catalog/products.service';
import { TrialModeService } from '../../src/modules/catalog/trial-mode.service';
import { QuotesService } from '../../src/modules/orders/quotes.service';
import { BulkCatalogService } from '../../src/modules/providers/bulk-catalog.service';
import { TrialCatalogService } from '../../src/modules/providers/trial-catalog.service';
import { ReloadlyAdapter } from '../../src/modules/providers/adapters/reloadly.adapter';
import type { CensusOffer } from '../../src/modules/providers/catalog-census';

/**
 * «وضع التجربة: إظهار كل منتجات الموردين» على قاعدة بيانات حقيقية: شروط jsonb (وجود العلامات وغياب
 * ownerHidden) في استعلامات Prisma وSQL المباشر لا يثبتها Prisma مزيّف.
 */
describe('Trial mode: show every supplier product', () => {
  let prisma: PrismaService;
  let trial: TrialModeService;
  let products: ProductsService;
  let quotes: QuotesService;
  let customerId: string;
  let ownerId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });

  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    // خدمات جديدة لكل اختبار: ذاكرة الإعداد (10 ثوانٍ) لا تنتقل من اختبار إلى آخر
    const pricing = new PricingService(prisma, { get: () => undefined } as any);
    const crypto = new CryptoService({ getOrThrow: () => 'a'.repeat(64) } as any);
    trial = new TrialModeService(prisma);
    products = new ProductsService(prisma, pricing, trial);
    quotes = new QuotesService(prisma, pricing, crypto, new ReferenceService(prisma), undefined, trial);
    await prisma.currency.create({ data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    const airtime = (await prisma.category.create({ data: { slug: 'intl-airtime', nameAr: 'رصيد الهاتف للدول', nameEn: 'Airtime' } })).id;
    const cards = (await prisma.category.create({ data: { slug: 'intl-cards', nameAr: 'بطاقات الدول الأخرى', nameEn: 'Cards' } })).id;
    customerId = (await prisma.user.create({ data: { phone: '+22222000001', fullName: 'زبون', phoneVerifiedAt: new Date() } })).id;
    ownerId = (await prisma.user.create({ data: { email: 'owner@shop.test', fullName: 'المالك' } })).id;
    const reloadly = await prisma.provider.create({ data: { code: 'reloadly', name: 'Reloadly', baseUrl: 'https://r.test', apiKeyEnc: 'x' } });
    const gamesdrop = await prisma.provider.create({ data: { code: 'gamesdrop', name: 'GamesDrop', baseUrl: 'https://g.test', apiKeyEnc: 'x' } });

    const make = async (sku: string, categoryId: string, over: Record<string, unknown>, link?: { providerId: string; isActive: boolean }) => {
      const p = await prisma.product.create({
        data: {
          sku, type: 'GIFT_CARD', delivery: 'AUTO_PROVIDER', nameAr: sku, nameEn: sku, costPrice: 4, sellPrice: 5, currency: 'USD', categoryId,
          ...over,
        },
      });
      if (link) await prisma.productProvider.create({ data: { productId: p.id, providerId: link.providerId, providerSku: `s-${sku}`, providerCost: 4.1, isActive: link.isActive } });
      ids[sku] = p.id;
    };
    const rl = { providerId: reloadly.id, isActive: true };
    // ظاهر عادي
    await make('AIR-OK', airtime, { isActive: true }, rl);
    // حجبته بوابة الرصيد (رصيد Reloadly أقل من 10$)
    await make('AIR-LOW', airtime, { isActive: false, metadata: { airtimeHeld: { reason: 'low_balance' } } }, rl);
    // حجبته حصة الرصيد (تكلفته فوق نصف الرصيد)
    await make('AIR-COST', airtime, { isActive: false, metadata: { airtimeHeld: { reason: 'cost_above_balance' } } }, rl);
    // أخفاه المالك بيده (بلا علامة آلية)، وآخر أخفاه فوق علامة آلية
    await make('OWNER-PLAIN', airtime, { isActive: false }, rl);
    await make('OWNER-FLAGGED', airtime, { isActive: false, metadata: { airtimeHeld: { reason: 'low_balance' }, ownerHidden: true } }, rl);
    // نفد عند المورّد (قسم البطاقات)
    await make('GD-PAUSED', cards, {
      isActive: false,
      metadata: { keyPaused: true, cardBrand: { key: 'steam', ar: 'ستيم', en: 'Steam' }, area: { code: 'US', ar: 'الولايات المتحدة', en: 'United States', rank: 5 } },
    }, { providerId: gamesdrop.id, isActive: true });
    // مسودة استيراد لم تُفعَّل (تسليم يدوي، الربط مطفأ)
    await make('GD-DRAFT', cards, { isActive: false, delivery: 'MANUAL', metadata: { gamesdropDraft: { reviewRequired: true } } }, { providerId: gamesdrop.id, isActive: false });
  });

  const listed = async () => {
    const page = await products.findAllPublic({ page: 1, limit: 50, skip: 0 } as any);
    return Object.fromEntries(page.data.map((p: any) => [p.sku, p.inStock]));
  };
  const quote = (sku: string) => quotes.create(customerId, { currency: 'USD', items: [{ productId: ids[sku], quantity: 1 }] } as any);
  const snapshot = () =>
    prisma.product.findMany({ select: { sku: true, isActive: true, metadata: true, sellPrice: true }, orderBy: { sku: 'asc' } });

  it('off (no setting): only active products show, as before', async () => {
    expect(await listed()).toEqual({ 'AIR-OK': true });
    await expect(quote('AIR-LOW')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });
    await expect(products.findOnePublic('AIR-LOW')).rejects.toThrow('Product not found');
    expect((await products.cardBrands({ page: 1, limit: 20, skip: 0 } as any)).data).toEqual([]);
  });

  it('on: shows the low-balance airtime section and the cost-held products, buyable; out-of-stock shows unavailable', async () => {
    const before = await snapshot();
    await trial.set(true, ownerId);

    expect(await listed()).toEqual({
      'AIR-OK': true,
      'AIR-LOW': true,
      'AIR-COST': true,
      'GD-PAUSED': false,
      'GD-DRAFT': true,
    });
    // صفحة القسم (بحث بالتصنيف) والمنتج بمفرده
    const section = await products.findAllPublic({ page: 1, limit: 50, skip: 0, category: 'intl-airtime' } as any);
    expect(section.data.map((p: any) => p.sku).sort()).toEqual(['AIR-COST', 'AIR-LOW', 'AIR-OK']);
    expect((await products.findOnePublic('AIR-COST')).inStock).toBe(true);
    expect((await products.findOnePublic('GD-PAUSED')).inStock).toBe(false);
    // علامات البطاقات (SQL مباشر) تعرض علامة البطاقة النافدة أيضًا
    expect((await products.cardBrands({ page: 1, limit: 20, skip: 0 } as any)).data.map((b: any) => b.key)).toEqual(['steam']);
    expect((await products.brandAreas('steam')).areas.map((a) => a.code)).toEqual(['US']);

    // يُشترى بالطريق العادي
    const q = await quote('AIR-COST');
    expect(q.items.map((i: any) => i.productId)).toEqual([ids['AIR-COST']]);
    expect((await quote('AIR-LOW')).items[0].productId).toBe(ids['AIR-LOW']);
    // النافد لا يُباع
    await expect(quote('GD-PAUSED')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });

    // لا شيء تغيّر في المنتجات نفسها: الوضع قراءة فقط
    expect(await snapshot()).toEqual(before);

    const state = await trial.state();
    expect(state).toMatchObject({ enabled: true, opened: 4, unavailable: 1, ownerHidden: 2 });
    expect(state.byFlag).toMatchObject({ airtimeHeld: 2, keyPaused: 1, gamesdropDraft: 1 });
  });

  it('owner-hidden products stay hidden in trial mode, including one the owner hides during the trial', async () => {
    await trial.set(true, ownerId);
    const shown = await listed();
    expect(shown['OWNER-PLAIN']).toBeUndefined();
    expect(shown['OWNER-FLAGGED']).toBeUndefined();
    await expect(quote('OWNER-FLAGGED')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });

    // المالك يُظهر المسودة ثم يخفيها بيده: تبقى مخفية ولو بقيت عليها علامة المسودة
    await products.update(ids['GD-DRAFT'], { isActive: true } as any, ownerId);
    await products.update(ids['GD-DRAFT'], { isActive: false } as any, ownerId);
    const draft = await prisma.product.findUniqueOrThrow({ where: { id: ids['GD-DRAFT'] } });
    expect(draft.metadata).toMatchObject({ gamesdropDraft: { reviewRequired: true }, ownerHidden: true });
    expect((await listed())['GD-DRAFT']).toBeUndefined();
  });

  it('off again: everything returns to the previous behaviour', async () => {
    await trial.set(true, ownerId);
    expect(Object.keys(await listed())).toHaveLength(5);

    await trial.set(false, ownerId);
    expect(await listed()).toEqual({ 'AIR-OK': true });
    await expect(quote('AIR-COST')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });
    const audit = await prisma.auditLog.findMany({ where: { entityId: 'store.trial_show_all' }, orderBy: { createdAt: 'asc' } });
    expect(audit.map((a) => a.action)).toEqual(['store.trial_on', 'store.trial_off']);
  });

  it('on: the bulk sections add everything left in one run instead of the daily cap', async () => {
    const gd = await prisma.provider.findUniqueOrThrow({ where: { code: 'gamesdrop' } });
    const offer = (sku: string, offerName: string, patch: Partial<CensusOffer> = {}): CensusOffer => ({
      sku, productName: offerName, offerName, price: 10, currency: 'USD', inStock: true, needsPlayerId: false, needsServer: false,
      countryCompatibility: 'blocked', region: 'Global', platform: 'Steam', category: 'other', ...patch,
    });
    const rows = [
      offer('11', 'Elden Ring Steam CD Key'), offer('12', 'Portal 2 Steam CD Key', { price: 2 }), offer('13', 'Hades Steam CD Key', { price: 5 }),
      offer('21', 'Google Play USD 10 US', { productName: 'Google Play US', category: 'Gift Cards', platform: undefined, region: 'US' }),
      offer('22', 'Google Play USD 25 US', { productName: 'Google Play US', category: 'Gift Cards', platform: undefined, region: 'US', price: 25 }),
    ];
    const census = {
      readCatalog: jest.fn(() => Promise.resolve({ provider: { id: gd.id }, creds: {}, reported: {}, unique: rows })),
      brandChecks: jest.fn(() => Promise.resolve(null)), hasPendingChecks: jest.fn(() => Promise.resolve(false)),
    };
    const bulk = new BulkCatalogService(prisma as never, census as never, { notify: jest.fn() } as never, trial);
    await trial.set(true, ownerId);
    // سقف يومي 1 لكل قسم: الوضع يرفعه فيُضاف الكل
    expect(await bulk.run('boot', { keys: 1, intl: 1 })).toMatchObject({ keys: { created: 3, remaining: 0 }, intl: { created: 2, remaining: 0 } });
  });

  it('on: Reloadly gift cards are added hidden, manual delivery, visible and buyable only while trial mode is on', async () => {
    const reloadly = await prisma.provider.findUniqueOrThrow({ where: { code: 'reloadly' } });
    const adapter = Object.create(ReloadlyAdapter.prototype) as ReloadlyAdapter;
    const read = jest.fn().mockResolvedValue({
      totalPages: 1,
      content: [
        {
          productId: 120, productName: 'Amazon US', senderCurrencyCode: 'USD', recipientCurrencyCode: 'USD',
          fixedRecipientToSenderDenominationsMap: { '25': 25 }, discountPercentage: 0, senderFee: 0.5,
          brand: { brandName: 'Amazon' }, country: { isoName: 'US' },
        },
        { productId: 121, productName: 'Visa Prepaid Card', senderCurrencyCode: 'USD', fixedRecipientToSenderDenominationsMap: { '50': 50 }, brand: { brandName: 'Visa' } },
      ],
    });
    (adapter as any).read = read;
    (adapter as any).isSandbox = () => false;
    const registry = { credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {}, code: 'reloadly' }) };
    // GamesDrop: لا شيء ينتظر الاستيراد
    const census = { readCatalog: jest.fn().mockResolvedValue(null) };
    const svc = new TrialCatalogService(prisma, census as never, {} as never, registry as never, { notify: jest.fn() } as never, trial);

    expect(await svc.fill('test')).toEqual({ skipped: 'off' });
    expect(read).not.toHaveBeenCalled();

    await trial.set(true, ownerId);
    const res: any = await svc.fill('test');
    expect(res.reloadly).toMatchObject({ created: 1, skipped: { excluded: 1 } });
    const card = await prisma.product.findUniqueOrThrow({ where: { sku: 'RLG-120-25' }, include: { providers: true, category: true } });
    expect(card).toMatchObject({ isActive: false, delivery: 'MANUAL', category: { slug: 'intl-cards' } });
    expect(card.providers[0]).toMatchObject({ providerId: reloadly.id, providerSku: 'gift:120:25', isActive: false });
    expect(Number(card.sellPrice)).toBe(28.05); // (25 + 0.5) × 1.10
    ids['RLG-120-25'] = card.id;

    expect((await listed())['RLG-120-25']).toBe(true);
    const bought = (await quote('RLG-120-25')).items[0];
    expect(bought.productId).toBe(card.id);
    expect(Number(bought.unitPrice)).toBe(28.05);
    // مرة ثانية: لا يُكرَّر
    expect(((await svc.fill('again')) as any).reloadly).toMatchObject({ created: 0, skipped: { taken: 1 } });

    await trial.set(false, ownerId);
    expect((await listed())['RLG-120-25']).toBeUndefined();
    await expect(quote('RLG-120-25')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });
  });
});
