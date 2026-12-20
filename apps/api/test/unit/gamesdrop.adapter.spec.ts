import { randomUUID } from 'crypto';
import { matchesVoucherCatalog, voucherApproved } from '../../src/modules/providers/prepaid-voucher-policy';
import { funded } from '../../src/modules/providers/supplier-balance';
import { GamesDropAdapter } from '../../src/modules/providers/adapters/gamesdrop.adapter';
import { FulfilRequest, ProviderCredentials } from '../../src/modules/providers/adapters/provider-adapter.interface';

const token = `shop-${randomUUID()}`;
const creds: ProviderCredentials = { baseUrl: 'https://partner.gamesdrop.test', apiKey: token, timeoutMs: 5000, config: { countryCode: 'MR' } };

const req = (over: Partial<FulfilRequest> = {}): FulfilRequest => ({
  idempotencyKey: 'idem-1',
  providerSku: '101',
  quantity: 1,
  inputs: { player_id: '5123456789' },
  reference: 'item-1',
  maxUnitCost: 1.0,
  ...over,
});

const resp = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });

const quote = (over: Record<string, unknown> = {}) => ({
  offerId: 101, price: 0.99, currency: 'USD', canFulfillQuantity: true, countryCompatibility: 'allowed',
  isReturnDataForCustomer: false, isRequiredGameUserId: true, isRequiredGameServerId: false, productOfferId: 77882, ...over,
});

