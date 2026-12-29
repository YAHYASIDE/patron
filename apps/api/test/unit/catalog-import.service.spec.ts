import { CatalogImportService } from '../../src/modules/providers/catalog-import.service';
import type { CensusOffer } from '../../src/modules/providers/catalog-census';

describe('CatalogImportService', () => {
  const offer = (sku: string, patch: Partial<CensusOffer> = {}): CensusOffer => ({
    sku, productId: '10', productName: 'PUBG Mobile', offerName: `${sku} UC`, price: 1, currency: 'USD', inStock: true,
    needsPlayerId: true, needsServer: false, countryCompatibility: 'allowed', region: 'Global', category: 'Top Up', ...patch,
  });
  let prisma: any;
  let census: any;
  let staff: any;
  let service: CatalogImportService;

  beforeEach(() => {
    prisma = {
      productProvider: { findMany: jest.fn().mockResolvedValue([{ providerSku: '1', productId: 'our-pubg' }]) },
      product: {
        findMany: jest.fn().mockResolvedValue([{ sku: 'GD-2' }]),
        findUnique: jest.fn().mockResolvedValue({
          type: 'GAME_TOPUP', categoryId: 'cat-games', gameId: 'game-pubg', imageUrl: 'https://x/pubg.svg', maxPerOrder: 10, etaMinutes: 5,
          nameAr: 'ببجي 60', game: { nameAr: 'ببجي موبايل' },
        }),
        create: jest.fn(),
      },
      category: { findMany: jest.fn().mockResolvedValue([{ id: 'cat-games', slug: 'games' }, { id: 'cat-gift', slug: 'gift-cards' }]) },
      game: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 'game-new' }) },
      systemSetting: { upsert: jest.fn(), findUnique: jest.fn() },
      auditLog: { create: jest.fn() },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    census = {
      readCatalog: jest.fn().mockResolvedValue({
        provider: { id: 'prov-1' }, creds: {}, reported: {},
        unique: [
          offer('1'), offer('2'), offer('3', { price: 10 }),
          offer('7', { productId: '20', productName: 'Steam', category: 'Gift Cards', needsPlayerId: false, region: 'US', offerName: '$20' }),
        ],
      }),
    };
    staff = { notify: jest.fn() };
    service = new CatalogImportService(prisma, census, staff);
  });

  it('adds each missing offer visible, bought automatically, at cost + 10%, linked at cost + 3%', async () => {
    const res = await service.run('owner');
    expect(res).toMatchObject({ created: 2, newGames: 1, remaining: 0 });
    expect(prisma.product.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sku: 'GD-3', nameAr: 'ببجي موبايل 3 شدة', nameEn: 'PUBG Mobile 3 UC', gameId: 'game-pubg', categoryId: 'cat-games', imageUrl: 'https://x/pubg.svg',
        delivery: 'AUTO_PROVIDER', isActive: true, costPrice: 10, sellPrice: 11,
        providers: { create: { providerId: 'prov-1', providerSku: '3', providerCost: 10.3, isActive: true } },
      }),
    });
  });

  it('a supplier product we do not sell gets its own game, in gift cards, without a player id field', async () => {
    await service.run('owner');
    expect(prisma.game.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ slug: 'gd-20', nameEn: 'Steam', categoryId: 'cat-gift', inputSchema: [] }),
    }));
    expect(prisma.product.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ sku: 'GD-7', nameAr: 'Steam 20$', type: 'GIFT_CARD', gameId: 'game-new', imageUrl: null }),
    });
  });

  it('a brand we know: its Arabic name, one game per brand (sup-<slug>) with the brand art', async () => {
    census.readCatalog.mockResolvedValue({
      provider: { id: 'prov-1' }, creds: {}, reported: {},
      unique: [offer('8', { productId: '30', productName: 'Steam Wallet - AED', category: 'Gift Cards', needsPlayerId: false, offerName: 'Steam Wallet AED 100 Gift Card - Steam - Global' })],
    });
    await service.run('owner');
    expect(prisma.game.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ slug: 'sup-steam-wallet', nameAr: 'رصيد ستيم بعملات دولية' }),
    }));
    expect(prisma.product.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sku: 'GD-8', nameAr: 'رصيد ستيم بعملات دولية 100 درهم إماراتي', imageUrl: expect.stringMatching(/\/art\/sup-steam-wallet\.svg$/),
      }),
    });
  });

  it('like a card we sell without a game (Roblox): joins its brand page through the SKU', async () => {
    prisma.product.findUnique.mockResolvedValue({
      sku: 'GC-ROBLOX-10', type: 'GIFT_CARD', categoryId: 'cat-gift', gameId: null, imageUrl: 'https://x/art/gc-roblox-10.svg', maxPerOrder: 5, etaMinutes: 5, game: null,
    });
    await service.run('owner');
    expect(prisma.product.create).toHaveBeenCalledWith({ data: expect.objectContaining({ sku: 'GC-ROBLOX-GD3', gameId: null }) });
  });

  it('an offer added earlier under its brand SKU is not added again', async () => {
    prisma.product.findMany.mockResolvedValue([{ sku: 'GD-2' }, { sku: 'GC-ROBLOX-GD3' }]);
    expect(await service.run('owner')).toMatchObject({ created: 1 });
  });

  it('records the run and tells the owner', async () => {
    await service.run('owner');
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'providers.catalog_import' }) }));
    expect(staff.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'supplier.catalog_import', title: 'أُضيف 2 منتجًا جديدًا من المورّد' }));
  });

  it('respects the batch size', async () => {
    expect(await service.run('owner', 1)).toMatchObject({ created: 1, remaining: 1 });
  });

  it('nothing to add: no notice', async () => {
    census.readCatalog.mockResolvedValue({ provider: { id: 'prov-1' }, creds: {}, reported: {}, unique: [offer('1')] });
    expect(await service.run('owner')).toMatchObject({ created: 0 });
    expect(staff.notify).not.toHaveBeenCalled();
  });
});

