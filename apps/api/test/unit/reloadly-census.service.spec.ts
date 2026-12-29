import { Logger } from '@nestjs/common';
import { ReloadlyCensusService } from '../../src/modules/providers/reloadly-census.service';
import { ReloadlyAdapter } from '../../src/modules/providers/adapters/reloadly.adapter';
import { RELOADLY_CENSUS_KEY } from '../../src/modules/providers/reloadly-census';

type Resp = { ok: boolean; status: number; text: () => Promise<string> };
const resp = (body: unknown, status = 200): Resp => ({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });

/** إحصاء Reloadly بخوادم مزيّفة: قراءة فقط (GET)، رمز لكل خدمة، وحفظ الملخص دون أسرار. */
describe('ReloadlyCensusService', () => {
  const creds = { baseUrl: 'x', apiKey: 'client-id', apiSecret: 'client-secret', config: { sandbox: true }, timeoutMs: 5000 };
  let prisma: any;
  let service: ReloadlyCensusService;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    fetchMock = jest.fn((url: string, init: { method?: string; body?: string }) => {
      const u = new URL(url);
      if (u.host === 'auth.reloadly.com') {
        const audience = JSON.parse(init.body ?? '{}').audience;
        return Promise.resolve(resp({ access_token: `tok:${audience}`, expires_in: 3600 }));
      }
      if (u.host === 'topups-sandbox.reloadly.com' && u.pathname === '/operators/countries/MR') {
        return Promise.resolve(resp([{ operatorId: 1, name: 'Mattel Mauritania', fx: { rate: 40, currencyCode: 'MRU' }, localMinAmount: 50, localMaxAmount: 1000, country: { isoName: 'MR' } }]));
      }
      if (u.host === 'topups-sandbox.reloadly.com' && u.pathname.startsWith('/operators/countries/')) {
        return Promise.resolve(resp({ errorCode: 'COUNTRY_NOT_SUPPORTED' }, 404));
      }
      if (u.host === 'topups-sandbox.reloadly.com' && u.pathname === '/operators') {
        return Promise.resolve(resp({ content: [{ operatorId: 1, country: { isoName: 'MR' } }], totalPages: 1, totalElements: 1 }));
      }
      if (u.host === 'giftcards-sandbox.reloadly.com' && u.pathname === '/products') {
        const page = Number(u.searchParams.get('page'));
        const content = page === 1
          ? [{ productId: 7, productName: 'PlayStation US', brand: { brandName: 'PlayStation' }, country: { isoName: 'US' }, senderCurrencyCode: 'USD',
            recipientCurrencyCode: 'USD', fixedRecipientDenominations: [10], fixedSenderDenominations: [10], discountPercentage: 5, senderFee: 0 }]
          : [{ productId: 8, productName: 'Visa Prepaid', brand: { brandName: 'Visa' }, global: true, senderCurrencyCode: 'USD', recipientCurrencyCode: 'USD',
            fixedRecipientDenominations: [50], fixedSenderDenominations: [50] }];
        return Promise.resolve(resp({ content, totalPages: 2, totalElements: 2 }));
      }
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    prisma = {
      provider: { findFirst: jest.fn().mockResolvedValue({ id: 'rl-1' }) },
      systemSetting: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}) },
      product: {
        findMany: jest.fn().mockResolvedValue([{
          id: 'p1', sku: 'GC-PSN-US-10', nameEn: 'PlayStation Store Card $10', currency: 'USD', costPrice: '10.2', metadata: null, game: null,
          providers: [{ providerCost: '10.5' }],
        }]),
      },
    };
    const registry: any = { credentialsFor: jest.fn().mockResolvedValue({ adapter: new ReloadlyAdapter(), creds, code: 'reloadly' }) };
    service = new ReloadlyCensusService(prisma, registry);
  });
  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
    jest.restoreAllMocks();
  });

  it('reads both catalogs with GET only, one token per audience, and stores the summary', async () => {
    const result: any = await service.run();
    const calls = fetchMock.mock.calls.map(([u, o]) => [new URL(u as string).host, (o as { method: string }).method]);
    expect(calls.filter(([h]) => h !== 'auth.reloadly.com').every(([, m]) => m === 'GET')).toBe(true);
    const audiences = fetchMock.mock.calls.filter(([u]) => new URL(String(u)).host === 'auth.reloadly.com').map(([, o]) => JSON.parse(o.body).audience);
    expect(audiences.sort()).toEqual(['https://giftcards-sandbox.reloadly.com', 'https://topups-sandbox.reloadly.com']);

    expect(result.sandbox).toBe(true);
    expect(result.mauritania.Mattel).toEqual([{ id: 1, name: 'Mattel Mauritania', bundle: false, data: false }]);
    expect(result.airtime.SN).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.giftcards).toMatchObject({ total: 2, pagesRead: 2, reported: 2 });
    expect(result.compare).toMatchObject({ matched: 1, cheaperAtReloadly: 1 });
    expect(result.compare.topCheaperAtReloadly[0]).toMatchObject({ rl: 9.5, gd: 10.2, gdSku: 'GC-PSN-US-10' });
    expect(result.visa).toHaveLength(1);

    const saved = prisma.systemSetting.upsert.mock.calls[0][0];
    expect(saved.where.key).toBe(RELOADLY_CENSUS_KEY);
    expect(saved.create.group).toBe('providers');
    expect(JSON.stringify(saved.create.value)).not.toMatch(/client-secret|client-id|tok:/);
  });

  it('a product with more than one supplier is compared on its GamesDrop link limit, not on costPrice (the cheapest link)', async () => {
    prisma.product.findMany.mockResolvedValue([{
      id: 'p1', sku: 'GC-PSN-US-10', nameEn: 'PlayStation Store Card $10', currency: 'USD', costPrice: '9', metadata: null, game: null,
      providers: [{ providerCost: '10.5' }], _count: { providers: 2 },
    }]);
    const result: any = await service.run();
    expect(prisma.product.findMany.mock.calls[0][0].select._count).toEqual({ select: { providers: true } });
    expect(result.compare.topCheaperAtReloadly[0]).toMatchObject({ gd: 10.5, gdSku: 'GC-PSN-US-10' });
  });

  it('runs once per version and skips without an active Reloadly provider', async () => {
    prisma.systemSetting.findUnique.mockResolvedValueOnce({ key: RELOADLY_CENSUS_KEY });
    await expect(service.runOnce()).resolves.toBeNull();
    prisma.provider.findFirst.mockResolvedValueOnce(null);
    await expect(service.run()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a gift-card page that keeps failing is reported, the rest is still saved', async () => {
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url: string, init: unknown) =>
      new URL(String(url)).host === 'giftcards-sandbox.reloadly.com' ? Promise.resolve(resp({ errorCode: 'FORBIDDEN' }, 403)) : base(url, init));
    const result: any = await service.run();
    expect(result.errors).toEqual([expect.stringMatching(/^giftcards page 1/)]);
    expect(result.mauritania.Mattel).toBeTruthy();
    expect(prisma.systemSetting.upsert).toHaveBeenCalled();
  });
});