/** Routes by path; each value is a queue of responses (last one repeats). */
function mockApi(routes: Record<string, Array<ReturnType<typeof resp> | Error>>) {
  const fn = jest.fn((url: string, ...init: unknown[]) => {
    void init;
    const path = new URL(url).pathname;
    const queue = routes[path];
    if (!queue) throw new Error(`unexpected call ${path}`);
    const next = queue.length > 1 ? queue.shift()! : queue[0];
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}
const bodyOf = (fn: jest.Mock, path: string) =>
  fn.mock.calls.filter(([u]) => new URL(u as string).pathname === path).map(([, o]) => JSON.parse((o as { body: string }).body));

describe('GamesDropAdapter', () => {
  const adapter = new GamesDropAdapter();

  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
  });

  it('direct top-up: quotes, validates the player, buys at the quoted price with our key as transactionId', async () => {
    const fn = mockApi({
      '/api/v1/offers/find-one': [resp(quote())],
      '/api/v1/offers/check-game-data': [resp({ status: 'VALID', gameUserLogin: 'P' })],
      '/api/v1/offers/create-order': [resp({ orderId: 555, transactionId: 'idem-1', status: 'COMPLETED', isReturnDataForCustomer: false })],
    });
    const out = await adapter.fulfil(req(), creds);

    expect(out).toMatchObject({ status: 'DELIVERED', providerRef: '555', results: [{ resultType: 'message' }], raw: { unitPrice: 0.99 } });
    const opts = (fn.mock.calls[0] as unknown[])[1] as { headers: Record<string, string> };
    expect(opts.headers.authorization).toBe(token); // raw shop token, no "Bearer"
    expect(bodyOf(fn, '/api/v1/offers/find-one')[0]).toEqual({ offerId: 101, quantity: 1, countryCode: 'MR' });
    expect(bodyOf(fn, '/api/v1/offers/create-order')[0]).toEqual({
      offerId: 101, price: 0.99, transactionId: 'idem-1', quantity: 1, countryCode: 'MR', productOfferId: 77882,
      customer: { gameUserId: '5123456789' },
    });
  });

  it.each([
    ['a Telegram @username (Stars, Premium)', { username: '@patron_shop' }, 'patron_shop'],
    ['a Bigo id', { bigo_id: '904417' }, '904417'],
  ])('delivers to %s: the shop field reaches GamesDrop as the account', async (_name, inputs, account) => {
    const fn = mockApi({
      '/api/v1/offers/find-one': [resp(quote())],
      '/api/v1/offers/check-game-data': [resp({ status: 'VALID' })],
      '/api/v1/offers/create-order': [resp({ orderId: 556, status: 'COMPLETED', isReturnDataForCustomer: false })],
    });
    expect(await adapter.fulfil(req({ inputs }), creds)).toMatchObject({ status: 'DELIVERED' });
    expect(bodyOf(fn, '/api/v1/offers/check-game-data')[0]).toMatchObject({ gameUserId: account });
    expect(bodyOf(fn, '/api/v1/offers/create-order')[0]).toMatchObject({ customer: { gameUserId: account } });
  });

  it('gift card: returns the key as an encrypted-later code, never in raw', async () => {
    const secret = `KEY-${randomUUID()}`;
    mockApi({
      '/api/v1/offers/find-one': [resp(quote({ isRequiredGameUserId: false, isReturnDataForCustomer: true }))],
      '/api/v1/offers/create-order': [resp({ orderId: 9, status: 'COMPLETED', isReturnDataForCustomer: true, key: secret })],
    });
    const out = await adapter.fulfil(req({ inputs: {} }), creds);
    expect(out).toMatchObject({ status: 'DELIVERED', results: [{ resultType: 'code', value: secret }] });
    expect(JSON.stringify(out.raw)).not.toContain(secret);
  });

  it('refuses to buy when the supplier price is above the agreed cost', async () => {
    const fn = mockApi({ '/api/v1/offers/find-one': [resp(quote({ price: 1.25 }))] });
    const out = await adapter.fulfil(req({ maxUnitCost: 1.0 }), creds);
    expect(out).toMatchObject({ status: 'FAILED', errorCode: 'price_above_cost', retryable: false });
    expect(bodyOf(fn, '/api/v1/offers/create-order')).toHaveLength(0);
  });

  it('never buys above what the customer paid: no rounding tolerance on the sale ceiling', async () => {
    // 10.03 يمرّ بهامش التقريب على التكلفة (10 × 1.005) لكنه فوق ما دفعه الزبون ناقص سنت (9.99)
    const fn = mockApi({ '/api/v1/offers/find-one': [resp(quote({ price: 10.03 }))] });
    const out = await adapter.fulfil(req({ maxUnitCost: 9.99, saleCeiling: 9.99 }), creds);
    expect(out).toMatchObject({ status: 'FAILED', errorCode: 'below_sale_price', retryable: true });
    expect(bodyOf(fn, '/api/v1/offers/create-order')).toHaveLength(0);
  });

  it('an invalid player id stops before any purchase', async () => {
    const fn = mockApi({
      '/api/v1/offers/find-one': [resp(quote())],
      '/api/v1/offers/check-game-data': [resp({ status: 'INVALID', message: 'bad id' })],
    });
    const out = await adapter.fulfil(req(), creds);
    expect(out).toMatchObject({ status: 'FAILED', errorCode: 'invalid_player', retryable: false });
    expect(bodyOf(fn, '/api/v1/offers/create-order')).toHaveLength(0);
  });

  it('a missing player id or a non-numeric sku fails without calling GamesDrop to buy', async () => {
    mockApi({ '/api/v1/offers/find-one': [resp(quote())] });
    expect(await adapter.fulfil(req({ inputs: {} }), creds)).toMatchObject({ errorCode: 'missing_player_id', retryable: false });
    expect(await adapter.fulfil(req({ providerSku: 'PUBG-60' }), creds)).toMatchObject({ errorCode: 'bad_sku', retryable: false });
  });

  it('blocked activation country and out of stock are refused', async () => {
    mockApi({ '/api/v1/offers/find-one': [resp(quote({ countryCompatibility: 'blocked' }))] });
    expect(await adapter.fulfil(req(), creds)).toMatchObject({ errorCode: 'country_blocked', retryable: false });
    mockApi({ '/api/v1/offers/find-one': [resp(quote({ canFulfillQuantity: false }))] });
    expect(await adapter.fulfil(req(), creds)).toMatchObject({ errorCode: 'out_of_stock', retryable: true });
  });

  it('a timeout on create-order never buys twice: PENDING by transactionId, then resolved by lookup', async () => {
    const fn = mockApi({
      '/api/v1/offers/find-one': [resp(quote())],
      '/api/v1/offers/check-game-data': [resp({ status: 'VALID' })],
      '/api/v1/offers/create-order': [new Error('socket hang up')],
      '/api/v1/offers/order-status': [resp({ orderId: 777, transactionId: 'idem-1', status: 'COMPLETED', isReturnDataForCustomer: false })],
    });
    const out = await adapter.fulfil(req(), creds);
    expect(out).toMatchObject({ status: 'PENDING', providerRef: 'tx:idem-1', raw: { order_id: 'tx:idem-1' } });
    expect(bodyOf(fn, '/api/v1/offers/create-order')).toHaveLength(1);

    const later = await adapter.checkStatus('tx:idem-1', creds);
    expect(bodyOf(fn, '/api/v1/offers/order-status')[0]).toEqual({ transactionId: 'idem-1' });
    expect(later).toMatchObject({ status: 'DELIVERED', providerRef: '777' });
  });

  it('SERVICE_UNAVAILABLE with HTTP 200 on create-order is an unknown outcome too', async () => {
    mockApi({
      '/api/v1/offers/find-one': [resp(quote({ isRequiredGameUserId: false }))],
      '/api/v1/offers/create-order': [resp({ error: 'SERVICE_UNAVAILABLE' })],
    });
    expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'PENDING', providerRef: 'tx:idem-1' });
  });

  it('a duplicate transaction returns the existing order instead of buying again', async () => {
    mockApi({
      '/api/v1/offers/find-one': [resp(quote({ isRequiredGameUserId: false }))],
      '/api/v1/offers/create-order': [resp({ error: { code: 'TRANSACTION_DUPLICATE' } }, 409)],
      '/api/v1/offers/order-status': [resp({ orderId: 42, status: 'PROCESSING' })],
    });
    expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'PENDING', providerRef: '42' });
  });

  it('WRONG_PRICE re-quotes once and still respects the cost cap', async () => {
    const fn = mockApi({
      '/api/v1/offers/find-one': [resp(quote({ isRequiredGameUserId: false })), resp(quote({ isRequiredGameUserId: false, price: 0.95 }))],
      '/api/v1/offers/create-order': [resp({ error: 'WRONG_PRICE' }), resp({ orderId: 8, status: 'COMPLETED' })],
    });
    expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'DELIVERED' });
    expect(bodyOf(fn, '/api/v1/offers/create-order').map((b) => b.price)).toEqual([0.99, 0.95]);

    mockApi({
      '/api/v1/offers/find-one': [resp(quote({ isRequiredGameUserId: false })), resp(quote({ isRequiredGameUserId: false, price: 3 }))],
      '/api/v1/offers/create-order': [resp({ error: 'WRONG_PRICE' })],
    });
    expect(await adapter.fulfil(req(), creds)).toMatchObject({ status: 'FAILED', errorCode: 'price_above_cost' });
  });

  it('looks an order up by our key with order-status only: no find-one, no price check, no create-order', async () => {
    const fn = mockApi({
      '/api/v1/offers/order-status': [resp({ orderId: 778, transactionId: 'idem-9', status: 'COMPLETED', isReturnDataForCustomer: false })],
    });
    expect(await adapter.lookupByKey('idem-9', creds)).toMatchObject({ status: 'DELIVERED', providerRef: '778' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(bodyOf(fn, '/api/v1/offers/order-status')[0]).toEqual({ transactionId: 'idem-9' });
  });

  it('maps canceled orders, still-processing orders and a missing key', async () => {
    mockApi({ '/api/v1/offers/order-status': [resp({ orderId: 1, status: 'CANCELED', failureReason: 'supplier out' })] });
    expect(await adapter.checkStatus('1', creds)).toMatchObject({ status: 'FAILED', retryable: false });
    mockApi({ '/api/v1/offers/order-status': [resp({ orderId: 1, status: 'SUBMITTED' })] });
    const running = await adapter.checkStatus('1', creds);
    expect(running).toMatchObject({ status: 'PENDING', providerRef: '1' });
    // جواب حقيقي عن الطلب: ليس «تعذّر السؤال»
    expect((running as { raw: { lookupFailed?: boolean } }).raw.lookupFailed).toBeUndefined();
    mockApi({ '/api/v1/offers/order-status': [resp({ orderId: 1, status: 'COMPLETED', isReturnDataForCustomer: true })] });
    expect(await adapter.checkStatus('1', creds)).toMatchObject({ status: 'PENDING' });
    mockApi({ '/api/v1/offers/order-status': [resp({ error: 'ORDER_NOT_FOUND' })] });
    expect(await adapter.checkStatus('tx:never', creds)).toMatchObject({ status: 'FAILED', errorCode: 'order_not_found' });
    mockApi({ '/api/v1/offers/order-status': [new Error('down')] });
    // تعذّر السؤال يُوسم فلا تعدّه المراقبة ظهورًا لطلب
    expect(await adapter.checkStatus('1', creds)).toMatchObject({ status: 'PENDING', raw: { lookupFailed: true } });
    mockApi({ '/api/v1/offers/order-status': [resp({ error: 'RATE_LIMIT' })] });
    expect(await adapter.checkStatus('1', creds)).toMatchObject({ status: 'PENDING', raw: { lookupFailed: true } });
  });

  it('balance and health check use GET /offers/balance', async () => {
    const fn = mockApi({ '/api/v1/offers/balance': [resp({ balance: 500.25, currency: { id: 3, code: 'USD' } })] });
    expect(await adapter.getBalance(creds)).toEqual({ balance: 500.25, currency: 'USD' });
    expect(await adapter.healthCheck(creds)).toBe(true);
    expect(((fn.mock.calls[0] as unknown[])[1] as { method: string }).method).toBe('GET');
    mockApi({ '/api/v1/offers/balance': [resp({ error: 'INVALID_TOKEN' }, 401)] });
    expect(await adapter.healthCheck(creds)).toBe(false);
  });

  it('a balance answer without a number (an error sent with HTTP 200) is a failure, not a NaN balance', async () => {
    mockApi({ '/api/v1/offers/balance': [resp({ error: 'INVALID_TOKEN' })] });
    await expect(adapter.getBalance(creds)).rejects.toMatchObject({ status: 200, body: { error: 'INVALID_TOKEN' } });
    expect(await adapter.healthCheck(creds)).toBe(false);
  });

  describe('quoteOffer: سعر العرض وتوفّره دون شراء', () => {
    it('reads one unit at the account country and never creates an order', async () => {
      const fn = mockApi({ '/api/v1/offers/find-one': [resp(quote({ price: 1.1 }))] });
      expect(await adapter.quoteOffer(creds, '101')).toEqual({ ok: true, price: 1.1, currency: 'USD' });
      expect(bodyOf(fn, '/api/v1/offers/find-one')[0]).toEqual({ offerId: 101, quantity: 1, countryCode: 'MR' });
      expect(fn.mock.calls.every(([u]) => !String(u).includes('create-order'))).toBe(true);
    });

    it('says why an offer cannot be sold', async () => {
      mockApi({ '/api/v1/offers/find-one': [resp({ error: 'OFFER_NOT_FOUND' }), resp(quote({ canFulfillQuantity: false })), resp(quote({ countryCompatibility: 'blocked' }))] });
      expect(await adapter.quoteOffer(creds, '101')).toEqual({ ok: false, reason: 'not_found' });
      expect(await adapter.quoteOffer(creds, '101')).toEqual({ ok: false, reason: 'out_of_stock' });
      expect(await adapter.quoteOffer(creds, '101')).toEqual({ ok: false, reason: 'blocked' });
    });

    it('a non-numeric offer id is not sent to the supplier', async () => {
      const fn = mockApi({});
      expect(await adapter.quoteOffer(creds, 'abc')).toEqual({ ok: false, reason: 'not_found' });
      expect(fn).not.toHaveBeenCalled();
    });
  });
});

