import {
  FAZERCARDS_API_URL, FazerCardsAdapter, fazerSku, parseFazerSku,
} from '../../src/modules/providers/adapters/fazercards.adapter';
import { FulfilRequest, ProviderCredentials } from '../../src/modules/providers/adapters/provider-adapter.interface';

// baseUrl القديم في قاعدة البيانات يُتجاهل: المحوّل يكلّم العنوان الموثّق دائمًا
const creds: ProviderCredentials = { baseUrl: 'https://api.fazercards.com/v1', apiKey: 'fc_test_key_123', timeoutMs: 5000 };

const GC = fazerSku('gc', 'gc_steam_1', 'card_10usd');
const TU = fazerSku('tu', 'cat_pubgm_1', 'offer_60uc');
const GK = fazerSku('gk', 'gk_example_1', 'key_sku_1');

const req = (over: Partial<FulfilRequest> = {}): FulfilRequest => ({
  idempotencyKey: 'idem-1',
  providerSku: GC,
  quantity: 1,
  inputs: {},
  reference: 'item-1',
  maxUnitCost: 11,
  ...over,
});

type Reply = { status?: number; body: unknown } | Error;
const resp = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });

/** يوجّه حسب المسار (مع الاستعلام)؛ كل قيمة طابور ردود، آخرها يتكرر. */
function mockApi(routes: Record<string, Reply[]>) {
  const fn = jest.fn((url: string, init?: unknown) => {
    void init;
    const u = new URL(url);
    const key = `${u.pathname.replace('/api/v2', '')}${u.search}`;
    const queue = routes[key];
    if (!queue) throw new Error(`unexpected call ${key}`);
    const next = queue.length > 1 ? queue.shift()! : queue[0];
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(resp(next.body, next.status ?? 200));
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}
const calls = (fn: jest.Mock, path: string) => fn.mock.calls.filter(([u]) => new URL(u as string).pathname === `/api/v2${path}`);

const giftOffers = (over: Record<string, unknown> = {}) => ({
  body: {
    ok: true, kind: 'gift_card', category_id: 'gc_steam_1', name: 'Steam USD',
    offers: [{ card_id: 'card_10usd', name: 'Steam — $10', price_usd: '10.5000', stock: 100, min_order_quantity: 1, max_order_quantity: 10, ...over }],
  },
});
const topupOffers = {
  body: {
    ok: true, kind: 'topup', category_id: 'cat_pubgm_1', name: 'PUBG Mobile',
    offers: [{ offer_id: 'offer_60uc', name: '60 UC', price_usd: '0.9900' }],
    fields: [{ key: 'player_id', label: 'Player ID', type: 'text' }],
  },
};

describe('FazerCardsAdapter', () => {
  let adapter: FazerCardsAdapter;
  beforeEach(() => {
    adapter = new FazerCardsAdapter();
  });
  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
  });

  describe('sku', () => {
    it('keeps the category with the offer (offer ids repeat across categories) and round-trips odd characters', () => {
      expect(GC).toBe('gc:gc_steam_1:card_10usd');
      expect(parseFazerSku(fazerSku('tu', 'a:b c', 'x/y'))).toEqual({ kind: 'tu', category: 'a:b c', offer: 'x/y' });
      expect(parseFazerSku('PUBGM_UC_60')).toBeNull();
      expect(parseFazerSku('gc:only')).toBeNull();
    });
  });

  describe('fulfil', () => {
    it('gift card: reads the live price, orders with X-API-Key and our Idempotency-Key, delivers the codes', async () => {
      const fn = mockApi({
        '/giftcards/cards?category_id=gc_steam_1': [giftOffers()],
        '/giftcards/order': [{ body: { ok: true, order: { id: 'ord-9001', kind: 'gift_card', status: 'completed', cards: ['AAAA-BBBB', 'CCCC-DDDD'], price_usd_per_unit: '10.5000' } } }],
      });
      const out = await adapter.fulfil(req({ quantity: 2 }), creds);

      expect(out).toMatchObject({
        status: 'DELIVERED',
        providerRef: 'ord-9001',
        results: [{ resultType: 'code', value: 'AAAA-BBBB' }, { resultType: 'code', value: 'CCCC-DDDD' }],
        raw: { order_id: 'ord-9001', unitPrice: 10.5 },
      });
      // الرموز لا تدخل raw (يُحفظ في provider_calls)
      expect(JSON.stringify((out as { raw: unknown }).raw)).not.toContain('AAAA');
      const [url, opts] = calls(fn, '/giftcards/order')[0] as [string, { method: string; headers: Record<string, string>; body: string }];
      expect(url).toBe(`${FAZERCARDS_API_URL}/giftcards/order`);
      expect(opts.method).toBe('POST');
      expect(opts.headers['x-api-key']).toBe('fc_test_key_123');
      expect(opts.headers['idempotency-key']).toBe('idem-1');
      expect(JSON.parse(opts.body)).toEqual({ category_id: 'gc_steam_1', card_id: 'card_10usd', quantity: 2 });
    });

    it('top-up: maps our player id to the supplier field and reports a processing order as PENDING', async () => {
      const fn = mockApi({
        '/topups/offers?category_id=cat_pubgm_1': [topupOffers],
        '/topups/order': [{ body: { ok: true, order: { id: 'ord-9002', kind: 'topup', status: 'processing' } } }],
      });
      const out = await adapter.fulfil(req({ providerSku: TU, inputs: { player_id: ' 5123456789 ' }, maxUnitCost: 1 }), creds);
      expect(out).toMatchObject({ status: 'PENDING', providerRef: 'ord-9002', raw: { order_id: 'ord-9002', unitPrice: 0.99 } });
      const body = JSON.parse((calls(fn, '/topups/order')[0][1] as { body: string }).body);
      expect(body).toEqual({ category_id: 'cat_pubgm_1', offer_id: 'offer_60uc', fields: { player_id: '5123456789' } });
    });

    it('game key: orders game_id + key_id + quantity', async () => {
      const fn = mockApi({
        '/gamekeys/keys?game_id=gk_example_1': [{ body: { ok: true, game_id: 'gk_example_1', GameName: 'Example', region: 'GLOBAL', platform: 'steam', keys: [{ key_id: 'key_sku_1', name: 'Standard', price_usd: '19.99', stock: 5, min_order_quantity: 1, max_order_quantity: 5 }] } }],
        '/gamekeys/order': [{ body: { ok: true, order: { id: 'ord-7', kind: 'game_key', status: 'completed', keys: ['KEY-1'] } } }],
      });
      const out = await adapter.fulfil(req({ providerSku: GK, maxUnitCost: 20 }), creds);
      expect(out).toMatchObject({ status: 'DELIVERED', results: [{ resultType: 'code', value: 'KEY-1' }] });
      expect(JSON.parse((calls(fn, '/gamekeys/order')[0][1] as { body: string }).body)).toEqual({ game_id: 'gk_example_1', key_id: 'key_sku_1', quantity: 1 });
    });

    it('never buys above the agreed cost or above what the customer paid (no order is sent)', async () => {
      const fn = mockApi({ '/giftcards/cards?category_id=gc_steam_1': [giftOffers({ price_usd: '12.00' })], '/giftcards/order': [{ body: {} }] });
      expect(await adapter.fulfil(req({ maxUnitCost: 11 }), creds)).toMatchObject({ status: 'FAILED', errorCode: 'price_above_cost', retryable: true });
      expect(await adapter.fulfil(req({ maxUnitCost: 20, saleCeiling: 11.99 }), creds)).toMatchObject({ status: 'FAILED', errorCode: 'below_sale_price' });
      expect(calls(fn, '/giftcards/order')).toHaveLength(0);
    });

    it('refuses before ordering when the offer is gone or the stock is short (retryable: proves nothing about an earlier order)', async () => {
      const fn = mockApi({ '/giftcards/cards?category_id=gc_steam_1': [giftOffers({ card_id: 'other' }), giftOffers({ stock: 1 })], '/giftcards/order': [{ body: {} }] });
      expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'FAILED', errorCode: 'offer_not_found', retryable: true });
      expect(await adapter.fulfil(req({ quantity: 2 }), creds)).toMatchObject({ status: 'FAILED', errorCode: 'out_of_stock', retryable: true });
      expect(calls(fn, '/giftcards/order')).toHaveLength(0);
    });

    it('a top-up without the field the supplier needs is not sent', async () => {
      const fn = mockApi({ '/topups/offers?category_id=cat_pubgm_1': [topupOffers], '/topups/order': [{ body: {} }] });
      expect(await adapter.fulfil(req({ providerSku: TU, inputs: { email: 'a@b.c' }, maxUnitCost: 1 }), creds)).toMatchObject({ status: 'FAILED', errorCode: 'missing_input' });
      expect(await adapter.fulfil(req({ providerSku: TU, quantity: 2, inputs: { player_id: '1' } }), creds)).toMatchObject({ status: 'FAILED', errorCode: 'quantity_unsupported', retryable: false });
      expect(calls(fn, '/topups/order')).toHaveLength(0);
    });

    it('rejects an unparseable sku without any call', async () => {
      const fn = mockApi({});
      expect(await adapter.fulfil(req({ providerSku: 'PUBGM_UC_60' }), creds)).toMatchObject({ status: 'FAILED', errorCode: 'bad_sku', retryable: false });
      expect(fn).not.toHaveBeenCalled();
    });

    it('a timeout, 5xx or 409 after sending is unconfirmed (PENDING), never a failover', async () => {
      for (const reply of [new Error('ETIMEDOUT'), { status: 503, body: { ok: false, error: 'busy' } }, { status: 409, body: { ok: false, error: 'conflict' } }] as Reply[]) {
        mockApi({ '/giftcards/cards?category_id=gc_steam_1': [giftOffers()], '/giftcards/order': [reply] });
        const out = await adapter.fulfil(req(), creds);
        expect(out).toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-1', raw: { order_id: 'unconfirmed:idem-1' } });
      }
    });

    it('a 2xx without an order id is unconfirmed too (we cannot tell whether the balance was charged)', async () => {
      mockApi({ '/giftcards/cards?category_id=gc_steam_1': [giftOffers()], '/giftcards/order': [{ body: { ok: true } }] });
      expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-1' });
    });

    it('a 4xx refusal bought nothing: a failure carrying the supplier code', async () => {
      mockApi({ '/giftcards/cards?category_id=gc_steam_1': [giftOffers()], '/giftcards/order': [{ status: 403, body: { ok: false, error: 'Subscription inactive', code: 'subscription_inactive' } }] });
      expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'FAILED', errorCode: 'fazer_subscription_inactive', retryable: true });
    });

    it('a refused connection on the order never reached the supplier', async () => {
      mockApi({
        '/giftcards/cards?category_id=gc_steam_1': [giftOffers()],
        '/giftcards/order': [Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })],
      });
      expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'FAILED', errorCode: 'transport_error', retryable: true });
    });

    it('a replay with the same key returns the original order (the supplier dedupes by Idempotency-Key)', async () => {
      const fn = mockApi({
        '/giftcards/cards?category_id=gc_steam_1': [giftOffers()],
        '/giftcards/order': [new Error('ETIMEDOUT'), { body: { ok: true, order: { id: 'ord-5', kind: 'gift_card', status: 'completed', cards: ['X'] } } }],
      });
      expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-1' });
      expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'DELIVERED', providerRef: 'ord-5' });
      const keys = calls(fn, '/giftcards/order').map(([, o]) => (o as { headers: Record<string, string> }).headers['idempotency-key']);
      expect(keys).toEqual(['idem-1', 'idem-1']);
    });

    it('a completed gift card without codes is never DELIVERED', async () => {
      mockApi({ '/giftcards/cards?category_id=gc_steam_1': [giftOffers()], '/giftcards/order': [{ body: { ok: true, order: { id: 'ord-3', kind: 'gift_card', status: 'completed', cards: [] } } }] });
      expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'PENDING', providerRef: 'ord-3' });
    });

    it('a failed or refunded order is a definitive failure', async () => {
      mockApi({ '/giftcards/cards?category_id=gc_steam_1': [giftOffers()], '/giftcards/order': [{ body: { ok: true, order: { id: 'ord-4', status: 'failed', fail_reason: 'out of stock' } } }] });
      expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'FAILED', errorCode: 'supplier_failed', errorMessage: 'out of stock', retryable: false });
    });
  });

  describe('checkStatus', () => {
    it('GETs the order and maps a completed top-up to a delivery message', async () => {
      const fn = mockApi({ '/orders/ord-9002': [{ body: { ok: true, order: { id: 'ord-9002', kind: 'topup', status: 'completed' } } }] });
      expect(await adapter.checkStatus('ord-9002', creds)).toMatchObject({ status: 'DELIVERED', results: [{ resultType: 'message' }] });
      expect((fn.mock.calls[0] as unknown[])[0]).toBe(`${FAZERCARDS_API_URL}/orders/ord-9002`);
    });

    it('maps refund to FAILED and processing to PENDING', async () => {
      mockApi({ '/orders/ord-1': [{ body: { ok: true, order: { kind: 'gift_card', status: 'refund' } } }, { body: { ok: true, order: { kind: 'gift_card', status: 'processing' } } }] });
      expect(await adapter.checkStatus('ord-1', creds)).toMatchObject({ status: 'FAILED', errorCode: 'supplier_refund', retryable: false });
      expect(await adapter.checkStatus('ord-1', creds)).toMatchObject({ status: 'PENDING', providerRef: 'ord-1' });
    });

    it('a failed lookup or a foreign ref proves nothing: the order stays pending', async () => {
      mockApi({ '/orders/ord-1': [new Error('down')] });
      expect(await adapter.checkStatus('ord-1', creds)).toMatchObject({ status: 'PENDING', providerRef: 'ord-1' });
      expect(await adapter.checkStatus('O1', creds)).toMatchObject({ status: 'PENDING', providerRef: 'O1' });
    });
  });

  describe('quote', () => {
    it('returns the live unit price without ordering, and the definitive refusals', async () => {
      const fn = mockApi({ '/giftcards/cards?category_id=gc_steam_1': [giftOffers(), giftOffers({ stock: 0 }), giftOffers({ card_id: 'x' })] });
      expect(await adapter.quote(GC, creds)).toEqual({ ok: true, cost: 10.5, currency: 'USD' });
      expect(await adapter.quote(GC, creds)).toEqual({ ok: false, reason: 'out_of_stock' });
      expect(await adapter.quote(GC, creds)).toEqual({ ok: false, reason: 'not_found' });
      expect(fn.mock.calls.every(([, o]) => (o as { method: string }).method === 'GET')).toBe(true);
      expect(await adapter.quote('bad', creds)).toEqual({ ok: false, reason: 'mapping' });
    });

    it('a network error is not an answer about the offer', async () => {
      mockApi({ '/giftcards/cards?category_id=gc_steam_1': [{ status: 500, body: {} }] });
      expect(await adapter.quote(GC, creds)).toEqual({ ok: false, reason: 'error' });
    });
  });

  describe('getBalance / healthCheck', () => {
    it('reads the USD balance string', async () => {
      mockApi({ '/balance': [{ body: { ok: true, balance: '100.0000', currency: 'USD' } }] });
      expect(await adapter.getBalance(creds)).toEqual({ balance: 100, currency: 'USD' });
      expect(await adapter.healthCheck(creds)).toBe(true);
    });

    it('is unhealthy on a 401 or a body without a balance', async () => {
      mockApi({ '/balance': [{ status: 401, body: { ok: false, error: 'bad key' } }, { body: { ok: true } }] });
      expect(await adapter.healthCheck(creds)).toBe(false);
      await expect(adapter.getBalance(creds)).rejects.toThrow('without a balance');
    });
  });

  describe('searchCatalog', () => {
    it('follows the category cursor, filters by name and lists offers with linkable skus', async () => {
      mockApi({
        '/giftcards?limit=500': [{ body: { ok: true, items: [{ category_id: 'gc_steam_1', name: 'Steam USD' }], meta: { has_more: true, next_cursor: 'c2' } } }],
        '/giftcards?limit=500&cursor=c2': [{ body: { ok: true, items: [{ category_id: 'gc_psn', name: 'PSN US' }], meta: { has_more: false, next_cursor: null } } }],
        '/topups?limit=500': [{ body: { ok: true, items: [{ category_id: 'cat_pubgm_1', name: 'PUBG Mobile' }], meta: { has_more: false } } }],
        '/gamekeys?limit=500': [{ body: { ok: true, items: [], meta: { has_more: false } } }],
        '/giftcards/cards?category_id=gc_steam_1': [giftOffers()],
      });
      const res = await adapter.searchCatalog(creds, { search: 'steam' });
      expect(res.total).toBe(1);
      expect(res.offers).toEqual([expect.objectContaining({ sku: GC, productName: 'Steam USD', offerName: 'Steam — $10', price: 10.5, currency: 'USD', inStock: true, needsPlayerId: false })]);
    });
  });

  it('has no documented test product: testOrder sends nothing', async () => {
    const fn = mockApi({});
    expect(await adapter.testOrder()).toMatchObject({ status: 'FAILED', errorCode: 'test_unsupported' });
    expect(fn).not.toHaveBeenCalled();
  });
});
