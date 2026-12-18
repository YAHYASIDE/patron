import { PrismaClient } from '@prisma/client';
import { BulkCatalogService } from '../../src/modules/providers/bulk-catalog.service';
import { ProductsService } from '../../src/modules/catalog/products.service';
import { QueryCatalogDto } from '../../src/modules/catalog/dto/catalog.dto';
import type { CensusOffer } from '../../src/modules/providers/catalog-census';

/**
 * أقسام المورّد الكبيرة على Postgres حقيقي: مفاتيح الألعاب وبطاقات الدول الأخرى تُكتب بالجملة مع
 * ربطها بالمورّد، وفحص الأسعار يوقف ما غلا أو نفد ويعيد ما أوقفه هو فقط، ولا يعمل مرتين في اليوم.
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

    // اليوم التالي: Elden Ring غلا فوق أقصى تكلفة، والمالك أخفى Portal 2 بنفسه
    await prisma.systemSetting.update({ where: { key: 'supplier.bulk_catalog' }, data: { value: { at: '2026-01-01T00:00:00Z' } } });
    await prisma.product.update({ where: { sku: 'KEY-STEAM-12' }, data: { isActive: false } });
    rows = [key('11', 'Elden Ring Steam CD Key', { price: 50, region: 'EU' }), key('12', 'Portal 2 Steam CD Key', { price: 2 }), rows[2], rows[3]];
    expect(await svc.run('schedule')).toMatchObject({ keys: { created: 0 }, paused: 1, resumed: 0 });
    expect(await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' } })).toMatchObject({ isActive: false, metadata: expect.objectContaining({ keyPaused: true }) });

    // رجع السعر: يعود ما أوقفه الفحص، وما أخفاه المالك يبقى مخفيًا
    await prisma.systemSetting.update({ where: { key: 'supplier.bulk_catalog' }, data: { value: { at: '2026-01-01T00:00:00Z' } } });
    rows = [key('11', 'Elden Ring Steam CD Key', { price: 39, region: 'EU' }), key('12', 'Portal 2 Steam CD Key', { price: 2 }), rows[2], rows[3]];
    expect(await svc.run('schedule')).toMatchObject({ resumed: 1 });
    const back = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' } });
    expect(back.isActive).toBe(true);
    expect(back.metadata).not.toHaveProperty('keyPaused');
    expect((await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-12' } })).isActive).toBe(false);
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
});
