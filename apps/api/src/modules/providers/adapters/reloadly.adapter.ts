import { Injectable } from '@nestjs/common';
import { BaseHttpAdapter, ProviderHttpError } from './base-http.adapter';
import {
  DeliveredResult, FulfilOutcome, FulfilRequest, ProviderAdapter, ProviderCredentials, SupplierQuote, UNCONFIRMED_REF_PREFIX,
} from './provider-adapter.interface';
import { giftCostFor, pageRows, type Paged, type RlGiftProduct } from '../reloadly-census';

/** خادم الشحن الحقيقي وخادم التجربة عند Reloadly؛ الرمز يُطلب لأحدهما بعينه (audience). */
export const RELOADLY_TOPUPS_URL = 'https://topups.reloadly.com';
export const RELOADLY_SANDBOX_URL = 'https://topups-sandbox.reloadly.com';
const AUTH_URL = 'https://auth.reloadly.com';

/**
 * خدمتا Reloadly: الشحن والبطاقات. لكل خدمة خادمها الحقيقي والتجريبي وترويسة Accept، ورمز منفصل
 * (audience مختلف). البطاقات تُقرأ للإحصاء والربط، وتُشترى برموز `gc:` بعد دفع الزبون فقط.
 */
export type ReloadlyService = 'topups' | 'giftcards';
const SERVICES: Record<ReloadlyService, { live: string; sandbox: string; accept: string }> = {
  topups: { live: RELOADLY_TOPUPS_URL, sandbox: RELOADLY_SANDBOX_URL, accept: 'application/com.reloadly.topups-v1+json' },
  giftcards: {
    live: 'https://giftcards.reloadly.com',
    sandbox: 'https://giftcards-sandbox.reloadly.com',
    accept: 'application/com.reloadly.giftcards-v1+json',
  },
};

/**
 * بادئة مرجع عملية رمز PIN نجحت عند Reloadly ولم يصلنا رمزها: تبقى «قيد الانتظار» (لا تسليم بإيصال وحده،
 * ولا شراء ثانٍ) ويُسأل عنها بالحالة حتى يظهر الرمز أو يحسمها الموظف.
 */
export const PIN_REF_PREFIX = 'pin:';

/**
 * بادئة رمز عرض بطاقة هدايا Reloadly (`gc:<productId>:<قيمة البطاقة>`) ومرجع طلبها
 * (`gc:<transactionId>` أو `gc:<transactionId>:q<الكمية>`).
 */
export const GIFT_PREFIX = 'gc:';

/** اسم المرسل في طلب البطاقة (لا يُرسل أي شيء عن الزبون). */
const GIFT_SENDER_NAME = 'Patron';

/** يُجدَّد الرمز قبل انتهائه بهذه المدة، فلا يصل طلب شراء برمز منتهٍ. */
const TOKEN_MARGIN_MS = 60_000;

/** مفاتيح حقل رقم الهاتف في مدخلات المنتج، الأول الموجود هو المعتمد. */
const PHONE_KEYS = ['phone', 'mobile', 'msisdn', 'phone_number'];

/**
 * مفتاح الاتصال الدولي وطول الرقم المحلي لبلدان نعرفها: يُنزع المفتاح من رقم كُتب بدون «+»
 * فقط حين يطابق الطول تمامًا (مثل 22222334455 في موريتانيا)، حتى لا يُقصّ رقم محلي يبدأ بالأرقام نفسها.
 */
const NATIONAL: Record<string, { cc: string; len: number }> = {
  MR: { cc: '222', len: 8 },
  ML: { cc: '223', len: 8 },
  SN: { cc: '221', len: 9 },
  NE: { cc: '227', len: 8 },
  DZ: { cc: '213', len: 9 },
  MA: { cc: '212', len: 9 },
};

interface Operator {
  operatorId?: number;
  id?: number;
  name?: string;
  country?: { isoName?: string };
  fx?: { rate?: number; currencyCode?: string };
  supportsLocalAmounts?: boolean;
  denominationType?: string;
  localFixedAmounts?: number[];
  localMinAmount?: number | null;
  localMaxAmount?: number | null;
  fixedAmounts?: number[];
  minAmount?: number | null;
  maxAmount?: number | null;
  pin?: boolean;
  senderCurrencyCode?: string;
  /** رسوم الشحن الدولي إن أعلنها Reloadly: ثابتة بعملة الحساب ونسبة مئوية. */
  fees?: { international?: number | null; internationalPercentage?: number | null } | null;
}

interface Topup {
  transactionId?: number | string;
  operatorId?: number | string;
  status?: string;
  customIdentifier?: string;
  operatorTransactionId?: string | null;
  requestedAmount?: number;
  deliveredAmount?: number;
  deliveredAmountCurrencyCode?: string;
  balanceInfo?: { cost?: number; currencyCode?: string } | null;
  pinDetail?: { serial?: string | null; code?: string | null; value?: string | null; info1?: string | null } | null;
}

/** طلب بطاقة هدايا كما يعيده Reloadly (الشراء أو تقرير العمليات). كل الحقول اختيارية. */
interface GiftOrder {
  transactionId?: number | string;
  status?: string;
  customIdentifier?: string;
  amount?: number;
  fee?: number;
  balanceInfo?: { cost?: number; currencyCode?: string } | null;
  product?: { productId?: number; quantity?: number; unitPrice?: number; currencyCode?: string } | null;
}

/** بطاقة مسلَّمة: الرقم والرمز السري (أحدهما قد يغيب بحسب العلامة). */
interface GiftCard {
  cardNumber?: string | number | null;
  pinCode?: string | number | null;
}

/** ما يُعرف عن البحث في تقرير خدمة واحدة: وُجدت العملية، أو لا شيء صراحةً، أو رد غير واضح. */
type Lookup = FulfilOutcome | 'none' | 'unclear';

interface TokenEntry {
  token: string;
  expiresAt: number;
}

