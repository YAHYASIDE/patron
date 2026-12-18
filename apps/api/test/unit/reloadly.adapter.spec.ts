import { randomUUID } from 'crypto';
import { ReloadlyAdapter } from '../../src/modules/providers/adapters/reloadly.adapter';
import { FulfilRequest, ProviderCredentials } from '../../src/modules/providers/adapters/provider-adapter.interface';

const clientId = `cid-${randomUUID()}`;
const secret = `sec-${randomUUID()}`;
const creds = (over: Partial<ProviderCredentials> = {}): ProviderCredentials => ({
  baseUrl: 'https://topups.reloadly.com', apiKey: clientId, apiSecret: secret, timeoutMs: 5000, ...over,
});

const AUTH = 'auth.reloadly.com/oauth/token';
const API = 'topups.reloadly.com';

const req = (over: Partial<FulfilRequest> = {}): FulfilRequest => ({
  idempotencyKey: 'idem-1',
  providerSku: '651:100',
  quantity: 1,
  inputs: { phone: '+22222334455' },
  reference: 'item-1',
  maxUnitCost: 3,
  saleCeiling: 3.5,
  ...over,
});

type Resp = { ok: boolean; status: number; text: () => Promise<string> };
const resp = (body: unknown, status = 200): Resp => ({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });
const token = (t = 'tok-1', expires = 3600) => resp({ access_token: t, expires_in: expires, token_type: 'Bearer' });

// 100 أوقية بسعر 39.8 أوقية للدولار = 2.5126 دولار
const operator = (over: Record<string, unknown> = {}) => ({
  operatorId: 651, name: 'Mauritel', country: { isoName: 'MR' }, fx: { rate: 39.8, currencyCode: 'MRU' },
  supportsLocalAmounts: true, denominationType: 'RANGE', localMinAmount: 50, localMaxAmount: 5000, ...over,
});

/** يوجّه بحسب «المضيف + المسار»؛ لكل مسار طابور ردود (الأخير يتكرر). */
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
const headersOf = (fn: jest.Mock, route: string) => callsTo(fn, route).map(([, o]) => (o as { headers: Record<string, string> }).headers);

const timeout = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