describe('GamesDropAdapter.quote (مقارنة المورّدين، قراءة فقط)', () => {
  const adapter = new GamesDropAdapter();
  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
  });

  it('يعيد سعر القطعة بالدولار من find-one ولا يُنشئ طلبًا', async () => {
    const fn = mockApi({ '/api/v1/offers/find-one': [resp(quote({ price: 1.37 }))] });
    await expect(adapter.quote('101', creds)).resolves.toEqual({ ok: true, cost: 1.37, currency: 'USD' });
    expect(bodyOf(fn, '/api/v1/offers/find-one')[0]).toEqual({ offerId: 101, quantity: 1, countryCode: 'MR' });
    expect(fn.mock.calls.every(([u]) => !String(u).includes('create-order'))).toBe(true);
  });

  it('أجوبة نهائية: العرض غير موجود، نفد، محظور في البلد، رمز غير رقمي (ربط غير صالح)', async () => {
    mockApi({ '/api/v1/offers/find-one': [resp({ error: 'OFFER_NOT_FOUND' })] });
    await expect(adapter.quote('101', creds)).resolves.toEqual({ ok: false, reason: 'not_found' });
    mockApi({ '/api/v1/offers/find-one': [resp(quote({ canFulfillQuantity: false }))] });
    await expect(adapter.quote('101', creds)).resolves.toEqual({ ok: false, reason: 'out_of_stock' });
    mockApi({ '/api/v1/offers/find-one': [resp(quote({ countryCompatibility: 'blocked' }))] });
    await expect(adapter.quote('101', creds)).resolves.toEqual({ ok: false, reason: 'blocked' });
    await expect(adapter.quote('abc', creds)).resolves.toEqual({ ok: false, reason: 'mapping' });
  });

  it('يسأل بالكمية المطلوبة: مخزون لا يكفيها جواب نهائي out_of_stock', async () => {
    const fn = mockApi({ '/api/v1/offers/find-one': [resp(quote({ canFulfillQuantity: false }))] });
    await expect(adapter.quote('101', creds, 3)).resolves.toEqual({ ok: false, reason: 'out_of_stock' });
    expect(bodyOf(fn, '/api/v1/offers/find-one')[0]).toEqual({ offerId: 101, quantity: 3, countryCode: 'MR' });
  });

  it('خطأ لا يثبت شيئًا (رمز مجهول، 5xx، مهلة، عملة أخرى) يعود error/timeout ولا يُرمى', async () => {
    mockApi({ '/api/v1/offers/find-one': [resp({ error: 'UNAUTHORIZED' })] });
    await expect(adapter.quote('101', creds)).resolves.toEqual({ ok: false, reason: 'error' });
    mockApi({ '/api/v1/offers/find-one': [resp({}, 503)] });
    await expect(adapter.quote('101', creds)).resolves.toEqual({ ok: false, reason: 'error' });
    mockApi({ '/api/v1/offers/find-one': [Object.assign(new Error('aborted'), { name: 'AbortError' })] });
    await expect(adapter.quote('101', creds)).resolves.toEqual({ ok: false, reason: 'timeout' });
    mockApi({ '/api/v1/offers/find-one': [resp(quote({ currency: 'EUR' }))] });
    await expect(adapter.quote('101', creds)).resolves.toEqual({ ok: false, reason: 'error' });
  });
});

