import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { BulkEpinAdapter, bulkEpinFieldsCovered, parseBulkEpinSku } from '../../src/modules/providers/adapters/bulkepin.adapter';
import { FulfilRequest, ProviderCredentials } from '../../src/modules/providers/adapters/provider-adapter.interface';

const apiKey = `be-${randomUUID()}`;
const creds: ProviderCredentials = { baseUrl: 'https://bulkepin.test/api/public/v1', apiKey, timeoutMs: 5000 };
const KEY = 'a'.repeat(40);

const req = (over: Partial<FulfilRequest> = {}): FulfilRequest => ({
  idempotencyKey: KEY,
  providerSku: 'topups:pubg_global:uc60',
  quantity: 1,
  inputs: { player_id: '5123456789' },
  reference: 'item-1',
  maxUnitCost: 1.0,
  ...over,
});

const resp = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });

const topupOffers = (over: Record<string, unknown> = {}) => ({
  ok: true,
  kind: 'topups',
  required_params: [],
  fields: [{ key: 'player_id', label: 'Player ID', type: 'text', required: true }],
  ui: { fields: [{ key: 'player_id', label: 'Player ID', type: 'text', required: true }] },
  offers: [
    { offer_id: 'uc60', name: '60 UC', price_usd: 0.88, ui: { fields: [{ key: 'player_id', label: 'Player ID', type: 'text', required: true }] } },
    { offer_id: 'uc325', name: '325 UC', price_usd: null },
  ],
  ...over,
});

const quoteRes = (unit = 0.9, over: Record<string, unknown> = {}) => ({
  ok: true, quote: { kind: 'topups', product_key: 'pubg_global', quantity: 1, total_usd: unit, unit_price_usd: unit, balance: 50, can_pay: true, ...over },
});

const order = (over: Record<string, unknown> = {}) => ({
  id: 'ord_1', kind: 'topups', product_key: 'pubg_global', title: `Patron ${KEY}`, quantity: 1, status: 'completed',
  total_usd: 0.9, provider_order_id: null, created_at: '2026-12-18T10:00:00Z', error: null, codes: [], ...over,
});

