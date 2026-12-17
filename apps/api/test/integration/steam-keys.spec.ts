import { PrismaClient } from '@prisma/client';
import { SteamKeysService } from '../../src/modules/providers/steam-keys.service';
import type { CensusOffer } from '../../src/modules/providers/catalog-census';

/**
 * مفاتيح ستيم على Postgres حقيقي: دفعة تُكتب بالجملة مع ربطها بالمورّد، وفحص الأسعار يوقف ما غلا
 * أو نفد ويعيد ما أوقفه هو فقط، ولا يعمل مرتين في اليوم.
 */
describe('Steam keys (Postgres)', () => {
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
    rows = [key('11', 'Elden Ring Steam CD Key', { price: 40, region: 'EU' }), key('12', 'Portal 2 Steam CD Key', { price: 2 })];
  });

  const service = () => {
    const census = { readCatalog: jest.fn(() => Promise.resolve({ provider: { id: providerId }, creds: {}, reported: {}, unique: rows })) };
    const staff = { notify: jest.fn() };
    return { svc: new SteamKeysService(prisma as never, census as never, staff as never), staff };
  };

  it('adds a batch linked to the supplier, then pauses and brings back by the catalog price, once a day', async () => {
    const { svc, staff } = service();
    expect(await svc.run('boot')).toMatchObject({ created: 2, remaining: 0 });
    const elden = await prisma.product.findUniqueOrThrow({
      where: { sku: 'KEY-STEAM-11' }, include: { category: true, providers: true },
    });
    expect(elden).toMatchObject({ nameAr: 'مفتاح ستيم: Elden Ring (أوروبا)', isActive: true, delivery: 'AUTO_PROVIDER', type: 'LICENSE' });
    expect(elden.category.slug).toBe('pc-keys');
    expect(Number(elden.sellPrice)).toBe(44);
    expect(elden.providers[0]).toMatchObject({ providerId, providerSku: '11', isActive: true });
    expect(Number(elden.providers[0].providerCost)).toBe(41.2);
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.steam_keys' }));

    expect(await svc.run('schedule')).toEqual({ skipped: 'recent' });

    // اليوم التالي: Elden Ring غلا فوق أقصى تكلفة، والمالك أخفى Portal 2 بنفسه
    await prisma.systemSetting.update({ where: { key: 'supplier.steam_keys' }, data: { value: { at: '2026-01-01T00:00:00Z' } } });
    await prisma.product.update({ where: { sku: 'KEY-STEAM-12' }, data: { isActive: false } });
    rows = [key('11', 'Elden Ring Steam CD Key', { price: 50, region: 'EU' }), key('12', 'Portal 2 Steam CD Key', { price: 2 })];
    expect(await svc.run('schedule')).toMatchObject({ created: 0, paused: 1, resumed: 0 });
    expect(await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' } })).toMatchObject({ isActive: false, metadata: expect.objectContaining({ keyPaused: true }) });

    // رجع السعر: يعود ما أوقفه الفحص، وما أخفاه المالك يبقى مخفيًا
    await prisma.systemSetting.update({ where: { key: 'supplier.steam_keys' }, data: { value: { at: '2026-01-01T00:00:00Z' } } });
    rows = [key('11', 'Elden Ring Steam CD Key', { price: 39, region: 'EU' }), key('12', 'Portal 2 Steam CD Key', { price: 2 })];
    expect(await svc.run('schedule')).toMatchObject({ resumed: 1 });
    const back = await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-11' } });
    expect(back.isActive).toBe(true);
    expect(back.metadata).not.toHaveProperty('keyPaused');
    expect((await prisma.product.findUniqueOrThrow({ where: { sku: 'KEY-STEAM-12' } })).isActive).toBe(false);
  });
});