describe('Rewarble voucher purchase guards', () => {
  const adapter = new GamesDropAdapter();
  const approved: ProviderCredentials = { ...creds, config: { countryCode: 'MR', rewarbleMrApproval: {
    country: 'MR', merchantReference: 'test-merchant-authorization', issuerReference: 'test-issuer-confirmation',
  } } };
  const voucher = req({ providerSku: 'RWMC-101-USD-10', inputs: {} });
  const liveOffer = { offerGroupId: 101, productName: 'Rewarble MasterCard GLB', offerGroupName: 'Rewarble MasterCard $10 Gift Card',
    regionName: 'Global', countryCompatibility: 'allowed', inStock: true };
  const live = resp({ count: 1, rows: [liveOffer] });
  const validQuote = { isReturnDataForCustomer: true, isRequiredGameUserId: false, isRequiredGameServerId: false };
  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
  });
  it('refuses without documented approval before contacting the supplier', async () => {
    const fn = mockApi({});
    expect(await adapter.fulfil(voucher, creds)).toMatchObject({ status: 'FAILED', errorCode: 'voucher_ineligible' });
    expect(fn).not.toHaveBeenCalled();
  });
  it.each([
    { countryCompatibility: 'unverified' },
    { countryCompatibility: 'not_checked' },
    { countryCompatibility: undefined },
    { isReturnDataForCustomer: false },
    { isRequiredGameUserId: true },
    { canFulfillQuantity: undefined },
    { offerId: 102 },
  ])('refuses an ineligible quote %j without placing an order', async (bad) => {
    const fn = mockApi({ '/api/v1/offers/find-one': [resp(quote({ ...validQuote, ...bad }))] });
    expect(await adapter.fulfil(voucher, approved)).toMatchObject({ status: 'FAILED' });
    expect(fn.mock.calls.some(([u]) => String(u).includes('create-order'))).toBe(false);
  });
  it('refuses unknown currency on a live balance', async () => {
    const fn = mockApi({ '/api/v1/offers/find-one': [resp(quote(validQuote))], '/api/v1/offers/sync': [live], '/api/v1/offers/balance': [resp({ balance: 100 })] });
    expect(await adapter.fulfil(voucher, approved)).toMatchObject({ status: 'FAILED', errorCode: 'balance_short' });
    expect(fn.mock.calls.some(([u]) => String(u).includes('create-order'))).toBe(false);
  });
  it('blocks a supplier changing the face value without changing the price', async () => {
    const fn = mockApi({ '/api/v1/offers/find-one': [resp(quote(validQuote))],
      '/api/v1/offers/sync': [resp({ count: 1, rows: [{ ...liveOffer, offerGroupName: 'Rewarble MasterCard $5 Gift Card' }] })] });
    expect(await adapter.fulfil(voucher, approved)).toMatchObject({ status: 'FAILED', errorCode: 'voucher_ineligible' });
    expect(fn.mock.calls.some(([u]) => String(u).includes('create-order'))).toBe(false);
  });
  it('does not treat unknown balance or unsupported approval as sufficient', () => {
    expect(funded({ code: 'gamesdrop', balance: 100, balanceAt: null, balanceCurrency: null }, 1, Date.now(), true)).toBe(false);
    expect(voucherApproved({ ...approved.config, countryCode: 'ML' })).toBe(false);
    expect(matchesVoucherCatalog(voucher.providerSku, { sku: '101', productName: 'Rewarble MasterCard GLB',
      offerName: 'Rewarble MasterCard $10 Gift Card', countryCompatibility: 'allowed', region: 'Global', inStock: true, needsPlayerId: false, needsServer: false })).toBe(true);
  });
  it('does not treat a completed supplier reply without a code as delivery', async () => {
    mockApi({ '/api/v1/offers/find-one': [resp(quote(validQuote))],
      '/api/v1/offers/sync': [live],
      '/api/v1/offers/balance': [resp({ balance: 12, currency: { code: 'USD' } })],
      '/api/v1/offers/create-order': [resp({ orderId: 88, status: 'COMPLETED', isReturnDataForCustomer: false })],
      '/api/v1/offers/order-status': [resp({ orderId: 88, status: 'COMPLETED' }), resp({ orderId: 88, status: 'COMPLETED', key: 'TEST-VOUCHER' })],
    });
    expect(await adapter.fulfil(voucher, approved)).toMatchObject({ status: 'PENDING', providerRef: '88' });
    expect(await adapter.checkStatus('88', approved, true)).toMatchObject({ status: 'PENDING' });
    const out = await adapter.checkStatus('88', approved, true);
    expect(out).toMatchObject({ status: 'DELIVERED', results: [{ resultType: 'code', value: 'TEST-VOUCHER' }] });
    expect(JSON.stringify(out.raw)).not.toContain('TEST-VOUCHER');
  });
});