/**
 * Reloadly Airtime (https://developers.reloadly.com/airtime): شحن رصيد الهاتف مباشرة إلى رقم الزبون.
 *
 * المصادقة OAuth2 (client credentials): المفتاح العام في `apiKey` والسري في `apiSecret`، يُطلب بهما
 * رمز مؤقت يُحفظ في الذاكرة حتى قبيل انتهائه، ويُجدَّد مرة واحدة عند رد 401.
 *
 * `providerSku` = `${operatorId}:${localAmount}`: قيمة الشحن بعملة المشغّل المحلية (مثل 100 أوقية)،
 * أو `${operatorId}:usd:${amount}`: قيمة بعملة الحساب (الدولار) لمشغّلين لا يعرضون قيمًا محلية
 * (باقات إنترنت ورموز كثيرة)، فتُرسل `useLocalAmount: false` والتكلفة هي القيمة نفسها.
 * مشغّلو الرموز (pin) لا يحتاجون رقم هاتف: الرمز يصل في نتيجة الطلب.
 *
 * بطاقات الهدايا: `providerSku` = `gc:${productId}:${قيمة البطاقة بعملتها}` (مثل gc:120:25 لبطاقة 25 دولارًا)،
 * تُشترى من giftcards.reloadly.com (انظر fulfilGift).
 *
 * قواعد المال:
 * - قبل الشراء يُقرأ سعر صرف المشغّل الآن، والتكلفة = القيمة المحلية ÷ السعر (بعملة حسابنا)،
 *   ولا شراء فوق ما دفعه الزبون (`below_sale_price`) ولا فوق التكلفة المتفق عليها (`price_above_cost`)؛
 * - مفتاح عدم التكرار يُرسل `customIdentifier`، فلا يقبل Reloadly طلبًا ثانيًا به؛
 * - مهلة أو 5xx عند الشراء = «غير مؤكد»، يُحسم بالبحث بالمفتاح نفسه ولا يُشترى مرة ثانية؛
 * - الرمز والمفتاح السري ورقم الهاتف والـPIN لا تدخل في سجلّ provider_calls.
 *
 * الإعداد (providers.extraConfig): `sandbox: true` لخادم التجربة.
 */
@Injectable()
export class ReloadlyAdapter extends BaseHttpAdapter implements ProviderAdapter {
  readonly code = 'reloadly';
  readonly quotesLivePrice = true;

  private readonly tokens = new Map<string, TokenEntry>();

  /** الخادم الذي يُطلب له الرمز: تحدده الخدمة ووضع التجربة فقط، فلا يُرسل الرمز إلى عنوان آخر. */
  private base(creds: ProviderCredentials, service: ReloadlyService = 'topups') {
    const s = SERVICES[service];
    return creds.config?.sandbox === true ? s.sandbox : s.live;
  }

  /** هل الحساب في وضع التجربة؟ (أسعار التجربة قد لا تكون حقيقية). */
  isSandbox(creds: ProviderCredentials) {
    return creds.config?.sandbox === true;
  }

  /**
   * رمز الوصول من الذاكرة أو من Reloadly. فشل هذا الطلب لا يشتري شيئًا أبدًا، فيُرمى خطأً
   * «لم يُنفَّذ» حتى لا يُفهم مهلةً بعد طلب شراء. جسم الرد لا يُحفظ (قد يحمل تفاصيل الحساب).
   */
  private async token(creds: ProviderCredentials, fresh = false, service: ReloadlyService = 'topups'): Promise<string> {
    const audience = this.base(creds, service);
    const key = `${audience}|${creds.apiKey}`;
    const cached = this.tokens.get(key);
    if (!fresh && cached && cached.expiresAt > Date.now()) return cached.token;
    if (!creds.apiSecret) throw new ProviderHttpError('Reloadly auth failed: client secret is missing', 401, null, false);
    try {
      const res = await this.request<{ access_token?: string; expires_in?: number }>(
        { ...creds, baseUrl: AUTH_URL },
        '/oauth/token',
        {
          body: { client_id: creds.apiKey, client_secret: creds.apiSecret, grant_type: 'client_credentials', audience },
          headers: { accept: 'application/json' },
        },
      );
      if (!res?.access_token) throw new ProviderHttpError('Reloadly token response without access_token', 200, null, false);
      const ttlMs = Math.max(0, Number(res.expires_in ?? 0) * 1000 - TOKEN_MARGIN_MS);
      this.tokens.set(key, { token: res.access_token, expiresAt: Date.now() + ttlMs });
      return res.access_token;
    } catch (err) {
      this.tokens.delete(key);
      const e = err as ProviderHttpError;
      const code = reloadlyCode(e?.body);
      throw new ProviderHttpError(
        `Reloadly auth failed: ${e?.message ?? 'unknown'}`,
        e?.status ?? null,
        code ? { errorCode: code } : null,
        e?.retryable ?? true,
        false,
      );
    }
  }

  /** طلب إلى خادم الشحن بالرمز؛ عند 401 يُجدَّد الرمز ويُعاد الطلب مرة واحدة (401 يعني أنه لم يُنفَّذ). */
  private async call<T>(
    creds: ProviderCredentials,
    path: string,
    init: { method?: string; body?: unknown } = {},
    service: ReloadlyService = 'topups',
  ): Promise<T> {
    const target = { ...creds, baseUrl: this.base(creds, service) };
    const accept = SERVICES[service].accept;
    const send = (token: string) =>
      this.request<T>(target, path, { method: init.method ?? 'GET', body: init.body, headers: { authorization: `Bearer ${token}`, accept } });
    try {
      return await send(await this.token(creds, false, service));
    } catch (err) {
      if (!(err instanceof ProviderHttpError) || err.status !== 401 || /auth failed/.test(err.message)) throw err;
      return send(await this.token(creds, true, service));
    }
  }

  /** طلب GET للقراءة فقط (كتالوج المشغّلين أو البطاقات)، بالرمز الخاص بالخدمة. لا يشتري شيئًا. */
  read<T>(creds: ProviderCredentials, service: ReloadlyService, path: string): Promise<T> {
    return this.call<T>(creds, path, { method: 'GET' }, service);
  }

