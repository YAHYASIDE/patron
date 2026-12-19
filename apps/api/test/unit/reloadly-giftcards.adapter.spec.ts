import { randomUUID } from 'crypto';
import { ReloadlyAdapter, giftSku, parseGiftSku } from '../../src/modules/providers/adapters/reloadly.adapter';
import { FulfilRequest, ProviderCredentials } from '../../src/modules/providers/adapters/provider-adapter.interface';

/** شراء بطاقات الهدايا من Reloadly (giftcards.reloadly.com) بفحص السعر الحي، ورموز البطاقات قبل التسليم. */

const clientId = `cid-${randomUUID()}`;
const secret = `sec-${randomUUID()}`;
const creds = (over: Partial<ProviderCredentials> = {}): ProviderCredentials => ({
  baseUrl: 'https://topups.reloadly.com', apiKey: clientId, apiSecret: secret, timeoutMs: 5000, ...over,
});

const AUTH = 'auth.reloadly.com/oauth/token';
const GC = 'giftcards.reloadly.com';
const TOPUPS = 'topups.reloadly.com';

const req = (over: Partial<FulfilRequest> = {}): FulfilRequest => ({
  idempotencyKey: 'idem-gc-1',
  providerSku: 'gc:120:25',
  quantity: 1,
  inputs: {},
  reference: 'item-1',
  maxUnitCost: 25.5,
  saleCeiling: 27,
  ...over,
});

type Resp = { ok: boolean; status: number; text: () => Promise<string> };
const resp = (body: unknown, status = 200): Resp => ({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });
const token = (t = 'tok-gc') => resp({ access_token: t, expires_in: 3600, token_type: 'Bearer' });

// بطاقة 25 دولارًا: 25 × (1 − 2%) + 0.5 = 25.0
const product = (over: Record<string, unknown> = {}) => ({
  productId: 120, productName: 'Steam US', senderCurrencyCode: 'USD', recipientCurrencyCode: 'USD', denominationType: 'FIXED',
  fixedRecipientDenominations: [10, 25], fixedSenderDenominations: [10, 25], discountPercentage: 2, senderFee: 0.5, senderFeePercentage: 0,
  country: { isoName: 'US' }, status: 'ACTIVE', ...over,
});
const order = (over: Record<string, unknown> = {}) => ({
  transactionId: 9001, status: 'SUCCESSFUL', customIdentifier: 'idem-gc-1', balanceInfo: { cost: 25, currencyCode: 'USD' },
  product: { productId: 120, quantity: 1, unitPrice: 25 }, ...over,
});

