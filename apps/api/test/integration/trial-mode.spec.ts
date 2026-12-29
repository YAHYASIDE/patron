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
import { SupplyFeasibilityService } from '../../src/modules/providers/supply-feasibility.service';
import { DEFERRED_KEY, resetDeferredGate } from '../../src/modules/catalog/deferred';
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
    // رصيد Reloadly مقروء ويكفي: هذه الاختبارات عن وضع التجربة، وشرط الرصيد (supplier-balance.ts) له اختباره أدناه
    const reloadly = await prisma.provider.create({
      data: { code: 'reloadly', name: 'Reloadly', baseUrl: 'https://r.test', apiKeyEnc: 'x', balance: 100, balanceCurrency: 'USD', balanceAt: new Date() },
    });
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
    expect(state).toMatchObject({ enabled: true, opened: 4, unavailable: 1, ownerHidden: 2, addedStays: 0 });
    expect(state.byFlag).toMatchObject({ airtimeHeld: 2, keyPaused: 1, gamesdropDraft: 1 });
  });

  it('on: a trial-opened product is not sold at a loss, without a known cost, or as an untested PIN', async () => {
    await trial.set(true, ownerId);
    // تكلفة تبلغ سعر البيع (بعد الخصم): يظهر غير متوفّر ولا يُباع
    await prisma.product.update({ where: { id: ids['AIR-LOW'] }, data: { costPrice: 5 } });
    await prisma.product.update({ where: { id: ids['AIR-COST'] }, data: { costPrice: 0 } });
    expect(await listed()).toMatchObject({ 'AIR-LOW': false, 'AIR-COST': false });
    await expect(quote('AIR-LOW')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });
    await expect(quote('AIR-COST')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });
    // خصم يجعل السعر 4 وتكلفته 4.5: لا يُباع
    await prisma.product.update({ where: { id: ids['AIR-LOW'] }, data: { costPrice: 4.5, discountPercent: 20 } });
    await expect(quote('AIR-LOW')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });
    // رمز PIN لم يُجرَّب: يظهر ولا يُشترى آليًا بمال حقيقي
    await prisma.product.update({ where: { id: ids['AIR-COST'] }, data: { costPrice: 4, metadata: { airtimeHeld: { reason: 'pin_unverified' } } } });
    expect((await listed())['AIR-COST']).toBe(false);
    await expect(quote('AIR-COST')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });
    // المنتج الظاهر العادي لا تمسّه هذه القاعدة
    expect((await quote('AIR-OK')).items[0].productId).toBe(ids['AIR-OK']);
  });

  it('the supplier balance rule applies always, trial mode included (owner, 19 Dec 2026)', async () => {
    const gd = await prisma.provider.findUniqueOrThrow({ where: { code: 'gamesdrop' } });
    // منتج GamesDrop عادي، ورصيد GamesDrop لم يُقرأ بعد: وضع التجربة لا يعد بالتسليم الفوري قبل التحقق.
    const gdOk = await prisma.product.create({
      data: { sku: 'GD-OK', type: 'GIFT_CARD', delivery: 'AUTO_PROVIDER', nameAr: 'GD-OK', nameEn: 'GD-OK', costPrice: 4, sellPrice: 5, currency: 'USD', categoryId: (await prisma.category.findUniqueOrThrow({ where: { slug: 'intl-cards' } })).id, isActive: true },
    });
    await prisma.productProvider.create({ data: { productId: gdOk.id, providerId: gd.id, providerSku: 's-GD-OK', providerCost: 4.1, isActive: true } });
    const registry = {
      candidatesFor: (productId: string) => prisma.productProvider.findMany({
        where: { productId, isActive: true, provider: { isActive: true, isHealthy: true } }, include: { provider: true },
      }),
    };
    const supply = new SupplyFeasibilityService(registry as never, { quoteMany: jest.fn().mockResolvedValue([]) } as never, { notify: jest.fn() } as never);
    const pricing = new PricingService(prisma, { get: () => undefined } as any);
    const crypto = new CryptoService({ getOrThrow: () => 'a'.repeat(64) } as any);
    const checked = new QuotesService(prisma, pricing, crypto, new ReferenceService(prisma), supply, trial);
    await trial.set(true, ownerId);
    // قاعدة الرصيد كما قبل التسليم المؤجَّل: يطفئه المالك (وتُفحص حالة التشغيل في آخر الاختبار)
    await prisma.systemSetting.create({ data: { key: DEFERRED_KEY, value: { enabled: false }, group: 'orders' } });
    resetDeferredGate();

    // رصيد Reloadly صفر: كل منتجاته «غير متوفّر» حتى في وضع التجربة، وعرض السعر يرفض قبل الدفع
    await prisma.provider.update({ where: { code: 'reloadly' }, data: { balance: 0 } });
    expect(await listed()).toMatchObject({ 'AIR-OK': false, 'AIR-LOW': false, 'AIR-COST': false, 'GD-OK': false, 'GD-DRAFT': true });
    const unknown = await checked.create(customerId, { currency: 'USD', items: [{ productId: gdOk.id, quantity: 1 }] } as any).catch(e => e);
    expect(unknown.getResponse()).toMatchObject({ error: 'PRODUCT_UNAVAILABLE', reason: 'supplier_balance', productId: gdOk.id });
    const refused = await checked.create(customerId, { currency: 'USD', items: [{ productId: ids['AIR-OK'], quantity: 1 }] } as any).catch((e) => e);
    expect(refused.getResponse()).toMatchObject({ error: 'PRODUCT_UNAVAILABLE', reason: 'supplier_balance', productId: ids['AIR-OK'] });

    // رصيد لم يُقرأ منذ أكثر من 30 دقيقة عند مورّد يعلن رصيده = مجهول = غير كافٍ
    await prisma.provider.update({ where: { code: 'reloadly' }, data: { balance: 100, balanceAt: new Date(Date.now() - 31 * 60_000) } });
    expect((await listed())['AIR-OK']).toBe(false);

    // يُقرأ ويكفي: يعود وحده
    await prisma.provider.update({ where: { code: 'reloadly' }, data: { balanceAt: new Date() } });
    expect(await listed()).toMatchObject({ 'AIR-OK': true, 'AIR-LOW': true, 'AIR-COST': true });

    // تكلفة 4.10 يغطيها 6 دولارات لكن حد نصف الرصيد لا يسمح بها؛ نصف 8.20 يكفي.
    await prisma.provider.update({ where: { code: 'gamesdrop' }, data: { balance: 6, balanceCurrency: 'USD', balanceAt: new Date() } });
    expect((await listed())['GD-OK']).toBe(false);
    const halfRefused = await checked.create(customerId, { currency: 'USD', items: [{ productId: gdOk.id, quantity: 1 }] } as any).catch(e => e);
    expect(halfRefused.getResponse()).toMatchObject({ error: 'PRODUCT_UNAVAILABLE', reason: 'supplier_balance', productId: gdOk.id });
    await prisma.provider.update({ where: { code: 'gamesdrop' }, data: { balance: 8.2 } });
    expect((await listed())['GD-OK']).toBe(true);
    await expect(checked.create(customerId, { currency: 'USD', items: [{ productId: gdOk.id, quantity: 1 }] } as any)).resolves.toMatchObject({ items: [expect.objectContaining({ productId: gdOk.id })] });

    // رصيد GamesDrop المعروف الذي لا يكفي يمنع أيضًا
    await prisma.provider.update({ where: { code: 'gamesdrop' }, data: { balance: 1, balanceCurrency: 'USD', balanceAt: new Date() } });
    expect((await listed())['GD-OK']).toBe(false);

    // التسليم المؤجَّل مفعّل (الافتراضي): ما حجبه الرصيد وحده يظهر «يُسلَّم خلال ساعة»
    await prisma.systemSetting.delete({ where: { key: DEFERRED_KEY } });
    resetDeferredGate();
    const page = await products.findAllPublic({ page: 1, limit: 50, skip: 0 } as any);
    const shown = page.data.find((p: any) => p.sku === 'GD-OK') as any;
    expect(shown).toMatchObject({ inStock: true, deferredDelivery: true });
  });

  it('owner-hidden products stay hidden in trial mode, including one the owner hides during the trial', async () => {
    await trial.set(true, ownerId);
    const shown = await listed();
    expect(shown['OWNER-PLAIN']).toBeUndefined();
    expect(shown['OWNER-FLAGGED']).toBeUndefined();
    await expect(quote('OWNER-FLAGGED')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });

    // المالك يُظهر المسودة ثم يخفيها بيده: تبقى مخفية (قراره يمحو علامة المسودة ويكتب ownerHidden)
    await products.update(ids['GD-DRAFT'], { isActive: true } as any, ownerId);
    await products.update(ids['GD-DRAFT'], { isActive: false } as any, ownerId);
    const draft = await prisma.product.findUniqueOrThrow({ where: { id: ids['GD-DRAFT'] } });
    expect(draft.metadata).toEqual({ ownerHidden: true });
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
    // تبقى بعد الإطفاء (منتجات عادية ظاهرة)، ولوحة الإدارة تعرض عددها
    expect((await trial.state()).addedStays).toBe(5);
    await trial.set(false, ownerId);
    expect(await prisma.product.count({ where: { isActive: true, OR: [{ sku: { startsWith: 'KEY-' } }, { sku: { startsWith: 'GD-' } }] } })).toBe(5);
  });

  it('on: Reloadly gift cards are added hidden, manual delivery, visible and buyable only while trial mode is on', async () => {
    const reloadly = await prisma.provider.findUniqueOrThrow({ where: { code: 'reloadly' } });
    const adapter = Object.create(ReloadlyAdapter.prototype) as ReloadlyAdapter;
    const amazon = (fee: number) => ({
      productId: 120, productName: 'Amazon US', senderCurrencyCode: 'USD', recipientCurrencyCode: 'USD',
      fixedRecipientToSenderDenominationsMap: { '25': 25, '50': 50 }, discountPercentage: 0, senderFee: fee,
      brand: { brandName: 'Amazon' }, country: { isoName: 'US' },
    });
    const visa = { productId: 121, productName: 'Visa Prepaid Card', senderCurrencyCode: 'USD', fixedRecipientToSenderDenominationsMap: { '50': 50 }, brand: { brandName: 'Visa' } };
    const read = jest.fn().mockResolvedValue({ totalPages: 1, content: [amazon(0.5), visa] });
    (adapter as any).read = read;
    (adapter as any).isSandbox = () => false;
    const registry = { credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {}, code: 'reloadly' }) };
    // GamesDrop: لا شيء ينتظر الاستيراد
    const census = { readCatalog: jest.fn().mockResolvedValue(null) };
    const svc = new TrialCatalogService(prisma, census as never, {} as never, registry as never, { notify: jest.fn() } as never, trial);

    expect(await svc.fill('test')).toEqual({ skipped: 'off' });
    expect(read).not.toHaveBeenCalled();

    await trial.set(true, ownerId);
    const res: any = await svc.fill('boot');
    expect(res.reloadly).toMatchObject({ created: 2, skipped: { excluded: 1 } });
    const card = await prisma.product.findUniqueOrThrow({ where: { sku: 'RLG-120-25' }, include: { providers: true, category: true } });
    expect(card).toMatchObject({ isActive: false, delivery: 'MANUAL', category: { slug: 'intl-cards' } });
    expect(card.providers[0]).toMatchObject({ providerId: reloadly.id, providerSku: 'gift:120:25', isActive: false });
    expect(Number(card.sellPrice)).toBe(28.05); // (25 + 0.5) × 1.10
    ids['RLG-120-25'] = card.id;

    expect((await listed())['RLG-120-25']).toBe(true);
    const bought = (await quote('RLG-120-25')).items[0];
    expect(bought.productId).toBe(card.id);
    expect(Number(bought.unitPrice)).toBe(28.05);
    // التشغيل التلقائي التالي خلال 20 ساعة لا يعمل (الخادم والعامل، أو الإقلاع والمؤقّت اليومي)
    expect(await svc.fill('daily')).toEqual({ skipped: 'recent' });

    // المالك غيّر سعر بطاقة الـ50 بيده: لا تلمسها إعادة التسعير ولا علامة «لم تعد تُعرض»
    const fifty = await prisma.product.findUniqueOrThrow({ where: { sku: 'RLG-120-50' } });
    await prisma.product.update({ where: { id: fifty.id }, data: { sellPrice: 99 } });

    // رسوم Reloadly ارتفعت: يُعاد تسعير ما أضافه الوضع (التكلفة + 10%)، ولا يُكرَّر
    read.mockResolvedValue({ totalPages: 1, content: [amazon(1.5), visa] });
    const again: any = await svc.fill('switch');
    expect(again.reloadly).toMatchObject({ created: 0, repriced: 1, gone: 0, skipped: { taken: 2 } });
    const repriced = await prisma.product.findUniqueOrThrow({ where: { id: card.id }, include: { providers: true } });
    expect(Number(repriced.sellPrice)).toBe(29.15); // (25 + 1.5) × 1.10
    expect(Number(repriced.costPrice)).toBe(26.5);
    expect(Number(repriced.providers[0].providerCost)).toBeLessThan(29.15);
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { id: fifty.id } })).sellPrice)).toBe(99);

    // البطاقة لم تعد تُعرض: «غير متوفّر حاليًا» (تظهر ولا تُباع)، وصف المالك لا يُمسّ
    read.mockResolvedValue({ totalPages: 1, content: [visa] });
    expect(((await svc.fill('switch')) as any).reloadly).toMatchObject({ gone: 1 });
    expect((await prisma.product.findUniqueOrThrow({ where: { id: card.id } })).metadata).toHaveProperty('giftGone');
    expect((await prisma.product.findUniqueOrThrow({ where: { id: fifty.id } })).metadata).not.toHaveProperty('giftGone');
    expect((await listed())['RLG-120-25']).toBe(false);
    await expect(quote('RLG-120-25')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });
    // عادت: تُباع من جديد
    read.mockResolvedValue({ totalPages: 1, content: [amazon(1.5)] });
    expect(((await svc.fill('switch')) as any).reloadly).toMatchObject({ repriced: 1 });
    expect((await listed())['RLG-120-25']).toBe(true);

    // كل تشغيل في سجل التدقيق بفاعل النظام
    const runs = await prisma.auditLog.findMany({ where: { action: 'store.trial_fill' } });
    expect(runs).toHaveLength(4);
    expect(runs.every((r) => r.userId === null)).toBe(true);

    await trial.set(false, ownerId);
    expect((await listed())['RLG-120-25']).toBeUndefined();
    await expect(quote('RLG-120-25')).rejects.toMatchObject({ response: expect.objectContaining({ error: 'PRODUCT_UNAVAILABLE' }) });
  });
});