  async fulfil(req: FulfilRequest, creds: ProviderCredentials): Promise<FulfilOutcome> {
    if (req.providerSku.trim().startsWith(GIFT_PREFIX)) return this.fulfilGift(req, creds);
    const sku = parseSku(req.providerSku);
    if (!sku) return fail('bad_sku', `Reloadly SKU must be "<operatorId>:<localAmount>" or "<operatorId>:usd:<amount>", got "${req.providerSku}"`, false);
    // شحن الرصيد قطعة واحدة لكل بند: الكمية الأكبر تُسلَّم يدويًا
    if (req.quantity !== 1) return fail('quantity_unsupported', 'Reloadly airtime is one top-up per item', false);
    const phoneInput = pick(req.inputs, PHONE_KEYS);

    // قراءة فقط: المشغّل وسعر صرفه الآن، ثم بلد الرقم ومفتاحه
    let op: Operator;
    try {
      op = await this.call<Operator>(creds, `/operators/${sku.operatorId}`);
    } catch (err) {
      return this.toTransportFailure(err);
    }
    const iso = op?.country?.isoName;
    if (!iso || !/^[A-Z]{2}$/.test(iso)) return fail('bad_operator', 'Reloadly operator has no country', false);
    // رقم الهاتف مطلوب لكل شحن إلا رموز PIN (الرمز يصل في النتيجة)
    if (!phoneInput && op.pin !== true) return fail('missing_phone', 'This top-up needs the customer phone number', false);
    const priced = costNow(op, sku);
    if (priced.status === 'FAILED') return priced;
    const cost = priced.cost;
    const tooDear = priceCheck(cost, req);
    if (tooDear) return tooDear;

    let number: string | null = null;
    if (phoneInput) {
      try {
        number = await this.nationalNumber(creds, phoneInput, iso);
      } catch (err) {
        return this.toTransportFailure(err);
      }
      if (!number) return fail('invalid_phone', 'The phone number does not match the operator country', false);
    }

    // الرمز قبل الشراء: فشله لم يشترِ شيئًا، فلا يصير «غير مؤكد»
    try {
      await this.token(creds);
    } catch (err) {
      return this.toTransportFailure(err);
    }

    let topup: Topup;
    try {
      topup = await this.call<Topup>(creds, '/topups', {
        method: 'POST',
        body: {
          operatorId: sku.operatorId,
          amount: sku.amount,
          useLocalAmount: sku.local,
          customIdentifier: req.idempotencyKey,
          ...(number && { recipientPhone: { countryCode: iso, number } }),
        },
      });
    } catch (err) {
      const e = err as ProviderHttpError;
      if (e?.status && e.status < 500 && e.status !== 429) {
        // المفتاح نفسه أُرسل من قبل: الشراء الأول موجود، فيُسأل عنه ولا يُشترى ثانيةً
        if (isDuplicate(e.body)) return this.guardPin(await this.afterDuplicate(req.idempotencyKey, creds), op.pin === true);
        const code = reloadlyCode(e.body);
        // رصيد الحساب لا يكفي: لم يُشترَ شيء، وقد يسلّمه مورّد آخر
        const retryable = code === 'INSUFFICIENT_BALANCE';
        return fail((code ?? `http_${e.status}`).toLowerCase(), e.message, retryable, { order_id: null, errorCode: code ?? null });
      }
      // مهلة أو 5xx بعد الإرسال: ربما شُحن الرقم، فلا شراء ثانٍ ويُبحث بالمفتاح لاحقًا (429 رفضٌ لم يُنفَّذ)
      return this.toSubmitFailure(err, req.idempotencyKey);
    }
    return this.guardPin(this.toOutcome(topup, req.idempotencyKey, cost), op.pin === true);
  }

  /**
   * تكلفة القطعة الآن بالدولار لمقارنة المورّدين: قراءة المشغّل وسعر صرفه فقط، بالحساب نفسه الذي
   * يسبق الشراء (`costNow`). فئة لا يقدّمها المشغّل أو مشغّل غير موجود جواب نهائي (`not_found`)؛ ربط
   * لا يصلح للشراء (رمز غير مفهوم، عملة الحساب ليست الدولار، مشغّل لا يقبل القيم المحلية) جواب نهائي
   * `mapping`؛ خطأ الشبكة أو سعر صرف غير صالح لا يثبت شيئًا (`error`). الكمية لا تُفحص هنا.
   */
  async quote(providerSku: string, creds: ProviderCredentials): Promise<SupplierQuote> {
    if (providerSku.trim().startsWith(GIFT_PREFIX)) return this.quoteGift(providerSku, creds);
    const sku = parseSku(providerSku);
    if (!sku) return { ok: false, reason: 'mapping' };
    let op: Operator;
    try {
      op = await this.call<Operator>(creds, `/operators/${sku.operatorId}`);
    } catch (err) {
      const e = err as ProviderHttpError;
      if (e?.status === 404) return { ok: false, reason: 'not_found' };
      return { ok: false, reason: /timed out/i.test(e?.message ?? '') ? 'timeout' : 'error' };
    }
    const priced = costNow(op, sku);
    if (priced.status === 'FAILED') {
      if (priced.retryable) return { ok: false, reason: 'error' };
      return { ok: false, reason: priced.errorCode === 'bad_amount' ? 'not_found' : 'mapping' };
    }
    // القيمة المحلية مقسومة على سعر صرف حساب غير دولاري ليست دولارًا: لا مقارنة بها
    if (sku.local && (op.senderCurrencyCode ?? 'USD').toUpperCase() !== 'USD') return { ok: false, reason: 'error' };
    return { ok: true, cost: priced.cost, currency: 'USD' };
  }

  // ─── بطاقات الهدايا (giftcards.reloadly.com) ───