describe('CatalogImportService: الإضافة التلقائية بعد النشر', () => {
  const setup = (existing: string[]) => {
    const prisma: any = {
      systemSetting: {
        findUnique: jest.fn(({ where }: { where: { key: string } }) => Promise.resolve(existing.includes(where.key) ? { value: {} } : null)),
        upsert: jest.fn(),
      },
    };
    const read = { provider: { id: 'prov-1' }, creds: {}, reported: {}, unique: [] };
    const census = { readCatalog: jest.fn().mockResolvedValue(read) };
    const service = new CatalogImportService(prisma, census as any, {} as any);
    const run = jest.spyOn(service, 'run');
    return { prisma, service, run, census, read };
  };

  it('second batch: runs again until nothing is left (at most a few batches), then never again', async () => {
    const { prisma, service, run, census, read } = setup(['supplier.catalog_import']);
    run.mockResolvedValueOnce({ created: 100, remaining: 35 } as any).mockResolvedValueOnce({ created: 35, remaining: 0 } as any);
    await service.autoOnce();
    expect(run).toHaveBeenCalledTimes(2);
    // الكتالوج يُقرأ مرة واحدة ويُمرَّر لكل دفعة، لا قراءة كاملة جديدة لكل دفعة
    expect(census.readCatalog).toHaveBeenCalledTimes(1);
    expect(run.mock.calls.every((c) => (c[2] as unknown) === read)).toBe(true);
    expect(prisma.systemSetting.upsert).toHaveBeenCalledTimes(3); // v1 وv2 وv3
  });

  it('v3 (Rewarble service vouchers accepted): runs once more after the first two', async () => {
    const { prisma, service, run } = setup(['supplier.catalog_import', 'supplier.catalog_import.auto.v1', 'supplier.catalog_import.auto.v2']);
    run.mockResolvedValueOnce({ created: 40, remaining: 0 } as any);
    await service.autoOnce();
    expect(run).toHaveBeenCalledTimes(1);
    expect(prisma.systemSetting.upsert).toHaveBeenCalledTimes(1);
  });

  it('already done: nothing runs', async () => {
    const { service, run, census } = setup(['supplier.catalog_import', 'supplier.catalog_import.auto.v1', 'supplier.catalog_import.auto.v2', 'supplier.catalog_import.auto.v3']);
    expect(await service.autoOnce()).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(census.readCatalog).not.toHaveBeenCalled();
  });

  it('no supplier connected: no batch runs, the markers are still written', async () => {
    const { prisma, service, run, census } = setup([]);
    census.readCatalog.mockResolvedValue(null);
    expect(await service.autoOnce()).toEqual({ skipped: 'no_provider' });
    expect(run).not.toHaveBeenCalled();
    expect(prisma.systemSetting.upsert).toHaveBeenCalledTimes(3);
  });

  it('a batch given the catalog does not read it again', async () => {
    const prisma: any = {
      productProvider: { findMany: jest.fn().mockResolvedValue([]) },
      product: { findMany: jest.fn().mockResolvedValue([]) },
      category: { findMany: jest.fn().mockResolvedValue([]) },
      systemSetting: { upsert: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    const census = { readCatalog: jest.fn() };
    const service = new CatalogImportService(prisma, census as any, { notify: jest.fn() } as any);
    const res = await service.run(null, 10, { provider: { id: 'prov-1' }, creds: {} as any, reported: {}, unique: [] });
    expect(res).toMatchObject({ created: 0 });
    expect(census.readCatalog).not.toHaveBeenCalled();
  });

  it('stops when a batch adds nothing', async () => {
    const { service, run } = setup([]);
    run.mockResolvedValue({ created: 0, remaining: 10 } as any);
    await service.autoOnce();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
