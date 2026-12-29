import { ProviderEngine } from '../../src/modules/providers/provider-engine.service';
import { LiveQuoteService } from '../../src/modules/providers/live-quote.service';
import { ReloadlyAdapter } from '../../src/modules/providers/adapters/reloadly.adapter';
import { FulfilOutcome } from '../../src/modules/providers/adapters/provider-adapter.interface';
import { callUpdates, supplierOrderMocks } from './support/supplier-order-mocks';

/**
 * بطاقة هدايا مربوطة بـ GamesDrop وReloadly بالأولوية نفسها: المحرّك يسأل الاثنين ويشتري من الأرخص الآن،
 * ورصيد Reloadly الذي لا يكفي يُعاد قابلًا لإعادة المحاولة فيشتري GamesDrop. محوّل Reloadly الحقيقي، والشبكة
 * مزيّفة.
 */

type Resp = { ok: boolean; status: number; text: () => Promise<string> };
const resp = (body: unknown, status = 200): Resp => ({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });
const GC = 'giftcards.reloadly.com';

function mockApi(routes: Record<string, Array<Resp | Error>>) {
  const fn = jest.fn((url: string) => {
    const u = new URL(url);
    const queue = routes[`${u.host}${u.pathname}`];
    if (!queue) throw new Error(`unexpected call ${u.host}${u.pathname}`);
    const next = queue.length > 1 ? queue.shift()! : queue[0];
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}
const calls = (fn: jest.Mock, route: string) => fn.mock.calls.filter(([u]) => { const x = new URL(u as string); return `${x.host}${x.pathname}` === route; });

// Reloadly: 25 × (1 − d%) + 0.5
const product = (discount: number) => ({
  productId: 120, senderCurrencyCode: 'USD', recipientCurrencyCode: 'USD', fixedRecipientToSenderDenominationsMap: { '25': 25 },
  discountPercentage: discount, senderFee: 0.5, status: 'ACTIVE', country: { isoName: 'US' },
});
const delivered = (ref: string): FulfilOutcome => ({ status: 'DELIVERED', providerRef: ref, results: [{ resultType: 'code', value: 'GD-CODE' }], raw: {} });

// رصيد معروف يكفي (شرط البيع دائمًا: supplier-balance.ts)
const FUNDED = { balance: 1000, balanceCurrency: 'USD', balanceAt: new Date() };

describe('ProviderEngine: بطاقة بين GamesDrop وReloadly', () => {
  let prisma: any;
  let gd: any;
  let rl: ReloadlyAdapter;
  let engine: ProviderEngine;

  const candidates = [
    { providerId: 'prov-gd', providerSku: '7001', providerCost: '26', priority: 0, provider: { code: 'gamesdrop' } },
    { providerId: 'prov-rl', providerSku: 'gc:120:25', providerCost: '26', priority: 0, provider: { code: 'reloadly', ...FUNDED } },
  ];

  beforeEach(() => {
    gd = { code: 'gamesdrop', quotesLivePrice: true, fulfil: jest.fn().mockResolvedValue(delivered('gd-1')), quote: jest.fn() };
    rl = new ReloadlyAdapter();
    prisma = {
      orderItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'item-1', orderId: 'o-1', productId: 'p1', quantity: 1, attemptCount: 1, inputs: [], unitPrice: '30', order: { fxRate: '1' },
        }),
        findUnique: jest.fn().mockResolvedValue({ orderId: 'o-1' }),
      },
      providerCall: { create: jest.fn().mockResolvedValue({}), findFirst: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0) },
      provider: { update: jest.fn().mockResolvedValue({}) },
      productProvider: { findMany: jest.fn() },
      orderResult: { createMany: jest.fn().mockResolvedValue({}) },
      order: { findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'PROCESSING' }) },
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      $transaction: jest.fn((fn: (c: unknown) => unknown) => fn(prisma)),
    };
    const adapters: Record<string, any> = { gamesdrop: gd, reloadly: rl };
    const registry = {
      candidatesFor: jest.fn().mockResolvedValue(candidates),
      getAdapter: jest.fn((code: string) => adapters[code]),
      credentialsFor: jest.fn((id: string) => Promise.resolve(id === 'prov-gd'
        ? { adapter: gd, creds: { timeoutMs: 5000 }, code: 'gamesdrop' }
        : { adapter: rl, creds: { baseUrl: 'https://topups.reloadly.com', apiKey: 'k', apiSecret: 's', timeoutMs: 5000 }, code: 'reloadly' })),
    };
    const metrics = {
      providerCalls: { inc: jest.fn() }, providerDuration: { startTimer: jest.fn(() => jest.fn()) },
      providerFailovers: { inc: jest.fn() }, fulfilmentAttempts: { inc: jest.fn() },
    };
    const tracing = { withSpan: (_n: string, _a: unknown, fn: (s: any) => Promise<unknown>) => fn({ setAttribute: jest.fn() }) };
    const crypto = { sha256: (v: string) => `h(${v})`, encrypt: (v: string) => v, decrypt: (v: string) => v };
    supplierOrderMocks(prisma);
    engine = new ProviderEngine(prisma, registry as any, crypto as any, metrics as any, tracing as any, new LiveQuoteService(registry as any));
  });
  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
  });

  it('Reloadly أرخص الآن: يُشترى منه بالرمز gc: ويُسلَّم كوده، ولا يُلمس GamesDrop', async () => {
    gd.quote.mockResolvedValue({ ok: true, cost: 25.6, currency: 'USD' });
    const fn = mockApi({
      'auth.reloadly.com/oauth/token': [resp({ access_token: 't', expires_in: 3600 })],
      [`${GC}/products/120`]: [resp(product(4))], // 24.5
      [`${GC}/orders`]: [resp({ transactionId: 77, status: 'SUCCESSFUL', balanceInfo: { cost: 24.5 } })],
      [`${GC}/orders/transactions/77/cards`]: [resp([{ cardNumber: 'RL-CODE' }])],
    });
    const r = await engine.fulfilItem('item-1');
    expect(r).toMatchObject({ status: 'DELIVERED', providerId: 'prov-rl', providerRef: 'gc:77' });
    expect(gd.fulfil).not.toHaveBeenCalled();
    expect(calls(fn, `${GC}/orders`)).toHaveLength(1);
    const results = prisma.orderResult.createMany.mock.calls[0][0].data.map((d: any) => d.valueEnc);
    expect(results).toContain('RL-CODE');
    const call = prisma.providerCall.create.mock.calls[0][0].data;
    expect(call.requestBody.liveQuotes.quotes).toEqual([
      { providerId: 'prov-gd', code: 'gamesdrop', cost: 25.6, verdict: 'fits' },
      { providerId: 'prov-rl', code: 'reloadly', cost: 24.5, verdict: 'fits' },
    ]);
  });

  it('GamesDrop أرخص الآن: يُشترى منه ولا طلب شراء عند Reloadly', async () => {
    gd.quote.mockResolvedValue({ ok: true, cost: 24.9, currency: 'USD' });
    const fn = mockApi({
      'auth.reloadly.com/oauth/token': [resp({ access_token: 't', expires_in: 3600 })],
      [`${GC}/products/120`]: [resp(product(0))], // 25.5
    });
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ status: 'DELIVERED', providerId: 'prov-gd' });
    expect(calls(fn, `${GC}/orders`)).toHaveLength(0);
  });

  it('رصيد Reloadly لا يكفي: INSUFFICIENT_BALANCE قابل لإعادة المحاولة فيشتري GamesDrop', async () => {
    gd.quote.mockResolvedValue({ ok: true, cost: 25.6, currency: 'USD' });
    mockApi({
      'auth.reloadly.com/oauth/token': [resp({ access_token: 't', expires_in: 3600 })],
      [`${GC}/products/120`]: [resp(product(4))],
      [`${GC}/orders`]: [resp({ errorCode: 'INSUFFICIENT_BALANCE', message: 'balance too low' }, 400)],
    });
    const r = await engine.fulfilItem('item-1');
    expect(r).toMatchObject({ status: 'DELIVERED', providerId: 'prov-gd' });
    expect(gd.fulfil).toHaveBeenCalledTimes(1);
    // نية شراء لكل مورّد قبل إرساله، ثم يُغلق طلب Reloadly برفضه الصريح
    const [rlCall, gdCall] = prisma.providerCall.create.mock.calls.map(([a]: any) => a.data);
    expect(rlCall).toMatchObject({ providerId: 'prov-rl', openOrder: true });
    expect(gdCall).toMatchObject({ providerId: 'prov-gd', openOrder: true });
    expect(callUpdates(prisma)).toContainEqual(expect.objectContaining({
      where: { id: 'call-1' }, data: expect.objectContaining({ openOrder: false, success: false, errorCode: 'insufficient_balance' }),
    }));
  });

  it('سعر Reloadly ارتفع بين المقارنة والشراء: price_above_cost لا يوقف السلسلة، فيشتري GamesDrop', async () => {
    gd.quote.mockResolvedValue({ ok: true, cost: 25.9, currency: 'USD' });
    mockApi({
      'auth.reloadly.com/oauth/token': [resp({ access_token: 't', expires_in: 3600 })],
      // المقارنة ترى 24.5 ثم يرتفع إلى 28 لحظة الشراء (فوق الحد 26 وتحت ما دفعه الزبون 29.99)
      [`${GC}/products/120`]: [resp(product(4)), resp({ ...product(0), senderFee: 3 })],
    });
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ status: 'DELIVERED', providerId: 'prov-gd' });
  });

  it('مهلة عند شراء Reloadly: لا انتقال إلى GamesDrop (غير مؤكد)', async () => {
    gd.quote.mockResolvedValue({ ok: true, cost: 25.6, currency: 'USD' });
    mockApi({
      'auth.reloadly.com/oauth/token': [resp({ access_token: 't', expires_in: 3600 })],
      [`${GC}/products/120`]: [resp(product(4))],
      [`${GC}/orders`]: [Object.assign(new Error('aborted'), { name: 'AbortError' })],
    });
    await expect(engine.fulfilItem('item-1')).resolves.toMatchObject({ status: 'PROCESSING', providerId: 'prov-rl' });
    expect(gd.fulfil).not.toHaveBeenCalled();
  });
});