  /**
   * شراء بطاقة هدايا: `gc:<productId>:<قيمة البطاقة>`. قبل الشراء يُقرأ المنتج الآن وتُحسب تكلفة البطاقة
   * بالصيغة نفسها التي في الإحصاء (المبلغ بعملة الحساب × (1 − الخصم%) + الرسوم)، ولا شراء فوق ما دفعه
   * الزبون أو التكلفة المتفق عليها (للقطعة الواحدة). الكمية ≥ 1 في طلب واحد.
   *
   * البطاقة لا تحمل أي بيانات من الزبون، فكل رفض صريح من Reloadly (رصيد لا يكفي، منتج متوقف، سعر
   * ارتفع…) لم يشترِ شيئًا ويُعاد قابلًا لإعادة المحاولة: يسلّمها المورّد التالي (GamesDrop). مهلة أو 5xx
   * بعد الإرسال = «غير مؤكد» يُحسم بالبحث بالمفتاح، ولا شراء ثانٍ أبدًا. النجاح لا يصير «مسلَّمًا» إلا
   * ومعه رموز البطاقات كلها؛ وإلا «قيد الانتظار» بمرجع gc:<رقم العملية> تُسأل عنه الرموز لاحقًا.
   */
  private async fulfilGift(req: FulfilRequest, creds: ProviderCredentials): Promise<FulfilOutcome> {
    const sku = parseGiftSku(req.providerSku);
    if (!sku) return fail('bad_sku', `Reloadly gift card SKU must be "gc:<productId>:<faceValue>", got "${req.providerSku}"`, true);
    if (!Number.isInteger(req.quantity) || req.quantity < 1) return fail('quantity_unsupported', 'Gift card quantity must be a whole number ≥ 1', false);

    // قراءة فقط: المنتج وسعره الآن
    let product: RlGiftProduct;
    try {
      product = await this.call<RlGiftProduct>(creds, `/products/${sku.productId}`, {}, 'giftcards');
    } catch (err) {
      if ((err as ProviderHttpError)?.status === 404) return fail('not_found', `Reloadly gift card product ${sku.productId} not found`, true);
      return this.toTransportFailure(err);
    }
    const priced = giftPrice(product, sku.face);
    if (priced.status === 'FAILED') return priced;
    const cost = priced.cost;
    const tooDear = priceCheck(cost, req, true);
    if (tooDear) return tooDear;

    // الرمز قبل الشراء: فشله لم يشترِ شيئًا، فلا يصير «غير مؤكد»
    try {
      await this.token(creds, false, 'giftcards');
    } catch (err) {
      return this.toTransportFailure(err);
    }

    const email = recipientEmailOf(creds.config);
    let order: GiftOrder;
    try {
      order = await this.call<GiftOrder>(creds, '/orders', {
        method: 'POST',
        body: {
          productId: sku.productId,
          quantity: req.quantity,
          unitPrice: sku.face,
          customIdentifier: req.idempotencyKey,
          senderName: GIFT_SENDER_NAME,
          // بريد المتجر فقط إن ضبطه المالك (لا يُرسل بريد الزبون أبدًا)
          ...(email && { recipientEmail: email }),
        },
      }, 'giftcards');
    } catch (err) {
      const e = err as ProviderHttpError;
      if (e?.status && e.status < 500 && e.status !== 429) {
        // المفتاح نفسه أُرسل من قبل: الشراء الأول موجود، فيُسأل عنه ولا يُشترى ثانيةً
        if (isDuplicate(e.body)) return this.afterDuplicate(req.idempotencyKey, creds);
        const code = reloadlyCode(e.body);
        // رفض صريح (منه INSUFFICIENT_BALANCE): لم يُشترَ شيء، وقد يسلّمها مورّد آخر
        return fail((code ?? `http_${e.status}`).toLowerCase(), e.message, true, { order_id: null, errorCode: code ?? null });
      }
      // مهلة أو 5xx بعد الإرسال: ربما اشتُريت البطاقة، فلا شراء ثانٍ ويُبحث بالمفتاح لاحقًا (429 رفضٌ لم يُنفَّذ)
      return this.toSubmitFailure(err, req.idempotencyKey);
    }
    return this.giftOutcome(order, req.quantity, creds, req.idempotencyKey, cost);
  }

  /** سعر بطاقة الآن للمقارنة (قراءة المنتج فقط). الكمية لا تُفحص: Reloadly لا يعلن مخزونًا. */
  private async quoteGift(providerSku: string, creds: ProviderCredentials): Promise<SupplierQuote> {
    const sku = parseGiftSku(providerSku);
    if (!sku) return { ok: false, reason: 'mapping' };
    let product: RlGiftProduct;
    try {
      product = await this.call<RlGiftProduct>(creds, `/products/${sku.productId}`, {}, 'giftcards');
    } catch (err) {
      const e = err as ProviderHttpError;
      if (e?.status === 404) return { ok: false, reason: 'not_found' };
      return { ok: false, reason: /timed out/i.test(e?.message ?? '') ? 'timeout' : 'error' };
    }
    const priced = giftPrice(product, sku.face);
    if (priced.status === 'FAILED') {
      if (priced.errorCode === 'unavailable') return { ok: false, reason: 'out_of_stock' };
      if (priced.errorCode === 'bad_amount') return { ok: false, reason: 'not_found' };
      return { ok: false, reason: 'mapping' };
    }
    return { ok: true, cost: priced.cost, currency: 'USD' };
  }

  /**
   * حالة طلب بطاقة بلغة المحرّك. ناجح + رموز كل البطاقات = تسليم؛ ناجح بلا رموز كافية أو قيد التنفيذ =
   * «قيد الانتظار» بمرجع gc:؛ فشل أو استرجاع عند Reloadly = لم يُشترَ شيء. `raw` بلا أي رمز.
   */
  private async giftOutcome(
    order: GiftOrder, quantity: number, creds: ProviderCredentials, idempotencyKey: string | null, estimatedCost?: number,
  ): Promise<FulfilOutcome> {
    const id = order?.transactionId != null && /^\d+$/.test(String(order.transactionId)) ? String(order.transactionId) : null;
    const ref = id ? giftRef(id, quantity) : idempotencyKey ? `${UNCONFIRMED_REF_PREFIX}${idempotencyKey}` : 'unknown';
    const charged = Number(order?.balanceInfo?.cost);
    const unitPrice = Number.isFinite(charged) && charged > 0 ? Math.round((charged / quantity) * 10_000) / 10_000 : estimatedCost;
    const raw = { order_id: ref, status: order?.status ?? null, kind: 'giftcard', quantity, ...(unitPrice !== undefined && { unitPrice }) };
    switch ((order?.status ?? '').toUpperCase()) {
      case 'SUCCESSFUL':
        if (!id) return { status: 'PENDING', providerRef: ref, raw };
        return this.giftCards(id, quantity, creds, raw);
      case 'FAILED':
      case 'REFUNDED':
        return fail(`supplier_${(order.status ?? 'failed').toLowerCase()}`, `Reloadly gift card order ${order.status}`, true, raw);
      default:
        // PENDING / PROCESSING أو حالة لا نعرفها: يُتابع بالسؤال الدوري، لا يُعاد الشراء
        return { status: 'PENDING', providerRef: ref, raw };
    }
  }