describe('ReloadlyAdapter', () => {
  let adapter: ReloadlyAdapter;

  beforeEach(() => {
    adapter = new ReloadlyAdapter(); // ذاكرة رموز جديدة لكل اختبار
  });
  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
    jest.restoreAllMocks();
  });

  describe('المصادقة', () => {
    it('يطلب الرمز بالمعرّف والسري لخادم الشحن الحقيقي، ويرسله Bearer مع ترويسة Reloadly', async () => {
      const fn = mockApi({ [AUTH]: [token()], [`${API}/accounts/balance`]: [resp({ balance: 25.5, currencyCode: 'USD' })] });
      await expect(adapter.getBalance(creds())).resolves.toEqual({ balance: 25.5, currency: 'USD' });

      expect(bodiesOf(fn, AUTH)[0]).toEqual({
        client_id: clientId, client_secret: secret, grant_type: 'client_credentials', audience: 'https://topups.reloadly.com',
      });
      const h = headersOf(fn, `${API}/accounts/balance`)[0];
      expect(h.authorization).toBe('Bearer tok-1');
      expect(h.accept).toBe('application/com.reloadly.topups-v1+json');
    });

    it('وضع التجربة: الخادم التجريبي وجمهور الرمز نفسه', async () => {
      const fn = mockApi({ [AUTH]: [token()], ['topups-sandbox.reloadly.com/accounts/balance']: [resp({ balance: 1000, currencyCode: 'USD' })] });
      await adapter.getBalance(creds({ config: { sandbox: true } }));
      expect(bodiesOf(fn, AUTH)[0].audience).toBe('https://topups-sandbox.reloadly.com');
    });

    it('يحفظ الرمز في الذاكرة حتى قبيل انتهائه، ثم يطلب رمزًا جديدًا', async () => {
      const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
      const fn = mockApi({ [AUTH]: [token('tok-1', 3600), token('tok-2', 3600)], [`${API}/accounts/balance`]: [resp({ balance: 1, currencyCode: 'USD' })] });
      await adapter.getBalance(creds());
      await adapter.getBalance(creds());
      expect(callsTo(fn, AUTH)).toHaveLength(1);

      now.mockReturnValue(1_000_000 + 3600_000 - 30_000); // أقل من دقيقة على الانتهاء
      await adapter.getBalance(creds());
      expect(callsTo(fn, AUTH)).toHaveLength(2);
      expect(headersOf(fn, `${API}/accounts/balance`)[2].authorization).toBe('Bearer tok-2');
    });

    it('رد 401 يجدّد الرمز ويعيد الطلب مرة واحدة فقط', async () => {
      const fn = mockApi({
        [AUTH]: [token('old'), token('new')],
        [`${API}/accounts/balance`]: [resp({ errorCode: 'TOKEN_EXPIRED' }, 401), resp({ balance: 3, currencyCode: 'EUR' })],
      });
      await expect(adapter.getBalance(creds())).resolves.toEqual({ balance: 3, currency: 'EUR' });
      expect(callsTo(fn, AUTH)).toHaveLength(2);
      expect(headersOf(fn, `${API}/accounts/balance`).map((h) => h.authorization)).toEqual(['Bearer old', 'Bearer new']);
    });

    it('رفض المعرّف أو السري: خطأ 401 بلا أي سرّ في الرسالة أو الجسم، وفحص الصحة false', async () => {
      mockApi({ [AUTH]: [resp({ errorCode: 'INVALID_CREDENTIALS', message: 'bad', client_secret: secret }, 401)] });
      const err = await adapter.getBalance(creds()).catch((e) => e);
      expect(err).toMatchObject({ status: 401, maybeExecuted: false, body: { errorCode: 'INVALID_CREDENTIALS' } });
      expect(JSON.stringify({ m: err.message, b: err.body })).not.toContain(secret);
      await expect(adapter.healthCheck(creds())).resolves.toBe(false);
    });

    it('بلا مفتاح سري لا يُرسل أي طلب', async () => {
      const fn = mockApi({});
      await expect(adapter.healthCheck(creds({ apiSecret: undefined }))).resolves.toBe(false);
      expect(fn).not.toHaveBeenCalled();
    });
  });

  describe('الشراء', () => {
    const topupRoutes = (topup: Array<Resp | Error>, extra: Record<string, Array<Resp | Error>> = {}) => ({
      [AUTH]: [token()],
      [`${API}/operators/651`]: [resp(operator())],
      [`${API}/topups`]: topup,
      ...extra,
    });

    it('نجاح: يشحن بالقيمة المحلية والمفتاح customIdentifier والرقم المحلي، ويسلّم إيصالًا', async () => {
      const fn = mockApi(topupRoutes([resp({
        transactionId: 4421, status: 'SUCCESSFUL', operatorTransactionId: 'OP-9', customIdentifier: 'idem-1',
        deliveredAmount: 100, deliveredAmountCurrencyCode: 'MRU', balanceInfo: { cost: 2.51, currencyCode: 'USD' },
        recipientPhone: '22222334455', pinDetail: { code: '7788-1122', serial: 'SN-1' },
      })]));
      const out = await adapter.fulfil(req(), creds());

      expect(bodiesOf(fn, `${API}/topups`)[0]).toEqual({
        operatorId: 651, amount: 100, useLocalAmount: true, customIdentifier: 'idem-1',
        recipientPhone: { countryCode: 'MR', number: '22334455' },
      });
      expect(out).toMatchObject({
        status: 'DELIVERED', providerRef: '4421',
        results: [
          { resultType: 'receipt', value: expect.stringContaining('4421') },
          { resultType: 'code', value: '7788-1122' },
          { resultType: 'serial', value: 'SN-1' },
        ],
        raw: { order_id: '4421', status: 'SUCCESSFUL', unitPrice: 2.51, operatorTransactionId: 'OP-9' },
      });
      // الـPIN ورقم الهاتف والرمز والسري لا تدخل provider_calls
      const raw = JSON.stringify((out as { raw: unknown }).raw);
      for (const s of ['7788-1122', 'SN-1', '22334455', 'tok-1', secret]) expect(raw).not.toContain(s);
    });

    it('رقم محلي بلا مفتاح، ورقم بـ00، ورقم بـ222 بلا «+» تعطي الرقم المحلي نفسه', async () => {
      for (const phone of ['22334455', '0022222334455', '22222334455', '+222 22 33 44 55']) {
        const fn = mockApi(topupRoutes([resp({ transactionId: 1, status: 'SUCCESSFUL' })]));
        await adapter.fulfil(req({ inputs: { phone } }), creds());
        expect(bodiesOf(fn, `${API}/topups`)[0].recipientPhone).toEqual({ countryCode: 'MR', number: '22334455' });
      }
    });

    it('رقم من بلد آخر أو بلا رقم: رفض قبل أي شراء', async () => {
      let fn = mockApi(topupRoutes([resp({})]));
      await expect(adapter.fulfil(req({ inputs: { phone: '+22377001122' } }), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'invalid_phone', retryable: false });
      expect(callsTo(fn, `${API}/topups`)).toHaveLength(0);

      // بلا رقم: يُقرأ المشغّل فقط (هل هو رمز PIN؟) ولا شراء
      fn = mockApi(topupRoutes([resp({})]));
      await expect(adapter.fulfil(req({ inputs: {} }), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'missing_phone', retryable: false });
      expect(callsTo(fn, `${API}/topups`)).toHaveLength(0);
    });

    describe('قيم بعملة الحساب (`<operatorId>:usd:<amount>`) ورموز PIN', () => {
      const lebara = (over: Record<string, unknown> = {}) => ({
        operatorId: 502, name: 'Lebara France PIN', country: { isoName: 'FR' }, fx: { rate: 0.92, currencyCode: 'EUR' }, pin: true,
        supportsLocalAmounts: false, denominationType: 'FIXED', fixedAmounts: [10, 20], localFixedAmounts: [], senderCurrencyCode: 'USD', ...over,
      });
      const pinRoutes = (topup: Array<Resp | Error>, op = lebara()) => ({
        [AUTH]: [token()], [`${API}/operators/502`]: [resp(op)], [`${API}/topups`]: topup,
        [`${API}/countries/FR`]: [resp({ isoName: 'FR', callingCodes: ['+33'] })],
      });
      const pinReq = (over: Partial<FulfilRequest> = {}) => req({ providerSku: '502:usd:10', inputs: {}, maxUnitCost: 10.3, saleCeiling: 10.99, ...over });

      it('رمز PIN بلا رقم هاتف: useLocalAmount=false بالقيمة نفسها، بلا recipientPhone، ويسلّم الرمز', async () => {
        const fn = mockApi(pinRoutes([resp({ transactionId: 9001, status: 'SUCCESSFUL', pinDetail: { code: 'PIN-55', serial: 'S-1' } })]));
        const out = await adapter.fulfil(pinReq(), creds());
        expect(bodiesOf(fn, `${API}/topups`)[0]).toEqual({ operatorId: 502, amount: 10, useLocalAmount: false, customIdentifier: 'idem-1' });
        expect(out).toMatchObject({ status: 'DELIVERED', providerRef: '9001', results: expect.arrayContaining([{ resultType: 'code', value: 'PIN-55' }]) });
      });

      it('رمز PIN نجح بلا رمز في الرد: لا تسليم بإيصال وحده، بل «قيد الانتظار» بمرجع pin: ولا شراء ثانٍ', async () => {
        const fn = mockApi(pinRoutes([resp({ transactionId: 9002, status: 'SUCCESSFUL', pinDetail: null })]));
        await expect(adapter.fulfil(pinReq(), creds())).resolves.toMatchObject({
          status: 'PENDING', providerRef: 'pin:9002', raw: expect.objectContaining({ note: 'pin_without_code', order_id: 'pin:9002' }),
        });
        expect(callsTo(fn, `${API}/topups`)).toHaveLength(1);
        // قيد المعالجة: المرجع معلَّم كذلك
        mockApi(pinRoutes([resp({ transactionId: 9003, status: 'PROCESSING' })]));
        await expect(adapter.fulfil(pinReq(), creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'pin:9003', raw: expect.objectContaining({ order_id: 'pin:9003' }) });
      });

      it('السؤال عن عملية pin: يسلّم فقط حين يظهر الرمز', async () => {
        mockApi({ [AUTH]: [token()], [`${API}/topups/9002/status`]: [resp({ status: 'SUCCESSFUL', transaction: { transactionId: 9002 } })] });
        await expect(adapter.checkStatus('pin:9002', creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'pin:9002' });
        mockApi({
          [AUTH]: [token()],
          [`${API}/topups/9002/status`]: [resp({ status: 'SUCCESSFUL', transaction: { transactionId: 9002, pinDetail: { code: 'P-1' } } })],
        });
        await expect(adapter.checkStatus('pin:9002', creds())).resolves.toMatchObject({
          status: 'DELIVERED', providerRef: '9002', results: expect.arrayContaining([{ resultType: 'code', value: 'P-1' }]),
        });
      });

      it('عملية وُجدت بالبحث بعد مهلة، نجحت بلا رمز: يُسأل عن مشغّلها؛ مشغّل PIN لا يُسلَّم، وغيره يُسلَّم بالإيصال', async () => {
        const status = (operatorId: number) => resp({ status: 'SUCCESSFUL', transaction: { transactionId: 77, operatorId } });
        mockApi({ [AUTH]: [token()], [`${API}/topups/77/status`]: [status(502)], [`${API}/operators/502`]: [resp(lebara())] });
        await expect(adapter.checkStatus('77', creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'pin:77' });
        mockApi({ [AUTH]: [token()], [`${API}/topups/77/status`]: [status(503)], [`${API}/operators/503`]: [resp(lebara({ operatorId: 503, pin: false }))] });
        await expect(adapter.checkStatus('77', creds())).resolves.toMatchObject({ status: 'DELIVERED', providerRef: '77' });
        // تعذّرت قراءة المشغّل: يبقى قيد الانتظار
        mockApi({ [AUTH]: [token()], [`${API}/topups/77/status`]: [status(504)], [`${API}/operators/504`]: [timeout()] });
        await expect(adapter.checkStatus('77', creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: '77' });
      });

      it('قيمة بالدولار مع رقم: يُرسل الرقم المحلي كالعادة', async () => {
        const fn = mockApi(pinRoutes([resp({ transactionId: 1, status: 'SUCCESSFUL' })], lebara({ pin: false })));
        await adapter.fulfil(pinReq({ inputs: { phone: '+33612345678' } }), creds());
        expect(bodiesOf(fn, `${API}/topups`)[0]).toMatchObject({ useLocalAmount: false, amount: 10, recipientPhone: { countryCode: 'FR', number: '612345678' } });
      });

      it('غير PIN بلا رقم: missing_phone ولا شراء', async () => {
        const fn = mockApi(pinRoutes([resp({})], lebara({ pin: false })));
        await expect(adapter.fulfil(pinReq(), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'missing_phone' });
        expect(callsTo(fn, `${API}/topups`)).toHaveLength(0);
      });

      it('حدود السعر على القيمة بالدولار نفسها، وقيمة لا يعرضها المشغّل أو حساب بعملة أخرى: رفض بلا شراء', async () => {
        let fn = mockApi(pinRoutes([resp({})]));
        await expect(adapter.fulfil(pinReq({ saleCeiling: 9.5 }), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'below_sale_price' });
        await expect(adapter.fulfil(pinReq({ providerSku: '502:usd:30', maxUnitCost: 40, saleCeiling: 40 }), creds()))
          .resolves.toMatchObject({ status: 'FAILED', errorCode: 'bad_amount', retryable: false });
        expect(callsTo(fn, `${API}/topups`)).toHaveLength(0);
        fn = mockApi(pinRoutes([resp({})], lebara({ senderCurrencyCode: 'EUR' })));
        await expect(adapter.fulfil(pinReq(), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'bad_currency', retryable: false });
        expect(callsTo(fn, `${API}/topups`)).toHaveLength(0);
      });

      it('القيمة بالدولار مع رسم نسبي: التكلفة = القيمة + النسبة', async () => {
        const fn = mockApi(pinRoutes([resp({})], lebara({ fees: { internationalPercentage: 5 } })));
        await expect(adapter.fulfil(pinReq({ saleCeiling: 10.4 }), creds())).resolves.toMatchObject({ errorCode: 'below_sale_price', raw: { unitPrice: 10.5 } });
        expect(callsTo(fn, `${API}/topups`)).toHaveLength(0);
      });

      it('مدى بالدولار: القيمة داخل minAmount/maxAmount فقط', async () => {
        const range = lebara({ denominationType: 'RANGE', minAmount: 5, maxAmount: 15, fixedAmounts: [] });
        const fn = mockApi(pinRoutes([resp({ transactionId: 2, status: 'SUCCESSFUL' })], range));
        await expect(adapter.fulfil(pinReq({ providerSku: '502:usd:12', maxUnitCost: 12.4, saleCeiling: 13 }), creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'pin:2' });
        await expect(adapter.fulfil(pinReq({ providerSku: '502:usd:16', maxUnitCost: 17, saleCeiling: 18 }), creds())).resolves.toMatchObject({ errorCode: 'bad_amount' });
        expect(callsTo(fn, `${API}/topups`)).toHaveLength(1);
      });
    });

    it('PROCESSING: قيد الانتظار برقم العملية', async () => {
      mockApi(topupRoutes([resp({ transactionId: 98765, status: 'PROCESSING' })]));
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: '98765', raw: { order_id: '98765' } });
    });

    it('FAILED وREFUNDED: فشل نهائي', async () => {
      mockApi(topupRoutes([resp({ transactionId: 5, status: 'FAILED' })]));
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'supplier_failed', retryable: false });
      mockApi(topupRoutes([resp({ transactionId: 6, status: 'REFUNDED' })]));
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'supplier_refunded', retryable: false });
    });

    it('رفض 4xx من Reloadly (رقم غير صالح): فشل بلا شراء ولا تخمين', async () => {
      mockApi(topupRoutes([resp({ errorCode: 'INVALID_RECIPIENT_PHONE', message: 'Invalid phone' }, 400)]));
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'invalid_recipient_phone', retryable: false });
    });

    it('رصيد غير كافٍ: فشل قابل للتجربة عند مورّد آخر', async () => {
      mockApi(topupRoutes([resp({ errorCode: 'INSUFFICIENT_BALANCE', message: 'low' }, 400)]));
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'insufficient_balance', retryable: true });
    });

    describe('حدود السعر (سعر الصرف اللحظي)', () => {
      it('تكلفة فوق ما دفعه الزبون: below_sale_price ولا شراء', async () => {
        const fn = mockApi(topupRoutes([resp({})]));
        const out = await adapter.fulfil(req({ saleCeiling: 2.4, maxUnitCost: 5 }), creds());
        expect(out).toMatchObject({ status: 'FAILED', errorCode: 'below_sale_price', retryable: true });
        expect(callsTo(fn, `${API}/topups`)).toHaveLength(0);
      });

      it('تكلفة فوق التكلفة المتفق عليها: price_above_cost ولا شراء', async () => {
        const fn = mockApi(topupRoutes([resp({})], { [`${API}/operators/651`]: [resp(operator({ fx: { rate: 30 } }))] }));
        const out = await adapter.fulfil(req({ maxUnitCost: 3, saleCeiling: 10 }), creds()); // 100/30 = 3.34
        expect(out).toMatchObject({ status: 'FAILED', errorCode: 'price_above_cost', retryable: false });
        expect(callsTo(fn, `${API}/topups`)).toHaveLength(0);
      });

      it('رسوم Reloadly الدولية المعلنة تدخل التكلفة قبل حدّي السعر', async () => {
        // 100 ÷ 39.8 = 2.5126، ومعها رسم ثابت 1$ = 3.5126 فوق التكلفة المتفق عليها (3)
        const fn = mockApi(topupRoutes([resp({})], { [`${API}/operators/651`]: [resp(operator({ fees: { international: 1 } }))] }));
        await expect(adapter.fulfil(req({ maxUnitCost: 3, saleCeiling: 10 }), creds())).resolves.toMatchObject({
          status: 'FAILED', errorCode: 'price_above_cost', raw: { unitPrice: 3.5126 },
        });
        expect(callsTo(fn, `${API}/topups`)).toHaveLength(0);
      });

      it('سعر صرف غير صالح أو قيمة لا يقدّمها المشغّل: رفض قبل الشراء', async () => {
        mockApi(topupRoutes([resp({})], { [`${API}/operators/651`]: [resp(operator({ fx: { rate: 0 } }))] }));
        await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'bad_quote' });
        mockApi(topupRoutes([resp({})], { [`${API}/operators/651`]: [resp(operator({ denominationType: 'FIXED', localFixedAmounts: [200, 500] }))] }));
        await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'bad_amount', retryable: false });
      });
    });

    it('كمية أكثر من واحد أو SKU غير صالح: فشل غير قابل للتكرار دون أي طلب', async () => {
      const fn = mockApi({});
      await expect(adapter.fulfil(req({ quantity: 2 }), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'quantity_unsupported', retryable: false });
      await expect(adapter.fulfil(req({ providerSku: '651' }), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'bad_sku', retryable: false });
      expect(fn).not.toHaveBeenCalled();
    });

    it('مهلة عند الشراء: «غير مؤكد» بالمفتاح، لا فشل ولا مورّد آخر', async () => {
      mockApi(topupRoutes([timeout()]));
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({
        status: 'PENDING', providerRef: 'unconfirmed:idem-1', raw: { order_id: 'unconfirmed:idem-1' },
      });
    });

    it('5xx عند الشراء: «غير مؤكد» كذلك', async () => {
      mockApi(topupRoutes([resp({ message: 'oops' }, 502)]));
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-1' });
    });

    it('مهلة عند قراءة المشغّل أو الرمز: لم يُشترَ شيء، فشل قابل لإعادة المحاولة', async () => {
      mockApi(topupRoutes([resp({})], { [`${API}/operators/651`]: [timeout()] }));
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'transport_error', retryable: true });
      const fresh = new ReloadlyAdapter(); // بلا رمز محفوظ
      const fn = mockApi({ [AUTH]: [timeout()] });
      await expect(fresh.fulfil(req(), creds())).resolves.toMatchObject({ status: 'FAILED', retryable: true });
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('المعرّف مكرر: لا شراء ثانٍ، تُعاد نتيجة الطلب الأول من التقرير', async () => {
      const fn = mockApi(topupRoutes([resp({ errorCode: 'DUPLICATED_CUSTOM_IDENTIFIER', message: 'Duplicated' }, 400)], {
        [`${API}/topups/reports/transactions`]: [resp({ content: [{ transactionId: 777, customIdentifier: 'idem-1' }], totalElements: 1 })],
        [`${API}/topups/777/status`]: [resp({ status: 'SUCCESSFUL', transaction: { transactionId: 777, status: 'SUCCESSFUL' } })],
      }));
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'DELIVERED', providerRef: '777' });
      expect(callsTo(fn, `${API}/topups`)).toHaveLength(1);
    });

    it('المعرّف مكرر ولم يظهر بعد في التقرير: «غير مؤكد» لا فشل', async () => {
      mockApi(topupRoutes([resp({ message: 'customIdentifier already used' }, 409)], {
        [`${API}/topups/reports/transactions`]: [resp({ content: [], totalElements: 0 })],
      }));
      await expect(adapter.fulfil(req(), creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-1' });
    });
  });

  describe('السؤال عن الحالة', () => {
    it('checkStatus برقم العملية', async () => {
      const fn = mockApi({
        [AUTH]: [token()],
        [`${API}/topups/4421/status`]: [resp({ code: null, status: 'SUCCESSFUL', transaction: { transactionId: 4421, status: 'SUCCESSFUL' } })],
      });
      await expect(adapter.checkStatus('4421', creds())).resolves.toMatchObject({ status: 'DELIVERED', providerRef: '4421' });
      expect(callsTo(fn, `${API}/topups/4421/status`)[0][1]).toMatchObject({ method: 'GET' });
    });

    it('checkStatus: قيد المعالجة يبقى قيد الانتظار، وفشل السؤال لا يثبت شيئًا', async () => {
      mockApi({ [AUTH]: [token()], [`${API}/topups/9/status`]: [resp({ status: 'PROCESSING', transaction: { transactionId: 9 } })] });
      await expect(adapter.checkStatus('9', creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: '9' });
      mockApi({ [AUTH]: [token()], [`${API}/topups/9/status`]: [timeout()] });
      await expect(adapter.checkStatus('9', creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: '9', raw: { order_id: '9' } });
    });

    it('checkStatus لمرجع «غير مؤكد» يبحث بالمفتاح ولا يشتري', async () => {
      const fn = mockApi({
        [AUTH]: [token()],
        [`${API}/topups/reports/transactions`]: [resp({ content: [{ transactionId: 31, customIdentifier: 'idem-9' }], totalElements: 1 })],
        [`${API}/topups/31/status`]: [resp({ status: 'FAILED', transaction: { transactionId: 31 } })],
      });
      await expect(adapter.checkStatus('unconfirmed:idem-9', creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'supplier_failed' });
      const url = new URL(callsTo(fn, `${API}/topups/reports/transactions`)[0][0] as string);
      expect(Object.fromEntries(url.searchParams)).toEqual({ customIdentifier: 'idem-9', page: '1', size: '1' });
      expect(callsTo(fn, `${API}/topups`)).toHaveLength(0);
    });

    it('lookupByKey: تقرير فارغ صراحةً = «غير موجود» (قابل لإعادة المحاولة)، وغير واضح أو خطأ = قيد الانتظار', async () => {
      // لا شيء في تقريرَي الشحن والبطاقات معًا
      mockApi({
        [AUTH]: [token()], [`${API}/topups/reports/transactions`]: [resp({ content: [], totalElements: 0 })],
        ['giftcards.reloadly.com/reports/transactions']: [resp({ content: [], totalElements: 0 })],
      });
      await expect(adapter.lookupByKey('idem-2', creds())).resolves.toMatchObject({ status: 'FAILED', errorCode: 'order_not_found', retryable: true });

      // تقرير الشحن فارغ وتقرير البطاقات لا يجيب: لا يثبت شيئًا
      mockApi({ [AUTH]: [token()], [`${API}/topups/reports/transactions`]: [resp({ content: [], totalElements: 0 })] });
      await expect(adapter.lookupByKey('idem-2', creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-2' });

      mockApi({ [AUTH]: [token()], [`${API}/topups/reports/transactions`]: [resp({ unexpected: true })] });
      await expect(adapter.lookupByKey('idem-2', creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-2' });

      mockApi({ [AUTH]: [token()], [`${API}/topups/reports/transactions`]: [resp({}, 503)] });
      await expect(adapter.lookupByKey('idem-2', creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-2' });

      // صف شحن بلا مفتاح (تقرير تجاهل المرشِّح): لا يُقبل كأنه طلبنا، ولا يُسأل عن حالته
      const fn = mockApi({
        [AUTH]: [token()],
        [`${API}/topups/reports/transactions`]: [resp({ content: [{ transactionId: 777, status: 'SUCCESSFUL' }], totalElements: 1 })],
        ['giftcards.reloadly.com/reports/transactions']: [resp({}, 503)],
      });
      await expect(adapter.lookupByKey('idem-2', creds())).resolves.toMatchObject({ status: 'PENDING', providerRef: 'unconfirmed:idem-2' });
      expect(fn.mock.calls.some(([u]) => String(u).includes('/topups/777'))).toBe(false);
    });
  });
});

describe('ReloadlyAdapter.quote (مقارنة المورّدين، قراءة فقط)', () => {
  let adapter: ReloadlyAdapter;
  beforeEach(() => {
    adapter = new ReloadlyAdapter();
  });
  afterEach(() => {
    // @ts-expect-error test cleanup
    delete global.fetch;
  });

  it('القيمة المحلية ÷ سعر الصرف مع الرسوم، بالحساب نفسه الذي يسبق الشراء، ولا يشتري', async () => {
    const fn = mockApi({ [AUTH]: [token()], [`${API}/operators/651`]: [resp(operator({ fees: { international: 0.1, internationalPercentage: 0 } }))] });
    // 100 / 39.8 = 2.51256… + 0.1 → 2.6126
    await expect(adapter.quote('651:100', creds())).resolves.toEqual({ ok: true, cost: 2.6126, currency: 'USD' });
    expect(callsTo(fn, `${API}/topups`)).toHaveLength(0);
  });

  it('فئة بالدولار: القيمة نفسها', async () => {
    mockApi({ [AUTH]: [token()], [`${API}/operators/700`]: [resp(operator({ operatorId: 700, senderCurrencyCode: 'USD', denominationType: 'RANGE', minAmount: 1, maxAmount: 50 }))] });
    await expect(adapter.quote('700:usd:5', creds())).resolves.toEqual({ ok: true, cost: 5, currency: 'USD' });
  });

  it('فئة لا يقدّمها المشغّل أو مشغّل غير موجود: جواب نهائي not_found', async () => {
    mockApi({ [AUTH]: [token()], [`${API}/operators/651`]: [resp(operator({ localMaxAmount: 50 }))] });
    await expect(adapter.quote('651:100', creds())).resolves.toEqual({ ok: false, reason: 'not_found' });
    mockApi({ [AUTH]: [token()], [`${API}/operators/651`]: [resp({ errorCode: 'OPERATOR_NOT_FOUND' }, 404)] });
    await expect(adapter.quote('651:100', creds())).resolves.toEqual({ ok: false, reason: 'not_found' });
  });

  it('ربط لا يصلح للشراء (رمز غير مفهوم، عملة الحساب ليست الدولار، لا قيم محلية): mapping', async () => {
    await expect(adapter.quote('bad', creds())).resolves.toEqual({ ok: false, reason: 'mapping' });
    mockApi({ [AUTH]: [token()], [`${API}/operators/700`]: [resp(operator({ operatorId: 700, senderCurrencyCode: 'EUR' }))] });
    await expect(adapter.quote('700:usd:5', creds())).resolves.toEqual({ ok: false, reason: 'mapping' });
    mockApi({ [AUTH]: [token()], [`${API}/operators/651`]: [resp(operator({ supportsLocalAmounts: false }))] });
    await expect(adapter.quote('651:100', creds())).resolves.toEqual({ ok: false, reason: 'mapping' });
  });

  it('خطأ الشبكة أو سعر صرف غير صالح: error لا يمنع شيئًا', async () => {
    mockApi({ [AUTH]: [token()], [`${API}/operators/651`]: [resp({}, 502)] });
    await expect(adapter.quote('651:100', creds())).resolves.toEqual({ ok: false, reason: 'error' });
    mockApi({ [AUTH]: [token()], [`${API}/operators/651`]: [resp(operator({ fx: { rate: 0 } }))] });
    await expect(adapter.quote('651:100', creds())).resolves.toEqual({ ok: false, reason: 'error' });
  });
});