function mockApi(routes: Record<string, Array<Resp | Error>>) {
  const fn = jest.fn((url: string, ...init: unknown[]) => {
    void init;
    const u = new URL(url);
    const queue = routes[`${u.host}${u.pathname}`];
    if (!queue) throw new Error(`unexpected call ${u.host}${u.pathname}`);
    const next = queue.length > 1 ? queue.shift()! : queue[0];
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}
const callsTo = (fn: jest.Mock, route: string) =>
  fn.mock.calls.filter(([u]) => { const x = new URL(u as string); return `${x.host}${x.pathname}` === route; });
const bodiesOf = (fn: jest.Mock, route: string) => callsTo(fn, route).map(([, o]) => JSON.parse((o as { body: string }).body));
const timeout = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

describe('ReloadlyAdapter — بطاقات الهدايا', () => {
  let adapter: ReloadlyAdapter;
  beforeEach(() => {
    adapter = new ReloadlyAdapter();
  });
  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
    jest.restoreAllMocks();
  });

  it('رمز العرض: gc:<productId>:<القيمة> مع وسم اختياري', () => {
    expect(giftSku(120, 25)).toBe('gc:120:25');
    expect(giftSku(120, 12.5, 'abc123')).toBe('gc:120:12.5~abc123');
    expect(parseGiftSku('gc:120:25')).toEqual({ productId: 120, face: 25 });
    expect(parseGiftSku('gc:120:25~abc123')).toEqual({ productId: 120, face: 25 });
    expect(parseGiftSku('gc:0:25')).toBeNull();
    expect(parseGiftSku('gc:120')).toBeNull();
    expect(parseGiftSku('120:25')).toBeNull();
  });

  describe('الشراء', () => {
    it('نجاح مع الرمز: يقرأ السعر ثم يشتري بالمفتاح، ويسلّم الكود والإيصال (بلا بريد الزبون، والرمز ليس في raw)', async () => {
      const fn = mockApi({
        [AUTH]: [token()],
        [`${GC}/products/120`]: [resp(product())],
        [`${GC}/orders`]: [resp(order())],
        [`${GC}/orders/transactions/9001/cards`]: [resp([{ cardNumber: 'STEAM-AAAA-BBBB', pinCode: null }])],
      });
      const out = await adapter.fulfil(req({ inputs: { email: 'customer@example.com' } }), creds());

      expect(out).toMatchObject({ status: 'DELIVERED', providerRef: 'gc:9001' });
      expect(out.status === 'DELIVERED' && out.results).toEqual([
        { resultType: 'receipt', value: 'رقم العملية لدى Reloadly: 9001' },
        { resultType: 'code', value: 'STEAM-AAAA-BBBB' },
      ]);
      expect(JSON.stringify(out.status === 'DELIVERED' && out.raw)).not.toContain('STEAM-AAAA');
      expect((out as { raw: { unitPrice: number } }).raw.unitPrice).toBe(25);
      expect(bodiesOf(fn, `${GC}/orders`)).toEqual([
        { productId: 120, quantity: 1, unitPrice: 25, customIdentifier: 'idem-gc-1', senderName: 'Patron' },
      ]);
      expect(bodiesOf(fn, AUTH)[0].audience).toBe('https://giftcards.reloadly.com');
      const h = callsTo(fn, `${GC}/orders`)[0][1] as { headers: Record<string, string> };
      expect(h.headers.accept).toBe('application/com.reloadly.giftcards-v1+json');
    });

    it('بريد المتجر من الإعداد فقط (giftRecipientEmail)، وقيمة غير صالحة لا تُرسل', async () => {
      const fn = mockApi({
        [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())], [`${GC}/orders`]: [resp(order())],
        [`${GC}/orders/transactions/9001/cards`]: [resp([{ cardNumber: 'X1' }])],
      });
      await adapter.fulfil(req(), creds({ config: { giftRecipientEmail: 'cards@shop.example' } }));
      await adapter.fulfil(req(), creds({ config: { giftRecipientEmail: 'not an email' } }));
      const bodies = bodiesOf(fn, `${GC}/orders`);
      expect(bodies[0].recipientEmail).toBe('cards@shop.example');
      expect(bodies[1]).not.toHaveProperty('recipientEmail');
    });

    it('وضع التجربة: خادم البطاقات التجريبي', async () => {
      const fn = mockApi({
        [AUTH]: [token()], ['giftcards-sandbox.reloadly.com/products/120']: [resp(product())],
        ['giftcards-sandbox.reloadly.com/orders']: [resp(order())],
        ['giftcards-sandbox.reloadly.com/orders/transactions/9001/cards']: [resp([{ cardNumber: 'X1' }])],
      });
      await expect(adapter.fulfil(req(), creds({ config: { sandbox: true } }))).resolves.toMatchObject({ status: 'DELIVERED' });
      expect(bodiesOf(fn, AUTH)[0].audience).toBe('https://giftcards-sandbox.reloadly.com');
    });

    it('كمية 2: طلب واحد بالكمية، وحدود السعر للقطعة، ورقم + رمز سري لكل بطاقة', async () => {
      const fn = mockApi({
        [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())],
        [`${GC}/orders`]: [resp(order({ balanceInfo: { cost: 50 }, product: { quantity: 2 } }))],
        [`${GC}/orders/transactions/9001/cards`]: [resp([{ cardNumber: 'N1', pinCode: 'P1' }, { cardNumber: 'N2', pinCode: 'P2' }])],
      });
      const out = await adapter.fulfil(req({ quantity: 2 }), creds());
      expect(bodiesOf(fn, `${GC}/orders`)[0]).toMatchObject({ quantity: 2, unitPrice: 25 });
      expect(out).toMatchObject({ status: 'DELIVERED', providerRef: 'gc:9001:q2', raw: { unitPrice: 25, quantity: 2 } });
      expect(out.status === 'DELIVERED' && out.results.slice(1)).toEqual([
        { resultType: 'serial', value: 'N1' }, { resultType: 'code', value: 'P1' },
        { resultType: 'serial', value: 'N2' }, { resultType: 'code', value: 'P2' },
      ]);
    });

    it('نجح الطلب ولم تظهر الرموز بعد: «قيد الانتظار» بمرجع gc:، ثم يُسلَّم عند السؤال بلا شراء ثانٍ', async () => {
      const fn = mockApi({
        [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())], [`${GC}/orders`]: [resp(order())],
        [`${GC}/orders/transactions/9001/cards`]: [resp([]), resp([{ cardNumber: 'LATE-CODE' }])],
        [`${GC}/reports/transactions/9001`]: [resp(order())],
      });
      const first = await adapter.fulfil(req(), creds());
      expect(first).toEqual({ status: 'PENDING', providerRef: 'gc:9001', raw: expect.objectContaining({ order_id: 'gc:9001', note: 'cards_not_ready' }) });

      const later = await adapter.checkStatus('gc:9001', creds());
      expect(later).toMatchObject({ status: 'DELIVERED', providerRef: 'gc:9001' });
      expect(later.status === 'DELIVERED' && later.results).toContainEqual({ resultType: 'code', value: 'LATE-CODE' });
      expect(callsTo(fn, `${GC}/orders`)).toHaveLength(1);
    });

    it('كمية 2 وظهرت بطاقة واحدة: لا تسليم ناقص؛ السؤال اللاحق يعرف الكمية من المرجع', async () => {
      mockApi({
        [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())], [`${GC}/orders`]: [resp(order({ product: { quantity: 2 } }))],
        [`${GC}/orders/transactions/9001/cards`]: [resp([{ cardNumber: 'A' }]), resp([{ cardNumber: 'A' }, { cardNumber: 'B' }])],
        // تقرير العملية لا يجيب: الرموز وحدها تثبت النجاح
        [`${GC}/reports/transactions/9001`]: [resp({}, 503)],
      });
      await expect(adapter.fulfil(req({ quantity: 2 }), creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'gc:9001:q2' });
      const later = await adapter.checkStatus('gc:9001:q2', creds());
      expect(later.status === 'DELIVERED' && later.results.filter((r) => r.resultType === 'code').map((r) => r.value)).toEqual(['A', 'B']);
    });

    it('قراءة الرموز تفشل: قيد الانتظار لا فشل', async () => {
      mockApi({
        [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())], [`${GC}/orders`]: [resp(order())],
        [`${GC}/orders/transactions/9001/cards`]: [resp({}, 500)],
      });
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'gc:9001' });
    });

    it('PROCESSING: قيد الانتظار برقم العملية؛ FAILED عند Reloadly: لم يُشترَ شيء (قابل لمورّد آخر)', async () => {
      mockApi({ [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())], [`${GC}/orders`]: [resp(order({ status: 'PROCESSING' })), resp(order({ status: 'FAILED' }))] });
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'gc:9001' });
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'supplier_failed', retryable: true });
    });

    describe('حدود السعر (سعر المنتج الآن مع الخصم والرسوم)', () => {
      it('تكلفة فوق ما دفعه الزبون: below_sale_price ولا شراء', async () => {
        const fn = mockApi({ [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())] });
        await expect(adapter.fulfil(req({ saleCeiling: 24.99, maxUnitCost: 30 }), creds()))
          .resolves.toMatchObject({ status: 'FAILED', errorCode: 'below_sale_price', retryable: true, raw: { unitPrice: 25 } });
        expect(callsTo(fn, `${GC}/orders`)).toHaveLength(0);
      });

      it('تكلفة فوق التكلفة المتفق عليها: price_above_cost ولا شراء، وقابل لمورّد آخر (لا بيانات زبون)', async () => {
        const fn = mockApi({ [AUTH]: [token()], [`${GC}/products/120`]: [resp(product({ senderFee: 2 }))] });
        await expect(adapter.fulfil(req({ maxUnitCost: 25.5, saleCeiling: 40 }), creds()))
          .resolves.toMatchObject({ status: 'FAILED', errorCode: 'price_above_cost', retryable: true });
        expect(callsTo(fn, `${GC}/orders`)).toHaveLength(0);
      });

      it('نسبة الرسوم تدخل التكلفة: 25 × 0.98 + 0.5 + 25 × 4% = 26 > 25.5', async () => {
        mockApi({ [AUTH]: [token()], [`${GC}/products/120`]: [resp(product({ senderFeePercentage: 4 }))] });
        await expect(adapter.fulfil(req({ saleCeiling: 40 }), creds())).resolves.toMatchObject({ errorCode: 'price_above_cost', raw: { unitPrice: 26 } });
      });

      it('قيمة لا يعرضها المنتج، حساب بغير الدولار، منتج متوقف: رفض قبل الشراء', async () => {
        const fn = mockApi({
          [AUTH]: [token()],
          [`${GC}/products/120`]: [resp(product()), resp(product({ senderCurrencyCode: 'EUR' })), resp(product({ status: 'INACTIVE' }))],
        });
        await expect(adapter.fulfil(req({ providerSku: 'gc:120:30' }), creds())).resolves.toMatchObject({ errorCode: 'bad_amount', retryable: true });
        await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ errorCode: 'bad_currency' });
        await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ errorCode: 'unavailable' });
        expect(callsTo(fn, `${GC}/orders`)).toHaveLength(0);
      });

      it('مدى حر: القيمة × سعر التحويل داخل الحدين', async () => {
        const range = product({
          denominationType: 'RANGE', fixedRecipientDenominations: [], fixedSenderDenominations: [], minRecipientDenomination: 5,
          maxRecipientDenomination: 100, recipientCurrencyToSenderCurrencyExchangeRate: 1.1, discountPercentage: 0, senderFee: 0,
        });
        mockApi({ [AUTH]: [token()], [`${GC}/products/120`]: [resp(range)] });
        await expect(adapter.quote('gc:120:20', creds())).resolves.toEqual({ ok: true, cost: 22, currency: 'USD' });
        await expect(adapter.quote('gc:120:200', creds())).resolves.toEqual({ ok: false, reason: 'not_found' });
      });
    });

    it('رمز غير صالح أو كمية غير صحيحة: فشل دون أي طلب', async () => {
      const fn = mockApi({});
      await expect(adapter.fulfil(req({ providerSku: 'gc:abc:25' }), creds())).resolves.toMatchObject({ errorCode: 'bad_sku' });
      await expect(adapter.fulfil(req({ quantity: 0 }), creds())).resolves.toMatchObject({ errorCode: 'quantity_unsupported', retryable: false });
      expect(fn).not.toHaveBeenCalled();
    });

    it('منتج غير موجود (404): فشل قابل لمورّد آخر ولا شراء', async () => {
      mockApi({ [AUTH]: [token()], [`${GC}/products/120`]: [resp({ errorCode: 'PRODUCT_NOT_FOUND' }, 404)] });
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'not_found', retryable: true });
    });

    it('رصيد Reloadly لا يكفي: فشل قابل لإعادة المحاولة (يسلّم GamesDrop)', async () => {
      mockApi({
        [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())],
        [`${GC}/orders`]: [resp({ errorCode: 'INSUFFICIENT_BALANCE', message: 'Not enough balance' }, 400)],
      });
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({
        status: 'FAILED', errorCode: 'insufficient_balance', retryable: true, raw: { order_id: null, errorCode: 'INSUFFICIENT_BALANCE' },
      });
    });

    it('مهلة أو 5xx عند الشراء: «غير مؤكد» بالمفتاح، لا فشل ولا مورّد آخر', async () => {
      mockApi({ [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())], [`${GC}/orders`]: [timeout(), resp({}, 502)] });
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-gc-1' });
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-gc-1' });
    });

    it('المفتاح مكرر: لا شراء ثانٍ، تُعاد نتيجة الطلب الأول من تقرير البطاقات مع رموزه', async () => {
      const fn = mockApi({
        [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())],
        [`${GC}/orders`]: [resp({ errorCode: 'DUPLICATED_CUSTOM_IDENTIFIER', message: 'customIdentifier already used' }, 409)],
        [`${TOPUPS}/topups/reports/transactions`]: [resp({ content: [], totalElements: 0 })],
        [`${GC}/reports/transactions`]: [resp({ content: [order()], totalElements: 1 })],
        [`${GC}/orders/transactions/9001/cards`]: [resp([{ cardNumber: 'FIRST' }])],
      });
      const out = await adapter.fulfil(req(), creds());
      expect(out).toMatchObject({ status: 'DELIVERED', providerRef: 'gc:9001' });
      expect(callsTo(fn, `${GC}/orders`)).toHaveLength(1);
      expect(new URL(callsTo(fn, `${GC}/reports/transactions`)[0][0] as string).searchParams.get('customIdentifier')).toBe('idem-gc-1');
    });

    it('المفتاح مكرر ولم يظهر في التقرير بعد: «غير مؤكد»', async () => {
      mockApi({
        [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())],
        [`${GC}/orders`]: [resp({ errorCode: 'DUPLICATED_CUSTOM_IDENTIFIER' }, 409)],
        [`${TOPUPS}/topups/reports/transactions`]: [resp({ content: [], totalElements: 0 })],
        [`${GC}/reports/transactions`]: [resp({ content: [], totalElements: 0 })],
      });
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-gc-1' });
    });
  });

  describe('السؤال بعد مهلة (lookupByKey)', () => {
    it('يجد طلب البطاقة بالمفتاح ويحسمه؛ صف بمفتاح آخر لا يُقبل', async () => {
      mockApi({
        [AUTH]: [token()],
        [`${TOPUPS}/topups/reports/transactions`]: [resp({ content: [], totalElements: 0 })],
        [`${GC}/reports/transactions`]: [resp({ content: [order({ status: 'PROCESSING' })], totalElements: 1 }), resp({ content: [order({ customIdentifier: 'other' })], totalElements: 9 })],
      });
      await expect(adapter.lookupByKey('idem-gc-1', creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'gc:9001' });
      await expect(adapter.lookupByKey('idem-gc-1', creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-gc-1' });
    });

    it('checkStatus لعملية بطاقة فشلت عند Reloadly: فشل', async () => {
      mockApi({ [AUTH]: [token()], [`${GC}/reports/transactions/9001`]: [resp(order({ status: 'REFUNDED' }))] });
      await expect(adapter.checkStatus('gc:9001', creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'supplier_refunded' });
    });

    it('checkStatus: تعذّر التقرير والرموز معًا تعذّرُ سؤال (lookupFailed)، لا ظهورٌ للطلب', async () => {
      mockApi({ [AUTH]: [token()], [`${GC}/reports/transactions/9001`]: [resp({}, 503)], [`${GC}/orders/transactions/9001/cards`]: [resp({}, 500)] });
      await expect(adapter.checkStatus('gc:9001', creds())).resolves.toMatchObject({
        status: 'PENDING', providerRef: 'gc:9001', raw: expect.objectContaining({ lookupFailed: true }),
      });
    });

    it('checkStatus: الحالة معروفة من التقرير والرموز لم تُقرأ: الطلب موجود فعلًا (بلا lookupFailed)', async () => {
      mockApi({ [AUTH]: [token()], [`${GC}/reports/transactions/9001`]: [resp(order())], [`${GC}/orders/transactions/9001/cards`]: [resp({}, 500)] });
      const out = await adapter.checkStatus('gc:9001', creds());
      expect(out).toMatchObject({ status: 'PENDING', providerRef: 'gc:9001' });
      expect(out.raw).not.toHaveProperty('lookupFailed');
    });
  });

  describe('quote (مقارنة المورّدين، قراءة فقط)', () => {
    it('السعر بالصيغة نفسها التي قبل الشراء، ولا يشتري', async () => {
      const fn = mockApi({ [AUTH]: [token()], [`${GC}/products/120`]: [resp(product())] });
      await expect(adapter.quote('gc:120:25', creds())).resolves.toEqual({ ok: true, cost: 25, currency: 'USD' });
      expect(callsTo(fn, `${GC}/orders`)).toHaveLength(0);
    });

    it('أجوبة نهائية: غير موجود، متوقف، قيمة غير معروضة، ربط لا يصلح', async () => {
      mockApi({
        [AUTH]: [token()],
        [`${GC}/products/120`]: [resp({}, 404), resp(product({ status: 'INACTIVE' })), resp(product()), resp(product({ senderCurrencyCode: 'EUR' }))],
      });
      await expect(adapter.quote('gc:120:25', creds())).resolves.toEqual({ ok: false, reason: 'not_found' });
      await expect(adapter.quote('gc:120:25', creds())).resolves.toEqual({ ok: false, reason: 'out_of_stock' });
      await expect(adapter.quote('gc:120:99', creds())).resolves.toEqual({ ok: false, reason: 'not_found' });
      await expect(adapter.quote('gc:120:25', creds())).resolves.toEqual({ ok: false, reason: 'mapping' });
      await expect(adapter.quote('gc:x', creds())).resolves.toEqual({ ok: false, reason: 'mapping' });
    });

    it('خطأ شبكة أو مهلة: لا يثبت شيئًا', async () => {
      mockApi({ [AUTH]: [token()], [`${GC}/products/120`]: [resp({}, 500), timeout()] });
      await expect(adapter.quote('gc:120:25', creds())).resolves.toEqual({ ok: false, reason: 'error' });
      await expect(adapter.quote('gc:120:25', creds())).resolves.toEqual({ ok: false, reason: 'timeout' });
    });
  });
});