  /** رموز بطاقات عملية ناجحة: كلها أو «قيد الانتظار» (لا تسليم ناقص ولا تسليم بإيصال وحده). */
  private async giftCards(
    id: string, quantity: number, creds: ProviderCredentials, raw: Record<string, unknown>, statusUnknown = false,
  ): Promise<FulfilOutcome> {
    const ref = giftRef(id, quantity);
    let cards: GiftCard[];
    try {
      cards = pageRows(await this.call<GiftCard[] | Paged<GiftCard>>(creds, `/orders/transactions/${id}/cards`, {}, 'giftcards'));
    } catch (err) {
      return {
        status: 'PENDING',
        providerRef: ref,
        raw: {
          ...raw,
          order_id: ref,
          ...(statusUnknown && { lookupFailed: true }),
          note: `cards_not_ready: ${(err as Error)?.message ?? ''}`.slice(0, 200),
        },
      };
    }
    const usable = cards.filter((c) => clean(c?.cardNumber) || clean(c?.pinCode));
    if (usable.length < quantity) {
      return { status: 'PENDING', providerRef: ref, raw: { ...raw, order_id: ref, note: 'cards_not_ready', cards: usable.length } };
    }
    const results: DeliveredResult[] = [{ resultType: 'receipt', value: `رقم العملية لدى Reloadly: ${id}` }];
    for (const c of usable.slice(0, quantity)) {
      const number = clean(c.cardNumber);
      const pin = clean(c.pinCode);
      // رقم ورمز سري معًا: الرمز السري هو ما يُدخله الزبون والرقم تسلسلي؛ أحدهما وحده هو الكود
      if (number && pin) results.push({ resultType: 'serial', value: number }, { resultType: 'code', value: pin });
      else results.push({ resultType: 'code', value: (number ?? pin)! });
    }
    return { status: 'DELIVERED', providerRef: ref, results, raw: { ...raw, order_id: ref } };
  }

  /** عملية بطاقة قائمة: حالتها من تقرير العمليات ثم رموزها. تعذّر التقرير: الرموز وحدها تثبت النجاح. */
  private async giftStatus(providerRef: string, creds: ProviderCredentials): Promise<FulfilOutcome> {
    const ref = parseGiftRef(providerRef);
    if (!ref) return this.lookupFailed(providerRef, new Error('not a Reloadly gift card transaction'));
    let tx: GiftOrder | null = null;
    try {
      tx = await this.call<GiftOrder>(creds, `/reports/transactions/${ref.id}`, {}, 'giftcards');
    } catch {
      tx = null;
    }
    const raw = { order_id: providerRef, status: tx?.status ?? null, kind: 'giftcard', quantity: ref.quantity };
    if (tx?.status) return this.giftOutcome({ ...tx, transactionId: ref.id }, ref.quantity, creds, null);
    // لا حالة من التقرير: إن تعذّر سؤال الرموز أيضًا فهو تعذّر سؤال، لا ظهورٌ للطلب (lookupFailed يقرؤه المحرّك)
    return this.giftCards(ref.id, ref.quantity, creds, raw, true);
  }

  /** البحث بالمفتاح في تقرير عمليات البطاقات؛ لا يُقبل إلا صف يحمل مفتاحنا نفسه. */
  private async lookupGift(idempotencyKey: string, creds: ProviderCredentials): Promise<Lookup> {
    let res: Paged<GiftOrder>;
    try {
      res = await this.call(creds, `/reports/transactions?customIdentifier=${encodeURIComponent(idempotencyKey)}&page=1&size=1`, {}, 'giftcards');
    } catch {
      return 'unclear';
    }
    const rows = Array.isArray(res?.content) ? res.content : null;
    const row = rows?.find((r) => r?.transactionId != null && r.customIdentifier === idempotencyKey);
    if (row) return this.giftOutcome(row, Math.max(1, Math.floor(Number(row.product?.quantity)) || 1), creds, idempotencyKey);
    if (rows && rows.length === 0 && res.totalElements === 0) return 'none';
    return 'unclear';
  }

  /**
   * رمز PIN بلا رمز في الرد ليس تسليمًا: الزبون دفع ليستلم الرمز، والإيصال وحده لا يكفيه. نجاح بلا رمز
   * يصير «قيد الانتظار» بمرجع pin:<رقم العملية>، فيسأل المحرّك بالحالة لاحقًا ولا يشتري مرة ثانية أبدًا
   * (الفشل النهائي كان سيفتح باب الاسترجاع أو مورّد آخر رغم أن Reloadly نفّذ الشراء). ومرجع «قيد الانتظار»
   * لعملية رمز يُعلَّم بالبادئة نفسها كي يُطبَّق الشرط عند السؤال عنها.
   */
  private guardPin(outcome: FulfilOutcome, isPin: boolean): FulfilOutcome {
    if (!isPin) return outcome;
    if (outcome.status === 'DELIVERED' && !outcome.results.some((r) => r.resultType === 'code')) {
      // المرجع يُحفظ في raw.order_id أيضًا: منه يقرأ المحرّك ما يسأل عنه لاحقًا، فيبقى شرط الرمز قائمًا
      const ref = `${PIN_REF_PREFIX}${outcome.providerRef}`;
      return { status: 'PENDING', providerRef: ref, raw: { ...(outcome.raw as object), order_id: ref, note: 'pin_without_code' } };
    }
    if (outcome.status === 'PENDING' && /^\d+$/.test(outcome.providerRef)) {
      const ref = `${PIN_REF_PREFIX}${outcome.providerRef}`;
      return { ...outcome, providerRef: ref, raw: { ...(outcome.raw as object), order_id: ref } };
    }
    return outcome;
  }

  /** هل المشغّل مشغّل رموز PIN؟ (قراءة فقط، محفوظة في الذاكرة). null إن تعذّرت القراءة. */
  private readonly pinOps = new Map<string, boolean>();
  private async isPinOperator(operatorId: string, creds: ProviderCredentials): Promise<boolean | null> {
    const known = this.pinOps.get(operatorId);
    if (known !== undefined) return known;
    try {
      const op = await this.call<Operator>(creds, `/operators/${operatorId}`);
      const pin = op?.pin === true;
      this.pinOps.set(operatorId, pin);
      return pin;
    } catch {
      return null;
    }
  }

  /** رد «المعرّف مكرر»: نتيجة الطلب الأول، و«غير مؤكد» إن لم يظهر بعد في التقارير. */
  private async afterDuplicate(key: string, creds: ProviderCredentials): Promise<FulfilOutcome> {
    const found = await this.lookupByKey(key, creds);
    if (found.status === 'FAILED') {
      const ref = `${UNCONFIRMED_REF_PREFIX}${key}`;
      return { status: 'PENDING', providerRef: ref, raw: { order_id: ref, note: 'duplicate customIdentifier, not in reports yet' } };
    }
    return found;
  }