type Reply = ReturnType<typeof resp> | Error;
/** يوجّه بالمسار (دون الاستعلام)؛ كل قيمة طابور ردود يتكرر آخرها. */
function mockApi(routes: Record<string, Reply[]>) {
  const fn = jest.fn((url: string, ...init: unknown[]) => {
    void init;
    const u = new URL(url);
    const key = `${(init[0] as { method?: string })?.method ?? 'POST'} ${u.pathname.replace('/api/public/v1', '')}`;
    const queue = routes[key];
    if (!queue) throw new Error(`unexpected call ${key}`);
    const next = queue.length > 1 ? queue.shift()! : queue[0];
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}
const calls = (fn: jest.Mock, key: string) =>
  fn.mock.calls.filter(([u, o]) => `${(o as { method?: string }).method ?? 'POST'} ${new URL(u as string).pathname.replace('/api/public/v1', '')}` === key);
const bodies = (fn: jest.Mock, key: string) => calls(fn, key).map(([, o]) => JSON.parse((o as { body: string }).body));

describe('BulkEpinAdapter', () => {
  const adapter = new BulkEpinAdapter();

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
    jest.restoreAllMocks();
  });

  it('parses only the three documented purchase kinds', () => {
    expect(parseBulkEpinSku('giftcards:itunes_us:card_10')).toEqual({ kind: 'giftcards', productId: 'itunes_us', offerId: 'card_10' });
    expect(parseBulkEpinSku('telegram-stars:x:y')).toBeNull();
    expect(parseBulkEpinSku('101')).toBeNull();
  });

  it('direct top-up: reads the fields, quotes, buys once with our idempotency key and delivers a receipt', async () => {
    const fn = mockApi({
      'GET /offers': [resp(topupOffers())],
      'POST /quote': [resp(quoteRes())],
      'POST /orders': [resp({ ok: true, duplicate: false, order: order() }, 201)],
    });
    const out = await adapter.fulfil(req(), creds);

    expect(out).toMatchObject({
      status: 'DELIVERED', providerRef: 'ord_1',
      results: [{ resultType: 'receipt', value: 'Bulk Epin #ord_1' }, { resultType: 'message' }],
      raw: { order_id: 'ord_1', unitPrice: 0.9 },
    });
    const opts = fn.mock.calls[0][1] as { headers: Record<string, string> };
    expect(opts.headers.authorization).toBe(`Bearer ${apiKey}`);
    expect(new URL(fn.mock.calls[0][0] as string).search).toBe('?kind=topups&id=pubg_global');
    const [q] = bodies(fn, 'POST /quote');
    expect(q).toEqual({
      kind: 'topups', product_key: 'pubg_global', title: `Patron ${KEY}`, quantity: 1,
      params: { category_id: 'pubg_global', offer_id: 'uc60', fields: { player_id: '5123456789' } },
    });
    const [o] = bodies(fn, 'POST /orders');
    expect(o).toEqual({ ...q, idempotency_key: KEY });
    // المفتاح لا يُحفظ في raw
    expect(JSON.stringify(out)).not.toContain(apiKey);
  });

  it('gift card with codes: DELIVERED with every code, codes never in raw', async () => {
    const fn = mockApi({
      'POST /quote': [resp(quoteRes(9.5, { quantity: 2, total_usd: 19 }))],
      'POST /orders': [resp({ ok: true, duplicate: false, order: order({ kind: 'giftcards', product_key: 'itunes_us', quantity: 2, total_usd: 19, codes: ['AAAA-1111', 'BBBB-2222'] }) }, 201)],
    });
    const out = await adapter.fulfil(req({ providerSku: 'giftcards:itunes_us:card_10', quantity: 2, maxUnitCost: 10, inputs: {} }), creds);

    expect(out).toMatchObject({ status: 'DELIVERED', results: [{ resultType: 'code', value: 'AAAA-1111' }, { resultType: 'code', value: 'BBBB-2222' }] });
    expect(JSON.stringify((out as { raw: unknown }).raw)).not.toContain('AAAA');
    expect((out as { raw: { unitPrice: number } }).raw.unitPrice).toBe(9.5);
    expect(bodies(fn, 'POST /orders')[0]).toMatchObject({ kind: 'giftcards', quantity: 2, params: { category_id: 'itunes_us', card_id: 'card_10' } });
    expect(calls(fn, 'GET /offers')).toHaveLength(0);
  });

  it('never DELIVERED for a code product without all its codes', async () => {
    mockApi({
      'POST /quote': [resp(quoteRes(5))],
      'POST /orders': [resp({ ok: true, duplicate: false, order: order({ kind: 'gamekeys', product_key: 'g1', quantity: 2, codes: ['ONLY-ONE'] }) }, 201)],
    });
    const out = await adapter.fulfil(req({ providerSku: 'gamekeys:g1:k1', quantity: 2, maxUnitCost: 6 }), creds);
    expect(out).toMatchObject({ status: 'PENDING', providerRef: 'ord_1', raw: { needsStaff: expect.stringContaining('1 من 2') } });
  });

  it('accepts codes sent as objects (code/pin -> code, serial/card number -> serial)', async () => {
    mockApi({
      'POST /quote': [resp(quoteRes(5, { quantity: 2 }))],
      'POST /orders': [resp({ ok: true, duplicate: false, order: order({
        kind: 'giftcards', product_key: 'g', quantity: 2,
        codes: [{ card_number: '4000-1', pin: '1234' }, { code: 'KEY-2' }, { serial: 'ONLY-SERIAL' }],
      }) }, 201)],
    });
    const out = await adapter.fulfil(req({ providerSku: 'giftcards:g:c', quantity: 2, maxUnitCost: 6 }), creds);
    expect(out).toMatchObject({
      status: 'DELIVERED',
      results: [{ resultType: 'serial', value: '4000-1' }, { resultType: 'code', value: '1234' }, { resultType: 'code', value: 'KEY-2' }],
    });
    expect(JSON.stringify((out as { raw: unknown }).raw)).not.toMatch(/1234|KEY-2/);
  });

  it('pending order is polled by its id until completed', async () => {
    const fn = mockApi({
      'GET /offers': [resp(topupOffers())],
      'POST /quote': [resp(quoteRes())],
      'POST /orders': [resp({ ok: true, duplicate: false, order: order({ status: 'processing' }) }, 201)],
      'GET /orders/ord_1': [resp({ ok: true, order: { ...order({ status: 'processing' }), params: {}, delivery: null } }), resp({ ok: true, order: { ...order(), params: {}, delivery: null } })],
    });
    expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'PENDING', providerRef: 'ord_1' });
    expect(await adapter.checkStatus('ord_1', creds)).toMatchObject({ status: 'PENDING' });
    expect(await adapter.checkStatus('ord_1', creds)).toMatchObject({ status: 'DELIVERED' });
    expect(calls(fn, 'POST /orders')).toHaveLength(1);
  });

  it('an order of a kind we do not know is an unreadable answer (lookupFailed), while processing is a real pending order', async () => {
    mockApi({
      'GET /orders/ord_1': [
        resp({ ok: true, order: { ...order({ status: 'processing' }), kind: 'mystery', params: {}, delivery: null } }),
        resp({ ok: true, order: { ...order({ status: 'processing' }), params: {}, delivery: null } }),
      ],
    });
    expect(await adapter.checkStatus('ord_1', creds)).toMatchObject({ status: 'PENDING', providerRef: 'ord_1', raw: { lookupFailed: true } });
    const known = await adapter.checkStatus('ord_1', creds);
    expect(known).toMatchObject({ status: 'PENDING', providerRef: 'ord_1' });
    expect((known as { raw: unknown }).raw).not.toHaveProperty('lookupFailed');
  });

  it('maps a failed order to FAILED (refunded to the supplier wallet) without a retry purchase', async () => {
    mockApi({ 'GET /orders/ord_1': [resp({ ok: true, order: { ...order({ status: 'failed', error: 'player not found' }), params: {}, delivery: null } })] });
    expect(await adapter.checkStatus('ord_1', creds)).toMatchObject({ status: 'FAILED', errorCode: 'supplier_failed', retryable: false });
  });

  it('documented refusals: all retryable elsewhere (422 too: nothing was charged), nothing unconfirmed', async () => {
    const run = async (status: number, code: string) => {
      mockApi({
        'GET /offers': [resp(topupOffers())],
        'POST /quote': [resp(quoteRes())],
        'POST /orders': [resp({ ok: false, code, error: 'x' }, status)],
      });
      return adapter.fulfil(req(), creds);
    };
    expect(await run(402, 'insufficient_balance')).toMatchObject({ status: 'FAILED', errorCode: 'insufficient_balance', retryable: true });
    expect(((await run(402, 'insufficient_balance')) as { raw: object }).raw).not.toHaveProperty('accountRefusal');
    // المفتاح أو المحفظة: الحساب كله، يُعلَّم ليوقف المحرّك المورّد
    expect(await run(401, 'unauthorized')).toMatchObject({ status: 'FAILED', errorCode: 'unauthorized', retryable: true, raw: { accountRefusal: true } });
    expect(await run(403, 'wallet_blocked')).toMatchObject({ status: 'FAILED', errorCode: 'wallet_blocked', retryable: true, raw: { accountRefusal: true } });
    expect(await run(404, 'not_found')).toMatchObject({ status: 'FAILED', errorCode: 'not_found', retryable: true });
    expect(await run(422, 'invalid_request')).toMatchObject({ status: 'FAILED', errorCode: 'invalid_request', retryable: true });
    expect(await run(429, 'rate_limited')).toMatchObject({ status: 'FAILED', errorCode: 'rate_limited', retryable: true });
  });

  it('price guards: above the agreed cost or above what the customer paid -> no order', async () => {
    const fn = mockApi({ 'GET /offers': [resp(topupOffers())], 'POST /quote': [resp(quoteRes(1.2))] });
    expect(await adapter.fulfil(req({ maxUnitCost: 1 }), creds)).toMatchObject({ status: 'FAILED', errorCode: 'price_above_cost', retryable: true });
    expect(await adapter.fulfil(req({ maxUnitCost: 2, saleCeiling: 1.1 }), creds)).toMatchObject({ status: 'FAILED', errorCode: 'below_sale_price', retryable: true });
    expect(calls(fn, 'POST /orders')).toHaveLength(0);
  });

  it('missing player id or an over-sized quantity stops before any order', async () => {
    const fn = mockApi({ 'GET /offers': [resp(topupOffers())] });
    expect(await adapter.fulfil(req({ inputs: {} }), creds)).toMatchObject({ status: 'FAILED', errorCode: 'missing_player_id', retryable: true });
    expect(await adapter.fulfil(req({ quantity: 2 }), creds)).toMatchObject({ status: 'FAILED', errorCode: 'quantity_unsupported' });
    expect(await adapter.fulfil(req({ providerSku: 'giftcards:a:b', quantity: 11 }), creds)).toMatchObject({ status: 'FAILED', errorCode: 'quantity_unsupported' });
    expect(calls(fn, 'POST /quote')).toHaveLength(0);
    expect(calls(fn, 'POST /orders')).toHaveLength(0);
  });

  it('bulkEpinFieldsCovered: the same aliases as the purchase', () => {
    expect(bulkEpinFieldsCovered(['player_id'], ['playerId', 'id'])).toBe(true);
    expect(bulkEpinFieldsCovered(['player_id', 'server'], ['id', 'zone_id'])).toBe(true);
    expect(bulkEpinFieldsCovered(['player_id', 'server'], ['id'])).toBe(false);
    expect(bulkEpinFieldsCovered(['player_id'], [])).toBe(false);
    expect(bulkEpinFieldsCovered([], [])).toBe(true);
  });

  it('fills a server field from the shop zone input', async () => {
    const fields = [{ key: 'player_id', label: 'ID', type: 'text', required: true }, { key: 'server', label: 'Server', type: 'text', required: true }];
    const fn = mockApi({
      'GET /offers': [resp(topupOffers({ ui: { fields }, offers: [{ offer_id: 'uc60', price_usd: 0.88 }] }))],
      'POST /quote': [resp(quoteRes())],
      'POST /orders': [resp({ ok: true, duplicate: false, order: order() }, 201)],
    });
    await adapter.fulfil(req({ inputs: { player_id: '1', zone_id: '2001' } }), creds);
    expect(bodies(fn, 'POST /orders')[0].params.fields).toEqual({ player_id: '1', server: '2001' });
  });

  it('timeout or 5xx on create order -> unconfirmed PENDING, never a FAILED that would fail over', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    for (const reply of [abort, resp({ ok: false, error: 'boom' }, 502), resp({ ok: false, code: 'service_unavailable' }, 503), resp({ ok: true }, 201)] as Reply[]) {
      mockApi({ 'GET /offers': [resp(topupOffers())], 'POST /quote': [resp(quoteRes())], 'POST /orders': [reply] });
      const out = await adapter.fulfil(req(), creds);
      expect(out).toMatchObject({ status: 'PENDING', providerRef: `unconfirmed:${KEY}`, raw: { order_id: `unconfirmed:${KEY}` } });
    }
  });

  it('a timeout before ordering (on /quote) is a plain retryable failure: nothing was bought', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    mockApi({ 'GET /offers': [resp(topupOffers())], 'POST /quote': [abort] });
    expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'FAILED', errorCode: 'transport_error', retryable: true });
  });

  it('duplicate=true returns the original order instead of a second charge', async () => {
    mockApi({
      'GET /offers': [resp(topupOffers())],
      'POST /quote': [resp(quoteRes())],
      'POST /orders': [resp({ ok: true, duplicate: true, order: order({ status: 'processing' }) })],
    });
    expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'PENDING', providerRef: 'ord_1', raw: { duplicate: true } });
  });

  it('flags an order charged above the cap between quote and order', async () => {
    mockApi({
      'GET /offers': [resp(topupOffers())],
      'POST /quote': [resp(quoteRes(0.9))],
      'POST /orders': [resp({ ok: true, duplicate: false, order: order({ total_usd: 1.5 }) }, 201)],
    });
    expect(await adapter.fulfil(req({ saleCeiling: 1.2 }), creds)).toMatchObject({ status: 'DELIVERED', raw: { unitPrice: 1.5, priceAboveCap: true, cap: 1 } });
  });

  it('lookupByKey finds our order by its title without buying, else stays unconfirmed', async () => {
    const fn = mockApi({
      'GET /orders': [resp({ ok: true, limit: 100, offset: 0, orders: [order({ id: 'other', title: 'Patron zzz' }), order({ id: 'ord_9' })] })],
      'GET /orders/ord_9': [resp({ ok: true, order: { ...order({ id: 'ord_9' }), params: {}, delivery: null } })],
    });
    expect(await adapter.lookupByKey(KEY, creds)).toMatchObject({ status: 'DELIVERED', providerRef: 'ord_9' });
    expect(calls(fn, 'POST /orders')).toHaveLength(0);
    expect(calls(fn, 'POST /quote')).toHaveLength(0);

    mockApi({ 'GET /orders': [resp({ ok: true, orders: [order({ id: 'other', title: 'Patron zzz' })] })] });
    expect(await adapter.lookupByKey(KEY, creds)).toMatchObject({
      status: 'PENDING', providerRef: `unconfirmed:${KEY}`, raw: { needsStaff: expect.stringContaining('لم نجد الطلب') },
    });
    mockApi({ 'GET /orders': [resp({ ok: false }, 500)] });
    expect(await adapter.checkStatus(`unconfirmed:${KEY}`, creds)).toMatchObject({ status: 'PENDING', providerRef: `unconfirmed:${KEY}` });
  });

  it('balance and health come from GET /balance', async () => {
    mockApi({ 'GET /balance': [resp({ ok: true, balance: 42.125, currency: 'USD', total_spent: 1, total_topped_up: 43 })] });
    expect(await adapter.getBalance(creds)).toEqual({ balance: 42.125, currency: 'USD' });
    expect(await adapter.healthCheck(creds)).toBe(true);
    mockApi({ 'GET /balance': [resp({ ok: false, code: 'unauthorized', error: 'Invalid or missing API key' }, 401)] });
    await expect(adapter.getBalance(creds)).rejects.toMatchObject({ status: 401 });
    expect(await adapter.healthCheck(creds)).toBe(false);
  });

  it('quote is read-only with definitive reasons', async () => {
    const fn = mockApi({ 'GET /offers': [resp(topupOffers())] });
    expect(await adapter.quote('topups:pubg_global:uc60', creds)).toEqual({ ok: true, cost: 0.88, currency: 'USD' });
    expect(await adapter.quote('topups:pubg_global:uc325', creds)).toEqual({ ok: false, reason: 'out_of_stock' });
    expect(await adapter.quote('topups:pubg_global:nope', creds)).toEqual({ ok: false, reason: 'not_found' });
    expect(await adapter.quote('weird', creds)).toEqual({ ok: false, reason: 'mapping' });
    expect(await adapter.quote('topups:pubg_global:uc60', creds, 3)).toEqual({ ok: false, reason: 'mapping' });
    expect(fn.mock.calls.every(([, o]) => (o as { method: string }).method === 'GET')).toBe(true);

    mockApi({ 'GET /offers': [resp({ ok: false, code: 'not_found' }, 404)] });
    expect(await adapter.quote('topups:pubg_global:uc60', creds)).toEqual({ ok: false, reason: 'not_found' });
    mockApi({ 'GET /offers': [resp({ ok: false, code: 'service_unavailable' }, 503)] });
    expect(await adapter.quote('topups:pubg_global:uc60', creds)).toEqual({ ok: false, reason: 'error' });
    mockApi({ 'GET /offers': [Object.assign(new Error('aborted'), { name: 'AbortError' })] });
    expect(await adapter.quote('topups:pubg_global:uc60', creds)).toEqual({ ok: false, reason: 'timeout' });
  });

  it('gift card / key quote uses POST /quote (the purchase price source), read-only', async () => {
    const fn = mockApi({ 'POST /quote': [resp(quoteRes(9.4, { quantity: 2 }))] });
    expect(await adapter.quote('giftcards:itunes_us:c10', creds, 2)).toEqual({ ok: true, cost: 9.4, currency: 'USD' });
    expect(bodies(fn, 'POST /quote')[0]).toEqual({ kind: 'giftcards', product_key: 'itunes_us', quantity: 2, params: { category_id: 'itunes_us', card_id: 'c10' } });
    expect(calls(fn, 'POST /orders')).toHaveLength(0);
    mockApi({ 'POST /quote': [resp({ ok: false, code: 'not_found' }, 404)] });
    expect(await adapter.quote('gamekeys:g:k', creds)).toEqual({ ok: false, reason: 'not_found' });
    mockApi({ 'POST /quote': [resp({ ok: false, code: 'service_unavailable' }, 503)] });
    expect(await adapter.quote('gamekeys:g:k', creds)).toEqual({ ok: false, reason: 'error' });
  });

  it('catalog search pages products and maps player-id requirements', async () => {
    const fn = mockApi({
      'GET /products': [resp({ ok: true, kind: 'topups', total: 9, limit: 8, offset: 8, items: [{ category_id: 'pubg_global', name: 'PUBG Mobile' }] })],
      'GET /offers': [resp(topupOffers())],
    });
    const res = await adapter.searchCatalog(creds, { search: 'pubg', page: 2 });
    expect(new URL(calls(fn, 'GET /products')[0][0] as string).searchParams.toString()).toBe('kind=topups&limit=8&offset=8&search=pubg');
    expect(res.total).toBe(9);
    expect(res.hasMore).toBe(false);
    expect(res.offers).toEqual([
      expect.objectContaining({ sku: 'topups:pubg_global:uc60', productName: 'PUBG Mobile', offerName: '60 UC', price: 0.88, currency: 'USD', inStock: true, needsPlayerId: true, needsServer: false, requiredFields: ['player_id'] }),
      expect.objectContaining({ sku: 'topups:pubg_global:uc325', inStock: false }),
    ]);

    mockApi({ 'GET /products': [resp({ ok: true, total: 20, items: [{ category_id: 'x' }] })], 'GET /offers': [resp({ ok: false }, 503)] });
    const gift = await adapter.searchCatalog(creds, { category: 'giftcards' });
    expect(gift).toEqual({ total: 20, offers: [], hasMore: true });
  });

  it('test order buys nothing: it only pings the key', async () => {
    const fn = mockApi({ 'GET /ping': [resp({ ok: true, user_id: 'u', time: '2026-12-18T00:00:00Z' })] });
    expect(await adapter.testOrder(creds)).toMatchObject({ status: 'FAILED', errorCode: 'no_test_order' });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
