import { CatalogCensusService } from '../../src/modules/providers/catalog-census.service';
import { GamesDropAdapter } from '../../src/modules/providers/adapters/gamesdrop.adapter';

/** قراءة كتالوج المورّد: كل عرض مرة واحدة بفئته الأولى، وقراءة واحدة في كل وقت (ذاكرة الخادم محدودة). */
describe('CatalogCensusService.readCatalog', () => {
  const offer = (sku: string) => ({
    sku, productName: `P${sku}`, offerName: `O${sku}`, price: 1, currency: 'USD', inStock: true, needsPlayerId: false, needsServer: false,
  });
  const pages: Record<string, Array<ReturnType<typeof offer>>> = {
    'Top Up': [offer('1'), offer('2')],
    'Gift Cards': [offer('3'), offer('2')],
    all: [offer('1'), offer('2'), offer('3'), offer('4')],
  };
  let adapter: any;
  let service: CatalogCensusService;

  beforeEach(() => {
    adapter = Object.create(GamesDropAdapter.prototype);
    adapter.searchCatalog = jest.fn((_c: unknown, q: { category?: string }) => {
      const list = pages[q.category ?? 'all'];
      return Promise.resolve({ total: list.length, offers: list });
    });
    const prisma: any = { provider: { findFirst: jest.fn().mockResolvedValue({ id: 'prov-1' }) } };
    const registry: any = { credentialsFor: jest.fn().mockResolvedValue({ adapter, creds: {} }) };
    service = new CatalogCensusService(prisma, registry);
  });

  it('keeps each offer once, under the first category it appeared in ("other" only for what is in neither)', async () => {
    const read = await service.readCatalog();
    expect(read!.unique.map((o) => [o.sku, o.category])).toEqual([['1', 'Top Up'], ['2', 'Top Up'], ['3', 'Gift Cards'], ['4', 'other']]);
    expect(read!.reported).toEqual({ 'Top Up': 2, 'Gift Cards': 2, all: 4 });
  });

  it('reads one catalog at a time: a second caller waits for the first read to finish', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let inFlight = 0;
    let maxInFlight = 0;
    adapter.searchCatalog = jest.fn(async (_c: unknown, q: { category?: string }) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await gate;
      inFlight--;
      const list = pages[q.category ?? 'all'];
      return { total: list.length, offers: list };
    });
    const a = service.readCatalog(['Top Up']);
    const b = service.readCatalog(['Gift Cards']);
    await new Promise((r) => setImmediate(r));
    // الثانية لم تبدأ بعد: الأولى ما زالت تقرأ
    expect(adapter.searchCatalog).toHaveBeenCalledTimes(1);
    release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(maxInFlight).toBe(1);
    expect(ra!.unique.map((o) => o.sku)).toEqual(['1', '2']);
    expect(rb!.unique.map((o) => o.sku)).toEqual(['3', '2']);
  });

  it('a failed read does not block the next one', async () => {
    adapter.searchCatalog.mockRejectedValueOnce(new Error('401'));
    await expect(service.readCatalog(['Top Up'])).rejects.toThrow('401');
    await expect(service.readCatalog(['Top Up'])).resolves.toMatchObject({ unique: [{ sku: '1' }, { sku: '2' }] });
  });
});