  async checkStatus(providerRef: string, creds: ProviderCredentials): Promise<FulfilOutcome> {
    if (providerRef.startsWith(UNCONFIRMED_REF_PREFIX)) {
      return this.lookupByKey(providerRef.slice(UNCONFIRMED_REF_PREFIX.length), creds);
    }
    if (providerRef.startsWith(GIFT_PREFIX)) return this.giftStatus(providerRef, creds);
    // عملية رمز PIN: لا تسليم إلا بالرمز
    const pinRef = providerRef.startsWith(PIN_REF_PREFIX);
    const id = pinRef ? providerRef.slice(PIN_REF_PREFIX.length) : providerRef;
    if (!/^\d+$/.test(id)) return this.lookupFailed(providerRef, new Error('not a Reloadly transaction id'));
    let tx: Topup;
    try {
      const res = await this.call<{ status?: string; transaction?: Topup }>(creds, `/topups/${id}/status`);
      tx = { ...(res?.transaction ?? {}), transactionId: res?.transaction?.transactionId ?? id };
      tx.status = res?.status ?? res?.transaction?.status;
    } catch (err) {
      return this.lookupFailed(providerRef, err);
    }
    const outcome = this.toOutcome(tx, null);
    if (pinRef) return this.guardPin(outcome, true);
    // نجاح بلا رمز لعملية لا نعرف نوعها (بحث بالمفتاح بعد مهلة): يُسأل عن مشغّلها، ورمز PIN بلا رمز لا يُسلَّم
    if (outcome.status === 'DELIVERED' && !outcome.results.some((r) => r.resultType === 'code') && tx.operatorId != null) {
      const pin = await this.isPinOperator(String(tx.operatorId), creds);
      if (pin === null) return { status: 'PENDING', providerRef, raw: outcome.raw };
      return this.guardPin(outcome, pin);
    }
    return outcome;
  }

  /**
   * السؤال بمفتاحنا (customIdentifier) في تقريرَي العمليات (الشحن ثم البطاقات)، بلا أي شراء. وُجدت عملية:
   * تُحسم بحالتها. لا شيء في التقريرين صراحةً: «غير موجود» قابل لإعادة المحاولة كما في GamesDrop، فيبقيه
   * المحرّك «غير مؤكد» حتى يحسمه الموظف (قد يتأخر ظهور العملية في التقرير). رد غير واضح: «قيد الانتظار».
   */
  async lookupByKey(idempotencyKey: string, creds: ProviderCredentials): Promise<FulfilOutcome> {
    const ref = `${UNCONFIRMED_REF_PREFIX}${idempotencyKey}`;
    const topup = await this.lookupTopup(idempotencyKey, creds);
    if (typeof topup !== 'string') return topup;
    const gift = await this.lookupGift(idempotencyKey, creds);
    if (typeof gift !== 'string') return gift;
    if (topup === 'none' && gift === 'none') {
      return fail('order_not_found', 'Reloadly has no top-up or gift card order with this customIdentifier', true, { order_id: ref });
    }
    return this.lookupFailed(ref, new Error('unclear Reloadly report response'));
  }

  /** البحث بالمفتاح في تقرير عمليات الشحن. */
  private async lookupTopup(idempotencyKey: string, creds: ProviderCredentials): Promise<Lookup> {
    let res: { content?: Topup[]; totalElements?: number };
    try {
      res = await this.call(creds, `/topups/reports/transactions?customIdentifier=${encodeURIComponent(idempotencyKey)}&page=1&size=1`);
    } catch {
      return 'unclear';
    }
    const rows = Array.isArray(res?.content) ? res.content : null;
    // يُقبل صف يحمل مفتاحنا حرفيًا فقط: صف بلا مفتاح قد يكون عملية أخرى (تقرير يتجاهل المرشِّح)، فيبقى
    // الأمر «غير واضح» ويحسمه الموظف، ولا يُقبل إيصال شحن على أنه طلب بطاقة
    const row = rows?.find((r) => r?.transactionId != null && r.customIdentifier === idempotencyKey);
    if (row) return this.checkStatus(String(row.transactionId), creds);
    if (rows?.some((r) => r?.transactionId != null && r.customIdentifier === undefined)) return 'unclear';
    if (rows && rows.length === 0 && res.totalElements === 0) return 'none';
    return 'unclear';
  }

  async getBalance(creds: ProviderCredentials) {
    const res = await this.call<{ balance?: number; currencyCode?: string }>(creds, '/accounts/balance');
    if (!res || !Number.isFinite(Number(res.balance))) {
      throw new ProviderHttpError('ReloadlyAdapter balance response without a balance', 200, null, false);
    }
    return { balance: Number(res.balance), currency: typeof res.currencyCode === 'string' ? res.currencyCode : 'USD' };
  }

