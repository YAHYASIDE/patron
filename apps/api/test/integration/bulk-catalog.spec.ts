import { PrismaClient } from '@prisma/client';
import { BulkCatalogService } from '../../src/modules/providers/bulk-catalog.service';
import { ProductsService } from '../../src/modules/catalog/products.service';
import { QueryCatalogDto } from '../../src/modules/catalog/dto/catalog.dto';
import type { CensusOffer } from '../../src/modules/providers/catalog-census';

/**
 * أقسام المورّد الكبيرة على Postgres حقيقي: مفاتيح الألعاب وبطاقات الدول الأخرى تُكتب بالجملة مع
 * ربطها بالمورّد، وفحص الأسعار يوقف ما نفد ويرفع سعر بيع ما غلا (إلا المجمّد: يتوقف عند بلوغ التكلفة سعرَ
 * البيع)، ويعيد ما أوقفه هو فقط، ولا يعمل مرتين في اليوم.
 */
describe('Bulk catalog: game keys and other-country cards (Postgres)', () => {
  const prisma = new PrismaClient();
  let providerId: string;
  let rows: CensusOffer[];

  beforeAll(() => prisma.$connect());
  afterAll(() => prisma.$disconnect());

  const key = (sku: string, offerName: string, patch: Partial<CensusOffer> = {}): CensusOffer => ({
    sku, productName: offerName, offerName, price: 10, currency: 'USD', inStock: true, needsPlayerId: false, needsServer: false,
    countryCompatibility: 'blocked', region: 'Global', platform: 'Steam', category: 'other', ...patch,
  });

  beforeEach(async () => {
    await prisma.currency.create({ data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    providerId = (await prisma.provider.create({ data: { code: 'gamesdrop', name: 'GamesDrop', baseUrl: 'https://x', apiKeyEnc: 'enc' } })).id;
    rows = [
      key('11', 'Elden Ring Steam CD Key', { price: 40, region: 'EU' }), key('12', 'Portal 2 Steam CD Key', { price: 2 }),
      key('13', 'Elden Ring XBOX One CD Key', { platform: 'Xbox', price: 45 }),
      key('21', 'Google Play USD 10 US', { productName: 'Google Play US', category: 'Gift Cards', platform: undefined, region: 'US' }),
    ];
  });

  const service = () => {
    const census = { readCatalog: jest.fn(() => Promise.resolve({ provider: { id: providerId }, creds: {}, reported: {}, unique: rows })), brandChecks: jest.fn(() => Promise.resolve(null)), hasPendingChecks: jest.fn((): Promise<boolean> => Promise.resolve(false)) };
    const staff = { notify: jest.fn() };
    return { svc: new BulkCatalogService(prisma as never, census as never, staff as never), staff, census };
  };

  it('adds a batch linked to the supplier, then pauses and brings back by the catalog price, once a day', async () => {
    const { svc, staff, census } = service();
    expect(await svc.run('boot')).toMatchObject({ keys: { created: 3, remaining: 0 }, intl: { created: 1, remaining: 0 } });
    const gp = await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-21' }, include: { category: true, providers: true } });
    expect(gp).toMatchObject({ nameAr: 'بطاقة جوجل بلاي 10$ (الولايات المتحدة)', type: 'GIFT_CARD', isActive: true });
    expect(gp.category.slug).toBe('intl-cards');
    expect(gp.imageUrl).toMatch(/\/art\/sup-google-play\.svg$/);
    expect(gp.providers[0]).toMatchObject({ providerSku: '21' });
    expect(gp.metadata).toMatchObject({ cardBrand: { key: 'google-play', ar: 'بطاقة جوجل بلاي' } });
    const elden = await prisma.product.findUniqueOrThrow({
      where: { sku: 'KEY-STEAM-11' }, include: { category: true, providers: true },
    });
    expect(elden).toMatchObject({ nameAr: 'مفتاح ستيم: Elden Ring (أوروبا)', isActive: true, delivery: 'AUTO_PROVIDER', type: 'LICENSE' });
    expect(elden.category.slug).toBe('pc-keys');
    expect(Number(elden.sellPrice)).toBe(44);
    expect(elden.providers[0]).toMatchObject({ providerId, providerSku: '11', isActive: true });
    expect(Number(elden.providers[0].providerCost)).toBe(41.2);
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.bulk_catalog' }));
    // مفاتيح اللعبة الواحدة على كل المنصات تحت اسمها
    expect(elden.metadata).toMatchObject({ cardBrand: { key: 'elden-ring', ar: 'Elden Ring' } });
    const keyGames = await new ProductsService(prisma as never, {} as never).cardBrands(Object.assign(new QueryCatalogDto(), { category: 'pc-keys' }));
    expect(keyGames.data.map((g) => [g.key, g.count])).toEqual([['elden-ring', 2], ['portal-2', 1]]);
    // مناطق Elden Ring: العالمي (Xbox) أولًا ثم أوروبا (Steam)
    const products = new ProductsService(prisma as never, {} as never);
    expect(await products.brandAreas('elden-ring', 'pc-keys')).toEqual({
      key: 'elden-ring', nameAr: 'Elden Ring', nameEn: 'Elden Ring',
      areas: [{ code: 'GLOBAL', nameAr: 'عالمي', nameEn: 'Global', count: 1 }, { code: 'EU', nameAr: 'أوروبا', nameEn: 'Europe', count: 1 }],
    });

    expect(await svc.run('schedule')).toEqual({ skipped: 'recent' });
    expect(census.brandChecks).toHaveBeenCalledTimes(1);
    expect(census.readCatalog).toHaveBeenCalledTimes(1);
    expect(await prisma.systemSetting.findUnique({ where: { key: 'supplier.keys_quality.v1' } })).not.toBeNull();

    // فحص علامات جديد لم يُجرَ بعد: يُقرأ الكتالوج للفحص وحده حتى في فترة الانتظار
    census.hasPendingChecks.mockResolvedValueOnce(true);
    expect(await svc.run('schedule')).toEqual({ skipped: 'recent' });
    expect(census.brandChecks).toHaveBeenCalledTimes(2);

    // سعر ثابت بالأوقية لـ Elden Ring (المالك يعدّل بالأوقية)، والمالك جمّد سعر بيع مفتاح Xbox
    await prisma.currency.create({ data: { code: 'MRU', nameAr: 'أوقية', nameEn: 'Ouguiya', symbol: 'UM', roundingStep: 1 } });
    await prisma.fxRate.create({ data: { baseCurrency: 'USD', quoteCurrency: 'MRU', rate: 40 } });
    await prisma.productPrice.create({ data: { productId: elden.id, currencyCode: 'MRU', sellPrice: 1777 } });
    const xboxKey = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-XBOX-13' } });
    await prisma.product.update({
      where: { id: xboxKey.id }, data: { metadata: { ...(xboxKey.metadata as object), priceLocked: { at: '2026-12-18T00:00:00Z', by: null } } },
    });
    expect(Number(xboxKey.sellPrice)).toBe(49.5);
    // منتج أوقفته القاعدة القديمة لأن سعره تجاوز أقصى تكلفة (keyPaused)، وما زال متوفرًا عند المورّد
    await prisma.product.update({ where: { sku: 'GD-21' }, data: { isActive: false, metadata: { ...(gp.metadata as object), keyPaused: true } } });

    // اليوم التالي: Elden Ring غلا من 40 إلى 50، ومفتاح Xbox المجمّد بلغ سعر بيعه، والمالك أخفى Portal 2 بنفسه
    await prisma.systemSetting.update({ where: { key: 'supplier.bulk_catalog' }, data: { value: { at: '2026-01-01T00:00:00Z' } } });
    await prisma.product.update({ where: { sku: 'KEY-STEAM-12' }, data: { isActive: false } });
    const xboxRow = rows[2];
    rows = [
      key('11', 'Elden Ring Steam CD Key', { price: 50, region: 'EU' }), key('12', 'Portal 2 Steam CD Key', { price: 2 }),
      { ...xboxRow, price: 50 }, rows[3],
    ];
    staff.notify.mockClear();
    expect(await svc.run('schedule')).toMatchObject({ keys: { created: 0 }, paused: 0, raised: 1, stopped: 1, resumed: 1 });
    // ارتفع: سعر البيع يُرفع بالنسبة نفسها (× 1.25) بالدولار وبالأوقية، ويبقى ظاهرًا، ويُرفع حدّ الشراء
    const raised = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' }, include: { prices: true, providers: true } });
    expect(raised.isActive).toBe(true);
    expect(Number(raised.sellPrice)).toBe(55);
    expect(Number(raised.costPrice)).toBe(50);
    expect(Number(raised.prices[0].sellPrice)).toBe(2222); // 1777 × 1.25 = 2221.25 ← لأعلى
    expect(Number(raised.providers[0].providerCost)).toBe(51.5);
    // المجمّد: سعره لم يتغيّر، وتوقف بيعه بعلامة lockedStop
    const stopped = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-XBOX-13' } });
    expect(stopped).toMatchObject({ isActive: false, metadata: expect.objectContaining({ lockedStop: expect.objectContaining({ cost: 50, sellUsd: 49.5 }) }) });
    expect(Number(stopped.sellPrice)).toBe(49.5);
    // ما أوقفته القاعدة القديمة يعود
    expect(await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-21' } })).toMatchObject({ isActive: true });
    // رسالة واحدة للتشغيل كله، عاجلة لأن منتجًا مجمّدًا توقف
    expect(staff.notify).toHaveBeenCalledTimes(1);
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.bulk_catalog', priority: 'URGENT' }));

    // نفدت بطاقة جوجل بلاي: تتوقف (لا يُباع ما ليس عند المورّد)؛ ونزل سعر Xbox تحت سعره المجمّد فيعود
    await prisma.systemSetting.update({ where: { key: 'supplier.bulk_catalog' }, data: { value: { at: '2026-01-01T00:00:00Z' } } });
    const card = rows[3];
    rows = [rows[0], rows[1], { ...xboxRow, price: 45 }, { ...card, inStock: false }];
    expect(await svc.run('schedule')).toMatchObject({ paused: 1, resumed: 1, raised: 0 });
    expect(await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-21' } })).toMatchObject({ isActive: false, metadata: expect.objectContaining({ keyPaused: true }) });
    const resumed = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-XBOX-13' } });
    expect(resumed.isActive).toBe(true);
    expect(resumed.metadata).not.toHaveProperty('lockedStop');
    expect(resumed.metadata).toHaveProperty('priceLocked');

    // رجعت البطاقة: يعود ما أوقفه الفحص، وما أخفاه المالك يبقى مخفيًا؛ ونزل سعر Elden Ring
    await prisma.systemSetting.update({ where: { key: 'supplier.bulk_catalog' }, data: { value: { at: '2026-01-01T00:00:00Z' } } });
    rows = [key('11', 'Elden Ring Steam CD Key', { price: 49, region: 'EU' }), rows[1], rows[2], card];
    expect(await svc.run('schedule')).toMatchObject({ resumed: 1, raised: 0, dropped: 1 });
    const back = await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-21' } });
    expect(back.isActive).toBe(true);
    expect(back.metadata).not.toHaveProperty('keyPaused');
    // الانخفاض لا يخفض سعر البيع
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' } })).sellPrice)).toBe(55);
    expect((await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-12' } })).isActive).toBe(false);
  });

  it('a rise is applied once (price and cost written together), fixed USD prices follow, deleted products are untouched, a 4× jump stops', async () => {
    const { svc } = service();
    await svc.run('boot');
    const again = async () => {
      await prisma.systemSetting.update({ where: { key: 'supplier.bulk_catalog' }, data: { value: { at: '2026-01-01T00:00:00Z' } } });
      return svc.run('schedule');
    };
    const elden = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' } });
    // سعر ثابت بالدولار أقل من الأساسي: المتجر يفضّله عند البيع
    await prisma.productPrice.create({ data: { productId: elden.id, currencyCode: 'USD', sellPrice: 42 } });
    // المالك حذف مفتاح Portal 2
    await prisma.product.update({ where: { sku: 'KEY-STEAM-12' }, data: { deletedAt: new Date(), isActive: false } });

    rows = [key('11', 'Elden Ring Steam CD Key', { price: 50, region: 'EU' }), key('12', 'Portal 2 Steam CD Key', { price: 3 }), rows[2], rows[3]];
    expect(await again()).toMatchObject({ raised: 1 });
    const once = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' }, include: { prices: true } });
    expect(Number(once.sellPrice)).toBe(55);
    expect(Number(once.costPrice)).toBe(50);
    expect(Number(once.prices[0].sellPrice)).toBe(52.5); // 42 × 1.25
    // التشغيل التالي بالسعر نفسه لا يرفع مرة ثانية
    expect(await again()).toMatchObject({ raised: 0 });
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' } })).sellPrice)).toBe(55);
    // المحذوف لم يُلمس
    const portal = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-12' } });
    expect(Number(portal.costPrice)).toBe(2);

    // قفزة أكثر من 3 أضعاف (50 ← 170): لا رفع، يتوقف وينتظر المالك، ولا يعود وحده
    // (سعر Xbox يرتفع معه حتى لا يراه فحص الجودة سعرًا شاذًا فيخفيه)
    rows = [key('11', 'Elden Ring Steam CD Key', { price: 170, region: 'EU' }), rows[1], { ...rows[2], price: 60 }, rows[3]];
    expect(await again()).toMatchObject({ raised: 1, jumped: 1 }); // رُفع Xbox وحده
    const jumped = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' } });
    expect(jumped).toMatchObject({ isActive: false, metadata: expect.objectContaining({ priceJumpStop: expect.objectContaining({ cost: 170, lastCost: 50 }) }) });
    expect(Number(jumped.sellPrice)).toBe(55);
    expect(await again()).toMatchObject({ resumed: 0 });
    expect((await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' } })).isActive).toBe(false);

    // قرار رفع قُرئ قبل أن يجمّد المالك السعر أو يعدّله: الكتابة تتخطّاه، ولا تُكتب التكلفة وحدها
    const xbox = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-XBOX-13' } });
    const raiseOf = (from: number) => ({
      pause: [], stop: [], resume: [], costs: [], limits: [], dropped: 0, thin: 0,
      raise: [{ productId: xbox.id, sellPrice: 99, fixed: [], from, cost: 90, lastCost: 60 }],
    });
    const apply = (c: unknown) => (svc as unknown as { applyPriceCheck: (p: string, c: unknown) => Promise<number> }).applyPriceCheck(providerId, c);
    expect(await apply(raiseOf(Number(xbox.sellPrice) - 1))).toBe(0); // السعر تغيّر بعد القراءة
    await prisma.product.update({ where: { id: xbox.id }, data: { metadata: { ...(xbox.metadata as object), priceLocked: { at: 'now', by: null } } } });
    expect(await apply(raiseOf(Number(xbox.sellPrice)))).toBe(0); // جُمِّد بعد القراءة
    const after = await prisma.product.findUniqueOrThrow({ where: { id: xbox.id } });
    expect(Number(after.sellPrice)).toBe(Number(xbox.sellPrice));
    expect(Number(after.costPrice)).toBe(Number(xbox.costPrice));
  });

  it('an attempt that never finished (the process died, e.g. out of memory) is not retried for 6 hours: no crash loop', async () => {
    const { svc, census } = service();
    // محاولة بدأت قبل ساعة ولم تُحذف علامتها: العملية ماتت في الوسط
    await prisma.systemSetting.create({
      data: { key: 'supplier.bulk_catalog.attempt', group: 'providers', value: { at: new Date(Date.now() - 3600_000).toISOString(), source: 'boot' } },
    });
    expect(await svc.run('schedule')).toEqual({ skipped: 'recent_attempt' });
    expect(census.readCatalog).not.toHaveBeenCalled();

    // بعد ست ساعات يُحاوَل من جديد، وتُحذف العلامة عند الانتهاء
    await prisma.systemSetting.update({
      where: { key: 'supplier.bulk_catalog.attempt' }, data: { value: { at: new Date(Date.now() - 7 * 3600_000).toISOString() } },
    });
    expect(await svc.run('schedule')).toMatchObject({ keys: { created: 3 } });
    expect(census.readCatalog).toHaveBeenCalledTimes(1);
    expect(await prisma.systemSetting.findUnique({ where: { key: 'supplier.bulk_catalog.attempt' } })).toBeNull();
  });

  it('writes the attempt marker before reading the catalog, and clears it even when the run fails', async () => {
    const { svc, census } = service();
    let markedDuringRead: unknown = null;
    census.readCatalog.mockImplementationOnce(async () => {
      markedDuringRead = await prisma.systemSetting.findUnique({ where: { key: 'supplier.bulk_catalog.attempt' } });
      throw new Error('supplier down');
    });
    await expect(svc.run('boot')).rejects.toThrow('supplier down');
    expect(markedDuringRead).toMatchObject({ value: expect.objectContaining({ source: 'boot' }) });
    expect(await prisma.systemSetting.findUnique({ where: { key: 'supplier.bulk_catalog.attempt' } })).toBeNull();
  });

  it('a graceful shutdown mid-run (a new deploy) clears the marker, so the next boot does not wait 6 hours', async () => {
    const { svc, census } = service();
    let markedBefore: unknown = null;
    census.readCatalog.mockImplementationOnce(async () => {
      markedBefore = await prisma.systemSetting.findUnique({ where: { key: 'supplier.bulk_catalog.attempt' } });
      // النشر الجديد يوقف العملية بانتظام أثناء القراءة
      await svc.onModuleDestroy();
      throw new Error('shutting down');
    });
    await expect(svc.run('boot')).rejects.toThrow('shutting down');
    expect(markedBefore).not.toBeNull();
    expect(await prisma.systemSetting.findUnique({ where: { key: 'supplier.bulk_catalog.attempt' } })).toBeNull();
    // لا محاولة جارية: الإيقاف لا يلمس علامة كتبتها عملية أخرى
    await prisma.systemSetting.create({
      data: { key: 'supplier.bulk_catalog.attempt', group: 'providers', value: { at: new Date().toISOString(), source: 'boot' } },
    });
    await svc.onModuleDestroy();
    expect(await prisma.systemSetting.findUnique({ where: { key: 'supplier.bulk_catalog.attempt' } })).not.toBeNull();
  });

  it('a catalogue larger than the Postgres bind limit (32767) is read in pages, not one huge IN list', async () => {
    const { svc } = service();
    await svc.run('boot');
    // مثل الإنتاج: عشرات الآلاف من روابط المورّد في الأقسام الكبيرة (أكثر من حدّ متغيّرات الاستعلام الواحد)
    const N = 33_000;
    const cat = await prisma.category.findUniqueOrThrow({ where: { slug: 'pc-keys' } });
    await prisma.$executeRaw`
      INSERT INTO products (id, sku, "nameAr", "nameEn", type, delivery, "costPrice", "sellPrice", currency, "categoryId", "updatedAt")
      SELECT gen_random_uuid(), 'KEY-STEAM-B' || n, 'مفتاح ' || n, 'Key ' || n, 'LICENSE', 'AUTO_PROVIDER', 10, 11, 'USD', ${cat.id}::uuid, now()
      FROM generate_series(1, ${N}::int) n`;
    await prisma.$executeRaw`
      INSERT INTO product_providers (id, "productId", "providerId", "providerSku", "providerCost", "updatedAt")
      SELECT gen_random_uuid(), p.id, ${providerId}::uuid, 'B' || substr(p.sku, 12), 11, now() FROM products p WHERE p.sku LIKE 'KEY-STEAM-B%'`;
    const priced = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-B1' } });
    await prisma.productPrice.create({ data: { productId: priced.id, currencyCode: 'USD', sellPrice: 11 } });
    await prisma.systemSetting.delete({ where: { key: 'supplier.bulk_catalog' } });
    // البطاقات بلا علامة والدول لم تُصحَّح بعد: الفحوص الثلاثة تقرأ كل الروابط
    await prisma.systemSetting.deleteMany({ where: { key: { in: ['supplier.card_brands.v3', 'supplier.name_countries.v1', 'supplier.keys_quality.v1'] } } });

    // اختفت كلها من كتالوج المورّد: تتوقف كلها، والموجود في الكتالوج يبقى
    expect(await svc.run('boot')).toMatchObject({ checked: N + 4, paused: N });
    expect(await prisma.product.count({ where: { sku: { startsWith: 'KEY-STEAM-B' }, isActive: false } })).toBe(N);
    expect((await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' } })).isActive).toBe(true);
  }, 300_000);

  it('groups other-country cards under their brand, also for cards added before grouping', async () => {
    rows = [
      key('21', 'Google Play USD 10 US', { productName: 'Google Play US', category: 'Gift Cards', platform: undefined, region: 'US' }),
      key('22', 'Google Play EUR 15 DE', { productName: 'Google Play DE', category: 'Gift Cards', platform: undefined, region: 'Germany' }),
      key('23', 'Zalando EUR 20', { productName: 'Zalando Gift Card Germany', category: 'Gift Cards', platform: undefined, region: 'Germany' }),
    ];
    const { svc, census } = service();
    await svc.run('boot');
    // بطاقة أُضيفت قبل التجميع: بلا علامة، والتجميع لم يجرِ بعد
    await prisma.$executeRaw`UPDATE products SET metadata = metadata - 'cardBrand' - 'area' WHERE sku = 'GD-23'`;
    await prisma.systemSetting.delete({ where: { key: 'supplier.card_brands.v3' } });
    expect(await svc.run('schedule')).toEqual({ skipped: 'recent' });
    expect(census.readCatalog).toHaveBeenCalledTimes(2);
    expect((await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-23' } })).metadata).toMatchObject({ cardBrand: { key: 'zalando' } });

    const products = new ProductsService(prisma as never, {} as never);
    const q = (o: Partial<QueryCatalogDto>) => Object.assign(new QueryCatalogDto(), { category: 'intl-cards' }, o);
    const all = await products.cardBrands(q({}));
    expect(all.data.map((b) => [b.key, b.count])).toEqual([['google-play', 2], ['zalando', 1]]);
    expect(all.meta).toMatchObject({ total: 2, pages: 1 });
    expect((await products.cardBrands(q({ search: 'zal' }))).data.map((b) => b.key)).toEqual(['zalando']);
    // البحث في أسماء البطاقات أيضًا: «ألمانيا» تجد العلامتين
    expect((await products.cardBrands(q({ search: 'ألمانيا' }))).data.map((b) => b.key).sort()).toEqual(['google-play', 'zalando']);
    // دول جوجل بلاي بأعلامها، والبطاقات في دولة واحدة
    expect((await products.brandAreas('google-play')).areas.map((a) => [a.code, a.nameAr])).toEqual([['DE', 'ألمانيا'], ['US', 'الولايات المتحدة']]);
    expect((await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-23' } })).metadata).toMatchObject({ area: { code: 'DE', ar: 'ألمانيا', rank: 5 } });
  });

  it('cards and keys whose country is only in the offer name: named and grouped by that country, also those added before', async () => {
    const card = (sku: string, offerName: string, region: string) =>
      key(sku, offerName, { productName: 'Steam Wallet', category: 'Gift Cards', platform: undefined, region });
    rows = [
      card('31', 'Steam Wallet USD 10 Gift Card MA - Steam - Africa', 'AF'),
      card('32', 'Steam Wallet USD 10 Gift Card DZ - Steam - Africa', 'AF'),
      card('33', 'Steam Wallet USD 2 Gift Card HN - Steam - Other', 'Other / custom restrictions'),
      card('34', 'Steam Wallet EUR 10 Gift Card EU - Steam - Europe', 'Europe'),
      key('35', 'Mafia: The Omertà Collection CA XBOX One / Xbox Series X|S CD Key', { platform: 'Xbox', region: 'Other / custom restrictions' }),
    ];
    const { svc, census } = service();
    await svc.run('boot');
    // الإضافة الجديدة بالدولة مباشرة
    expect(await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-31' } })).toMatchObject({
      nameAr: 'رصيد ستيم بعملات دولية 10$ (المغرب)', metadata: expect.objectContaining({ area: { code: 'MA', ar: 'المغرب', en: 'Morocco', rank: 5 } }),
    });
    expect((await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-34' } })).metadata).toMatchObject({ area: { code: 'EU' } });

    // ما أُضيف قبل التصحيح: الاسم بالمنطقة الواسعة وmetadata.area واسعة، والتصحيح لم يجرِ بعد
    const old = (sku: string, nameAr: string, area: object) =>
      prisma.$executeRaw`UPDATE products SET "nameAr" = ${nameAr}, "nameEn" = 'old', metadata = metadata || jsonb_build_object('area', ${JSON.stringify(area)}::jsonb) WHERE sku = ${sku}`;
    const africa = { code: 'AFRICA', ar: 'أفريقيا', en: 'Africa', rank: 3 };
    await old('GD-31', 'رصيد ستيم بعملات دولية 10$ (أفريقيا)', africa);
    // المالك أعاد تسمية بطاقة الجزائر بنفسه: الاسم يبقى، والمنطقة تُصحَّح
    await old('GD-32', 'ستيم الجزائر 10 دولار', africa);
    await old('GD-33', 'رصيد ستيم بعملات دولية 2$ (دول محددة)', { code: 'OTHER', ar: 'دول محددة', en: 'Specific countries', rank: 9 });
    await old('KEY-XBOX-35', 'مفتاح إكس بوكس: Mafia: The Omertà Collection (دول محددة)', { code: 'OTHER', ar: 'دول محددة', en: 'Specific countries', rank: 9 });
    // المالك أخفى بطاقة المغرب وغيّر سعرها: التصحيح لا يمسّهما
    await prisma.product.update({ where: { sku: 'GD-31' }, data: { isActive: false, sellPrice: 13.5 } });
    await prisma.systemSetting.delete({ where: { key: 'supplier.name_countries.v1' } });

    expect(await svc.run('schedule')).toEqual({ skipped: 'recent' });
    expect(census.readCatalog).toHaveBeenCalledTimes(2);
    const ma = await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-31' } });
    expect(ma).toMatchObject({ nameAr: 'رصيد ستيم بعملات دولية 10$ (المغرب)', nameEn: expect.stringMatching(/\(Morocco\)$/), isActive: false });
    expect(Number(ma.sellPrice)).toBe(13.5);
    expect(ma.description).toContain('بطاقة من المغرب');
    expect(ma.metadata).toMatchObject({ area: { code: 'MA', rank: 5 }, cardBrand: { key: 'steam-wallet' } });
    expect(await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-32' } })).toMatchObject({
      nameAr: 'ستيم الجزائر 10 دولار', nameEn: 'old', metadata: expect.objectContaining({ area: expect.objectContaining({ code: 'DZ', ar: 'الجزائر' }) }),
    });
    expect(await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-33' } })).toMatchObject({
      nameAr: 'رصيد ستيم بعملات دولية 2$ (هندوراس)', metadata: expect.objectContaining({ area: expect.objectContaining({ code: 'HN' }) }),
    });
    expect(await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-XBOX-35' } })).toMatchObject({
      nameAr: 'مفتاح إكس بوكس: Mafia: The Omertà Collection (كندا)', metadata: expect.objectContaining({ area: expect.objectContaining({ code: 'CA' }) }),
    });
    expect((await prisma.product.findUniqueOrThrow({ where: { sku: 'GD-34' } })).metadata).toMatchObject({ area: { code: 'EU' } });
    expect(await prisma.systemSetting.findUnique({ where: { key: 'supplier.name_countries.v1' } })).toMatchObject({ value: expect.objectContaining({ fixed: 4 }) });

    // دول ستيم بأعلامها بدل «أفريقيا» و«دول محددة» (المغرب مخفية فلا تظهر)
    const areas = await new ProductsService(prisma as never, {} as never).brandAreas('steam-wallet');
    expect(areas.areas.map((a) => a.code).sort()).toEqual(['DZ', 'EU', 'HN']);

    // مرة ثانية: لا شيء يتغيّر
    await prisma.systemSetting.delete({ where: { key: 'supplier.name_countries.v1' } });
    await svc.run('schedule');
    expect(await prisma.systemSetting.findUnique({ where: { key: 'supplier.name_countries.v1' } })).toMatchObject({ value: expect.objectContaining({ fixed: 0 }) });
  });
});