  async healthCheck(creds: ProviderCredentials) {
    try {
      await this.getBalance(creds);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * الرقم المحلي للمستلم: يُنزع مفتاح البلد من رقم كُتب بـ«+» أو «00» (ويجب أن يطابق بلد المشغّل)،
   * أو من رقم بلا «+» يطابق طوله المعروف تمامًا. null إن لم يكن رقمًا صالحًا لهذا البلد.
   */
  private async nationalNumber(creds: ProviderCredentials, input: string, iso: string): Promise<string | null> {
    const trimmed = input.trim();
    const international = /^(\+|00)/.test(trimmed);
    let digits = trimmed.replace(/\D/g, '');
    if (trimmed.startsWith('00')) digits = digits.slice(2);
    const known = NATIONAL[iso];
    if (international) {
      const cc = known?.cc ?? (await this.callingCode(creds, iso));
      if (!cc || !digits.startsWith(cc)) return null;
      digits = digits.slice(cc.length);
    } else if (known && digits.length === known.cc.length + known.len && digits.startsWith(known.cc)) {
      digits = digits.slice(known.cc.length);
    }
    if (known && digits.length !== known.len) return null;
    return /^\d{4,15}$/.test(digits) ? digits : null;
  }

  /** مفتاح الاتصال لبلد لا نعرفه مسبقًا، من Reloadly (قراءة فقط). */
  private async callingCode(creds: ProviderCredentials, iso: string): Promise<string | null> {
    const res = await this.call<{ callingCodes?: string[] }>(creds, `/countries/${iso}`);
    const first = Array.isArray(res?.callingCodes) ? res.callingCodes.find((c) => typeof c === 'string') : undefined;
    const cc = first?.replace(/\D/g, '');
    return cc || null;
  }

  /**
   * حالة عملية Reloadly بلغة المحرّك. الـPIN والرقم التسلسلي يذهبان إلى نتائج الطلب المشفّرة فقط،
   * و`raw` (المحفوظ في provider_calls) يحمل المرجع والحالة والتكلفة دون أي بيانات شخصية.
   */
  private toOutcome(tx: Topup, idempotencyKey: string | null, estimatedCost?: number): FulfilOutcome {
    const id = tx?.transactionId != null ? String(tx.transactionId) : null;
    const ref = id ?? (idempotencyKey ? `${UNCONFIRMED_REF_PREFIX}${idempotencyKey}` : 'unknown');
    const charged = Number(tx?.balanceInfo?.cost);
    const unitPrice = Number.isFinite(charged) && charged > 0 ? charged : estimatedCost;
    const raw = {
      order_id: ref,
      status: tx?.status ?? null,
      ...(tx?.operatorTransactionId && { operatorTransactionId: String(tx.operatorTransactionId) }),
      ...(tx?.deliveredAmount !== undefined && { deliveredAmount: tx.deliveredAmount, deliveredCurrency: tx.deliveredAmountCurrencyCode ?? null }),
      ...(unitPrice !== undefined && { unitPrice }),
    };
    switch ((tx?.status ?? '').toUpperCase()) {
      case 'SUCCESSFUL': {
        if (!id) return { status: 'PENDING', providerRef: ref, raw };
        const receipt = `رقم العملية لدى Reloadly: ${id}${tx.operatorTransactionId ? ` — مرجع المشغّل: ${tx.operatorTransactionId}` : ''}`;
        const results: DeliveredResult[] = [{ resultType: 'receipt', value: receipt }];
        const pin = tx.pinDetail?.code ?? tx.pinDetail?.value;
        if (pin) results.push({ resultType: 'code', value: String(pin) });
        if (tx.pinDetail?.serial) results.push({ resultType: 'serial', value: String(tx.pinDetail.serial) });
        return { status: 'DELIVERED', providerRef: id, results, raw };
      }
      case 'FAILED':
      case 'REFUNDED':
        return fail(`supplier_${(tx.status ?? 'failed').toLowerCase()}`, `Reloadly top-up ${tx.status}`, false, raw);
      default:
        // PROCESSING / PENDING أو حالة لا نعرفها: يُتابع بالسؤال الدوري، لا يُعاد الشراء
        return { status: 'PENDING', providerRef: ref, raw };
    }
  }
}

function fail(errorCode: string, errorMessage: string, retryable: boolean, raw: unknown = null): FulfilOutcome {
  return { status: 'FAILED', errorCode, errorMessage, retryable, raw };
}

/**
 * الحدّان كما في GamesDrop: ما دفعه الزبون بلا هامش، والتكلفة المتفق عليها بهامش تقريب صغير.
 * `otherMayDeliver`: لا بيانات من الزبون في الطلب (بطاقة هدايا)، فسعر تجاوز التكلفة عند Reloadly لا يمنع
 * مورّدًا آخر أرخص: يُعاد الرفض قابلًا لإعادة المحاولة.
 */
function priceCheck(cost: number, req: FulfilRequest, otherMayDeliver = false): FulfilOutcome | null {
  const { maxUnitCost, saleCeiling } = req;
  if (saleCeiling !== undefined && cost > saleCeiling) {
    return fail('below_sale_price', `Supplier price ${cost} is above what the customer paid (${saleCeiling} per unit)`, true, { unitPrice: cost });
  }
  if (maxUnitCost !== undefined && maxUnitCost > 0 && cost > maxUnitCost * 1.005) {
    return fail('price_above_cost', `Supplier price ${cost} is above the agreed cost ${maxUnitCost}`, otherMayDeliver, { unitPrice: cost });
  }
  return null;
}

/**
 * تكلفة الفئة الآن بعملة الحساب مع الرسوم: القيمة المحلية ÷ سعر صرف المشغّل، أو القيمة نفسها لفئة بالدولار.
 * الحساب الوحيد للسعر، يستعمله الشراء (fulfil) والمقارنة (quote) فلا يختلفان.
 */
function costNow(
  op: Operator,
  sku: { amount: number; local: boolean },
): { status: 'OK'; cost: number } | Extract<FulfilOutcome, { status: 'FAILED' }> {
  const failed = (code: string, message: string, retryable: boolean) =>
    fail(code, message, retryable) as Extract<FulfilOutcome, { status: 'FAILED' }>;
  if (sku.local) {
    if (op.supportsLocalAmounts === false) return failed('local_amount_unsupported', 'This operator does not accept local amounts', false);
    if (!amountAllowed(op, sku.amount)) return failed('bad_amount', `Amount ${sku.amount} is not offered by this operator`, false);
    const rate = Number(op.fx?.rate);
    if (!Number.isFinite(rate) || rate <= 0) return failed('bad_quote', 'Reloadly returned no usable exchange rate', true);
    return { status: 'OK', cost: withFees(sku.amount / rate, op.fees) };
  }
  // قيمة بعملة الحساب: يجب أن يكون الحساب بالدولار (عملة تكلفتنا وأسعارنا)
  const sender = (op.senderCurrencyCode ?? 'USD').toUpperCase();
  if (sender !== 'USD') return failed('bad_currency', `Operator sender currency ${sender} is not USD`, false);
  if (!senderAmountAllowed(op, sku.amount)) return failed('bad_amount', `Amount ${sku.amount} USD is not offered by this operator`, false);
  return { status: 'OK', cost: withFees(sku.amount, op.fees) };
}

/** `<operatorId>:<قيمة محلية>` أو `<operatorId>:usd:<قيمة بعملة الحساب>`. */
function parseSku(sku: string): { operatorId: number; amount: number; local: boolean } | null {
  const m = /^(\d+):(usd:)?(\d+(?:\.\d+)?)$/i.exec(sku.trim());
  if (!m) return null;
  const operatorId = Number(m[1]);
  const amount = Number(m[3]);
  return operatorId > 0 && amount > 0 ? { operatorId, amount, local: !m[2] } : null;
}

/** قيمة بعملة الحساب ضمن ما يعرضه المشغّل: فئات ثابتة (fixedAmounts) أو مدى (minAmount/maxAmount). */
function senderAmountAllowed(op: Operator, amount: number) {
  if ((op.denominationType ?? '').toUpperCase() === 'FIXED') {
    return Array.isArray(op.fixedAmounts) && op.fixedAmounts.some((a) => Math.abs(Number(a) - amount) < 1e-9);
  }
  if (typeof op.minAmount === 'number' && amount < op.minAmount) return false;
  if (typeof op.maxAmount === 'number' && amount > op.maxAmount) return false;
  return true;
}

/** القيمة ضمن ما يقبله المشغّل محليًا: فئات ثابتة، أو مدى أدنى/أعلى. ما لا يذكره Reloadly لا يُرفض هنا. */
function amountAllowed(op: Operator, amount: number) {
  if ((op.denominationType ?? '').toUpperCase() === 'FIXED' && Array.isArray(op.localFixedAmounts) && op.localFixedAmounts.length) {
    return op.localFixedAmounts.some((a) => Math.abs(Number(a) - amount) < 1e-9);
  }
  if (typeof op.localMinAmount === 'number' && amount < op.localMinAmount) return false;
  if (typeof op.localMaxAmount === 'number' && amount > op.localMaxAmount) return false;
  return true;
}

function pick(inputs: Record<string, string>, keys: string[]) {
  for (const k of keys) {
    const v = inputs[k]?.trim();
    if (v) return v;
  }
  return undefined;
}

const round4 = (n: number) => Math.ceil(n * 10_000) / 10_000;

/** التكلفة مع رسوم Reloadly الدولية المعلنة للمشغّل (غيابها = صفر)، لأعلى بأربعة أرقام عشرية. */
function withFees(base: number, fees: Operator['fees']): number {
  const fixed = Number(fees?.international ?? 0);
  const pct = Number(fees?.internationalPercentage ?? 0);
  const total = base + (Number.isFinite(fixed) && fixed > 0 ? fixed : 0) + (Number.isFinite(pct) && pct > 0 ? (base * pct) / 100 : 0);
  return round4(Number(total.toPrecision(12)));
}

/** رمز خطأ Reloadly (`errorCode`) بحروف كبيرة، دون أي نص آخر من الرد. */
function reloadlyCode(body: unknown): string | undefined {
  const c = (body as { errorCode?: unknown } | null)?.errorCode;
  return typeof c === 'string' && /^[A-Za-z][A-Za-z0-9_]{1,60}$/.test(c) ? c.toUpperCase() : undefined;
}

/** رفض Reloadly لأن customIdentifier استُعمل من قبل (الصيغة غير موثّقة بدقة، فيُطابق الرمز أو النص). */
function isDuplicate(body: unknown): boolean {
  const code = reloadlyCode(body) ?? '';
  const message = String((body as { message?: unknown } | null)?.message ?? '');
  return /DUPLICATE/.test(code) || (/custom\s*identifier/i.test(message) && /duplicat|already|exist|unique|used/i.test(message));
}

/** `gc:<productId>:<قيمة البطاقة>`، ويُقبل بعدها وسم اختياري `~<وسم>` يميّز ربطين للعرض نفسه. */
export function parseGiftSku(sku: string): { productId: number; face: number } | null {
  const m = /^gc:(\d+):(\d+(?:\.\d+)?)(?:~[A-Za-z0-9-]{1,40})?$/.exec(sku.trim());
  if (!m) return null;
  const productId = Number(m[1]);
  const face = Number(m[2]);
  return productId > 0 && face > 0 ? { productId, face } : null;
}

/** رمز عرض البطاقة كما يُحفظ في product_providers.providerSku. */
export function giftSku(productId: number, face: number, tag?: string): string {
  return `${GIFT_PREFIX}${productId}:${Number(face.toFixed(2))}${tag ? `~${tag}` : ''}`;
}

/** مرجع عملية البطاقة: الكمية تُحفظ فيه حين تزيد على 1، فيُعرف عدد الرموز المنتظرة عند السؤال لاحقًا. */
function giftRef(id: string, quantity: number) {
  return `${GIFT_PREFIX}${id}${quantity > 1 ? `:q${quantity}` : ''}`;
}

function parseGiftRef(ref: string): { id: string; quantity: number } | null {
  const m = /^gc:(\d+)(?::q(\d+))?$/.exec(ref);
  return m ? { id: m[1], quantity: m[2] ? Math.max(1, Number(m[2])) : 1 } : null;
}

/** تكلفة البطاقة الآن بعملة الحساب، أو سبب رفض نهائي لهذا الربط (كله قابل لمورّد آخر). */
function giftPrice(p: RlGiftProduct, face: number): { status: 'OK'; cost: number } | Extract<FulfilOutcome, { status: 'FAILED' }> {
  const failed = (code: string, message: string) => fail(code, message, true) as Extract<FulfilOutcome, { status: 'FAILED' }>;
  const sender = (p?.senderCurrencyCode ?? 'USD').toUpperCase();
  if (sender !== 'USD') return failed('bad_currency', `Gift card sender currency ${sender} is not USD`);
  if (p?.status && p.status.toUpperCase() !== 'ACTIVE') return failed('unavailable', `Reloadly gift card product is ${p.status}`);
  const cost = giftCostFor(p, face);
  if (cost === null || !(cost > 0)) return failed('bad_amount', `Face value ${face} is not offered by this gift card product`);
  return { status: 'OK', cost };
}

/** بريد المتجر لاستلام البطاقة إن ضبطه المالك في إعداد المورّد (`giftRecipientEmail`)، وإلا لا يُرسل بريد. */
function recipientEmailOf(config: Record<string, unknown> | undefined): string | undefined {
  const v = config?.giftRecipientEmail;
  return typeof v === 'string' && /^[^\s@]{1,64}@[^\s@]{1,190}\.[A-Za-z]{2,}$/.test(v.trim()) ? v.trim() : undefined;
}

/** قيمة رمز من Reloadly نصًا بلا فراغات، أو undefined إن كانت فارغة. */
function clean(v: unknown): string | undefined {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  const s = String(v).trim();
  return s ? s : undefined;
}
