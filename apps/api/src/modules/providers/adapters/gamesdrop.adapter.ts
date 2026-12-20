import { isVoucherSku, matchesVoucherCatalog, voucherApproved, voucherOfferId } from '../prepaid-voucher-policy';
import { Injectable } from '@nestjs/common';
import { BaseHttpAdapter, ProviderHttpError } from './base-http.adapter';
import {
  CatalogOffer, DeliveredResult, FulfilOutcome, FulfilRequest, ProviderAdapter, ProviderAdapterCatalog,
  ProviderCredentials, SupplierQuote,
} from './provider-adapter.interface';

/** GamesDrop's documented test offer: synthetic quote, no real stock. */
export const GAMESDROP_TEST_OFFER = 999;

/** Customer input keys our products use for a player / server id, first match wins. */
/**
 * The shop's input keys that carry the account GamesDrop delivers to: player ids, Bigo
 * ids and Telegram usernames (Stars and Premium go to an @username).
 */
const USER_ID_KEYS = ['player_id', 'user_id', 'uid', 'game_user_id', 'gameUserId', 'id', 'bigo_id', 'username'];
const SERVER_KEYS = ['server', 'zone_id', 'server_id', 'gameServerId'];

/** نتيجة فحص عرض واحد لدى المورّد دون شراء. */
export type OfferCheck =
  | { ok: true; price: number; currency: string }
  | { ok: false; reason: 'not_found' | 'out_of_stock' | 'blocked' };

/** Our providerRef for an order whose creation outcome is unknown: look it up by our transactionId. */
const TX_PREFIX = 'tx:';

interface Quote {
  offerId: number;
  price: number;
  currency: string;
  canFulfillQuantity?: boolean;
  countryCompatibility?: 'allowed' | 'blocked' | 'unverified' | 'not_checked';
  isReturnDataForCustomer?: boolean;
  isRequiredGameUserId?: boolean;
  isRequiredGameServerId?: boolean;
  productOfferId?: number;
  error?: unknown;
}

interface SyncRow {
  offerGroupId: number;
  /** منتج GamesDrop الذي تنتمي إليه الفئة (مثل «PUBG Mobile UC»). */
  productId?: number | string;
  productName?: string;
  offerGroupName?: string;
  price: number;
  currency?: string;
  inStock?: boolean;
  isRequiredGameUserId?: boolean;
  isRequiredGameServerId?: boolean;
  regionName?: string;
  regionCode?: string;
  countryCompatibility?: string;
  platformName?: string;
}

interface GdOrder {
  orderId?: number | string;
  transactionId?: string;
  status?: string;
  isReturnDataForCustomer?: boolean;
  key?: string;
  fulfillmentItems?: Array<{ key?: string; value?: string }>;
  failureCode?: string;
  failureReason?: string;
  error?: unknown;
}

/**
 * GamesDrop Partner API (https://gamesdrop.io/en/docs/partner-api), base URL
 * https://partner.gamesdrop.io, header `Authorization: <shop token>` (no
 * "Bearer"). One purchase is: find-one (live price) → check-game-data (direct
 * top-ups) → create-order with that price and our idempotency key as the
 * transactionId → order-status until COMPLETED / CANCELED.
 *
 * Money rules:
 * - never buy above `maxUnitCost` (the cost the owner set for this product);
 * - never create a second order after an unknown outcome: a timeout or
 *   SERVICE_UNAVAILABLE on create-order becomes PENDING with a `tx:` ref and
 *   is resolved by looking the same transactionId up;
 * - a player id the supplier rejects stops here (no purchase, no failover).
 *
 * Config (providers.extraConfig): `countryCode` (default MR) for activation
 * checks. Keys and codes are never logged.
 */
@Injectable()
export class GamesDropAdapter extends BaseHttpAdapter implements ProviderAdapter, ProviderAdapterCatalog {
  readonly code = 'gamesdrop';
  readonly quotesLivePrice = true;
  /**
   * order-status بـ transactionId يبحث في طلبات المتجر مباشرة، لكن طلبًا انقطع الاتصال أثناء إنشائه قد
   * يظهر متأخرًا. لذلك «غير موجود» لا يحرّر البند إلا بعد 15 دقيقة من الإرسال وثلاث إجابات متتالية
   * (كان يحرّره بعد أول إجابة، بعد 20 ثانية فقط).
   */
  readonly notFoundFinalAfterMs = 15 * 60_000;

  private headers(creds: ProviderCredentials) {
    return { authorization: creds.apiKey };
  }

  private country(creds: ProviderCredentials) {
    const c = creds.config?.countryCode;
    return typeof c === 'string' && /^[A-Z]{2}$/.test(c) ? c : 'MR';
  }

  /**
   * سعر العرض وتوفّره الآن لبلد الحساب (find-one لقطعة واحدة): قراءة فقط، لا تُنشئ طلبًا ولا تشتري.
   * خطأ الشبكة يُرمى كما هو، وما يرفضه المورّد يعود سببًا قصيرًا.
   */
  async quoteOffer(creds: ProviderCredentials, providerSku: string): Promise<OfferCheck> {
    if (isVoucherSku(providerSku) && !voucherApproved(creds.config)) return { ok: false, reason: 'blocked' };
    const offerId = voucherOfferId(providerSku);
    if (!Number.isInteger(offerId) || offerId <= 0) return { ok: false, reason: 'not_found' };
    const quote = await this.post<Quote>(creds, '/api/v1/offers/find-one', { offerId, quantity: 1, countryCode: this.country(creds) });
    const code = errorCode(quote);
    if (code) return { ok: false, reason: code === 'OFFER_NOT_FOUND' ? 'not_found' : 'out_of_stock' };
    if (quote.canFulfillQuantity === false) return { ok: false, reason: 'out_of_stock' };
    if (quote.countryCompatibility === 'blocked' || (isVoucherSku(providerSku) && !this.validVoucherQuote(quote, offerId))) return { ok: false, reason: 'blocked' };
    if (isVoucherSku(providerSku) && !(await this.voucherIdentityLive(creds, providerSku))) return { ok: false, reason: 'blocked' };
    const price = Number(quote.price);
    if (!Number.isFinite(price) || price <= 0) return { ok: false, reason: 'out_of_stock' };
    return { ok: true, price, currency: quote.currency ?? 'USD' };
  }

  /**
   * سعر القطعة الآن بالدولار لمقارنة المورّدين (find-one بالكمية المطلوبة، قراءة فقط؛ canFulfillQuantity
   * يقول هل يكفي المخزون). لا يُعدّ جوابًا
   * نهائيًا إلا «العرض غير موجود» و«نفد» و«محظور في البلد»؛ أي رمز خطأ آخر (مصادقة، ازدحام…)
   * أو عملة غير الدولار لا يثبت شيئًا فيعود `error`، حتى لا يُرفض طلب زبون بسبب عطل عندنا.
   */
  async quote(providerSku: string, creds: ProviderCredentials, quantity = 1): Promise<SupplierQuote> {
    const strict = isVoucherSku(providerSku);
    if (strict && !voucherApproved(creds.config)) return { ok: false, reason: 'blocked' };
    const offerId = voucherOfferId(providerSku);
    if (!Number.isInteger(offerId) || offerId <= 0) return { ok: false, reason: 'mapping' };
    const qty = Number.isInteger(quantity) && quantity > 0 ? quantity : 1;
    let quote: Quote;
    try {
      quote = await this.post<Quote>(creds, '/api/v1/offers/find-one', { offerId, quantity: qty, countryCode: this.country(creds) });
    } catch (err) {
      return { ok: false, reason: /timed out/i.test((err as Error)?.message ?? '') ? 'timeout' : 'error' };
    }
    const code = errorCode(quote);
    if (code === 'OFFER_NOT_FOUND') return { ok: false, reason: 'not_found' };
    if (code) return { ok: false, reason: 'error' };
    if (quote.canFulfillQuantity === false) return { ok: false, reason: 'out_of_stock' };
    if (quote.countryCompatibility === 'blocked' || (strict && !this.validVoucherQuote(quote, offerId))) return { ok: false, reason: 'blocked' };
    const price = Number(quote.price);
    if (!Number.isFinite(price) || price <= 0) return { ok: false, reason: 'error' };
    if ((quote.currency ?? 'USD').toUpperCase() !== 'USD') return { ok: false, reason: 'error' };
    if (strict && !(await this.voucherIdentityLive(creds, providerSku))) return { ok: false, reason: 'blocked' };
    if (strict && !(await this.voucherBalance(creds, price * qty))) return { ok: false, reason: 'out_of_stock' };
    return { ok: true, cost: price, currency: 'USD' };
  }

  async fulfil(req: FulfilRequest, creds: ProviderCredentials): Promise<FulfilOutcome> {
    const strict = isVoucherSku(req.providerSku);
    if (strict && (!voucherApproved(creds.config) || req.quantity !== 1 || Object.keys(req.inputs).length)) {
      return fail('voucher_ineligible', 'عرض القسيمة لا يطابق شروط البيع المعتمدة', false);
    }
    const offerId = voucherOfferId(req.providerSku);
    if (!Number.isInteger(offerId) || offerId <= 0) {
      return fail('bad_sku', `GamesDrop offer id must be a number, got "${req.providerSku}"`, false);
    }
    const countryCode = this.country(creds);

    let quote: Quote;
    try {
      quote = await this.post<Quote>(creds, '/api/v1/offers/find-one', { offerId, quantity: req.quantity, countryCode });
    } catch (err) {
      return this.toTransportFailure(err);
    }
    const quoteError = errorCode(quote);
    if (quoteError) return fail(quoteError.toLowerCase(), 'find-one refused the offer', quoteError !== 'OFFER_NOT_FOUND', quote);
    if (quote.canFulfillQuantity === false) return fail('out_of_stock', 'Not enough stock at GamesDrop', true, quote);
    if (quote.countryCompatibility === 'blocked') {
      return fail('country_blocked', `This offer cannot be activated in ${countryCode}`, false, quote);
    }
    if (strict && !this.validVoucherQuote(quote, offerId)) return fail('voucher_ineligible', 'أهلية القسيمة أو تسليم الكود غير مؤكدة', false);
    const tooDear = this.priceCheck(quote.price, req, quote);
    if (tooDear) return tooDear;
    if (strict && !(await this.voucherIdentityLive(creds, req.providerSku))) return fail('voucher_ineligible', 'تغيّرت هوية القسيمة أو قيمتها أو تعذّر التحقق منها', false);
    if (strict && !(await this.voucherBalance(creds, quote.price * req.quantity))) return fail('balance_short', 'رصيد القسيمة غير مؤكد أو غير كافٍ', true);

    const customer: Record<string, string> = {};
    if (quote.isRequiredGameUserId) {
      const userId = pick(req.inputs, USER_ID_KEYS);
      if (!userId) return fail('missing_player_id', 'This offer needs a player id', false);
      customer.gameUserId = userId;
    }
    if (quote.isRequiredGameServerId) {
      const server = pick(req.inputs, SERVER_KEYS);
      if (!server) return fail('missing_server', 'This offer needs a game server', false);
      customer.gameServerId = server;
    }
    if (customer.gameUserId) {
      try {
        const check = await this.post<{ status?: string; message?: string }>(creds, '/api/v1/offers/check-game-data', {
          offerId,
          gameUserId: customer.gameUserId,
          ...(customer.gameServerId && { gameServerId: customer.gameServerId }),
        });
        if (check.status === 'INVALID') {
          return fail('invalid_player', 'GamesDrop rejected the player id', false, { status: check.status });
        }
      } catch (err) {
        return this.toTransportFailure(err);
      }
    }

    return this.createOrder(creds, req, offerId, countryCode, quote, customer, true);
  }

  private async createOrder(
    creds: ProviderCredentials,
    req: FulfilRequest,
    offerId: number,
    countryCode: string,
    quote: Quote,
    customer: Record<string, string>,
    mayRequote: boolean,
  ): Promise<FulfilOutcome> {
    let order: GdOrder;
    try {
      order = await this.post<GdOrder>(creds, '/api/v1/offers/create-order', {
        offerId,
        price: quote.price,
        transactionId: req.idempotencyKey,
        quantity: req.quantity,
        countryCode,
        ...(quote.productOfferId && { productOfferId: quote.productOfferId }),
        ...(Object.keys(customer).length && { customer }),
      });
    } catch (err) {
      const e = err as ProviderHttpError;
      // a 4xx is a refusal: nothing was bought
      if (e.status && e.status < 500 && e.status !== 429) {
        const code = errorCode(e.body);
        if (code === 'TRANSACTION_DUPLICATE') return this.byTransaction(creds, req.idempotencyKey, isVoucherSku(req.providerSku));
        if (code === 'WRONG_PRICE' && mayRequote) return this.requote(creds, req, offerId, countryCode, customer);
        return fail((code ?? `http_${e.status}`).toLowerCase(), e.message, false, e.body);
      }
      // timeout / 5xx: the order may exist. Never buy again; look it up later.
      return this.unknownOutcome(req.idempotencyKey, e.message);
    }

    const code = errorCode(order);
    if (code === 'TRANSACTION_DUPLICATE') return this.byTransaction(creds, req.idempotencyKey, isVoucherSku(req.providerSku));
    if (code === 'WRONG_PRICE' && mayRequote) return this.requote(creds, req, offerId, countryCode, customer);
    if (code === 'SERVICE_UNAVAILABLE') return this.unknownOutcome(req.idempotencyKey, 'SERVICE_UNAVAILABLE on create-order');
    if (code) return fail(code.toLowerCase(), 'create-order refused the order', false, order);
    return this.toOutcome(order, isVoucherSku(req.providerSku) || quote.isReturnDataForCustomer, quote.price, req.idempotencyKey);
  }

  /** The price moved between find-one and create-order: quote again once, still within cost. */
  private async requote(
    creds: ProviderCredentials,
    req: FulfilRequest,
    offerId: number,
    countryCode: string,
    customer: Record<string, string>,
  ): Promise<FulfilOutcome> {
    let quote: Quote;
    try {
      quote = await this.post<Quote>(creds, '/api/v1/offers/find-one', { offerId, quantity: req.quantity, countryCode });
    } catch (err) {
      return this.toTransportFailure(err);
    }
    const quoteError = errorCode(quote);
    if (quoteError) return fail(quoteError.toLowerCase(), 'find-one refused the offer', false, quote);
    const strict = isVoucherSku(req.providerSku);
    if (strict && !this.validVoucherQuote(quote, offerId)) return fail('voucher_ineligible', 'أهلية القسيمة أو تسليم الكود غير مؤكدة', false);
    const tooDear = this.priceCheck(quote.price, req, quote);
    if (tooDear) return tooDear;
    if (strict && !(await this.voucherIdentityLive(creds, req.providerSku))) return fail('voucher_ineligible', 'تغيّرت هوية القسيمة أو قيمتها أو تعذّر التحقق منها', false);
    if (strict && !(await this.voucherBalance(creds, quote.price * req.quantity))) return fail('balance_short', 'رصيد القسيمة غير مؤكد أو غير كافٍ', true);
    return this.createOrder(creds, req, offerId, countryCode, quote, customer, false);
  }

  private priceCheck(price: number, req: FulfilRequest, raw: unknown): FulfilOutcome | null {
    const { maxUnitCost, saleCeiling } = req;
    if (isVoucherSku(req.providerSku) && (!maxUnitCost || maxUnitCost <= 0 || price < maxUnitCost * 0.99)) return fail('voucher_ineligible', 'سعر القسيمة تغير أو ليس محددًا', false);
    if (!Number.isFinite(price) || price <= 0) return fail('bad_quote', 'GamesDrop returned no usable price', true, raw);
    // حدّ صارم بلا هامش: لا نشتري للزبون بأكثر مما دفعه (قد يكون مورّد آخر أرخص، فلا يوقف التجربة)
    if (saleCeiling !== undefined && price > saleCeiling) {
      return fail('below_sale_price', `Supplier price ${price} is above what the customer paid (${saleCeiling} per unit)`, true, raw);
    }
    // a small tolerance for rounding; anything more waits for the owner
    if (maxUnitCost !== undefined && maxUnitCost > 0 && price > maxUnitCost * 1.005) {
      return fail('price_above_cost', `Supplier price ${price} is above the agreed cost ${maxUnitCost}`, false, raw);
    }
    return null;
  }

  private unknownOutcome(transactionId: string, why: string): FulfilOutcome {
    // order_id is what ProviderEngine.pollItem reads back from provider_calls
    return { status: 'PENDING', providerRef: `${TX_PREFIX}${transactionId}`, raw: { order_id: `${TX_PREFIX}${transactionId}`, note: why } };
  }

  private async byTransaction(creds: ProviderCredentials, transactionId: string, strict = false): Promise<FulfilOutcome> {
    return this.checkStatus(`${TX_PREFIX}${transactionId}`, creds, strict);
  }

  /** يُسأل order-status بمفتاحنا (transactionId) فقط: لا find-one ولا فحص سعر ولا create-order. */
  lookupByKey(idempotencyKey: string, creds: ProviderCredentials, strict = false): Promise<FulfilOutcome> {
    return this.byTransaction(creds, idempotencyKey, strict);
  }

  async checkStatus(providerRef: string, creds: ProviderCredentials, strict = false): Promise<FulfilOutcome> {
    const body = providerRef.startsWith(TX_PREFIX)
      ? { transactionId: providerRef.slice(TX_PREFIX.length) }
      : { orderId: Number(providerRef) };
    try {
      const order = await this.post<GdOrder>(creds, '/api/v1/offers/order-status', body);
      const code = errorCode(order);
      if (code === 'ORDER_NOT_FOUND' && providerRef.startsWith(TX_PREFIX)) {
        // لا طلب بهذا المفتاح الآن: لا يثبت وحده أنه لن يظهر؛ المحرّك يحرّره بعد نافذة آمنة وإجابات متتالية
        return fail('order_not_found', 'GamesDrop has no order for this transaction', true, order);
      }
      // رمز خطأ من order-status لا يقول شيئًا عن الطلب نفسه: تعذّر السؤال
      if (code) return { status: 'PENDING', providerRef, raw: { order_id: providerRef, error: code, lookupFailed: true } };
      return this.toOutcome(order, strict || order.isReturnDataForCustomer, undefined, providerRef.startsWith(TX_PREFIX) ? providerRef.slice(TX_PREFIX.length) : undefined, providerRef);
    } catch (err) {
      // a failed lookup proves nothing: keep waiting
      return { status: 'PENDING', providerRef, raw: { order_id: providerRef, lookupFailed: true, note: (err as Error).message } };
    }
  }

  async searchCatalog(
    creds: ProviderCredentials,
    q: { search?: string; category?: string; page?: number; strict?: boolean; limit?: number },
  ): Promise<{ total: number; offers: CatalogOffer[] }> {
    const res = await this.post<{ count?: number; rows?: SyncRow[] }>(creds, '/api/v1/offers/sync', {
      // 50 للبحث في اللوحة؛ الإحصاء يقرأ صفحات أكبر (المورّد يسمح حتى 5000)
      limit: q.limit && q.limit > 0 ? Math.min(q.limit, 1000) : 50,
      page: q.page && q.page > 0 ? q.page : 1,
      countryCode: this.country(creds),
      ...(q.search && { search: q.search }),
      ...(q.category && { category: q.category }),
    });
    // للاستيراد: رد ناقص يوقف المعاينة بدل أن يُفهم كقائمة فارغة
    if (q.strict && (!Array.isArray(res?.rows) || !Number.isSafeInteger(res?.count) || res.count! < 0)) {
      throw new ProviderHttpError('رد كتالوج GamesDrop غير صالح للاستيراد.', null, null, false);
    }
    const rows = Array.isArray(res?.rows) ? res.rows : [];
    return {
      total: Number(res?.count ?? rows.length),
      offers: rows.map((r) => ({
        sku: String(r.offerGroupId),
        ...(r.productId != null && { productId: String(r.productId) }),
        productName: String(r.productName ?? ''),
        offerName: String(r.offerGroupName ?? ''),
        price: Number(r.price),
        currency: String(r.currency ?? ''),
        inStock: q.strict ? r.inStock === true : r.inStock !== false,
        needsPlayerId: r.isRequiredGameUserId === true,
        needsServer: r.isRequiredGameServerId === true,
        region: r.regionName ?? r.regionCode,
        countryCompatibility: r.countryCompatibility,
        ...(r.platformName && { platform: String(r.platformName) }),
      })),
    };
  }

  /** Documented test flow: find-one 999, then create-order at the returned (synthetic) price. */
  testOrder(creds: ProviderCredentials, reference: string): Promise<FulfilOutcome> {
    return this.fulfil(
      {
        idempotencyKey: `test_${reference}`,
        providerSku: String(GAMESDROP_TEST_OFFER),
        quantity: 1,
        inputs: { player_id: '123456789' },
        reference,
      },
      creds,
    );
  }

  async getBalance(creds: ProviderCredentials) {
    const res = await this.request<{ balance: number; currency?: { code?: string } }>(creds, '/api/v1/offers/balance', {
      method: 'GET',
      headers: this.headers(creds),
    });
    // GamesDrop may answer an error with HTTP 200 (`{ error: CODE }`): no number means no balance
    if (!res || !Number.isFinite(Number(res.balance))) {
      throw new ProviderHttpError('GamesDropAdapter balance response without a balance', 200, res, false);
    }
    return { balance: Number(res.balance), currency: res.currency?.code ?? 'USD' };
  }

  async healthCheck(creds: ProviderCredentials) {
    try {
      await this.getBalance(creds);
      return true;
    } catch {
      return false;
    }
  }

  /** فحص حي بلا شراء؛ تُستخدم أيضًا لتحضير المسودات قبل تأكيد حق التوزيع. */
  async quoteVoucherOffer(creds: ProviderCredentials, sku: string): Promise<OfferCheck> {
    const id = voucherOfferId(sku);
    if (!isVoucherSku(sku) || this.country(creds) !== 'MR' || !Number.isSafeInteger(id) || id === GAMESDROP_TEST_OFFER) {
      return { ok: false, reason: 'blocked' };
    }
    const q = await this.post<Quote>(creds, '/api/v1/offers/find-one', { offerId: id, quantity: 1, countryCode: 'MR' });
    if (errorCode(q) || !this.validVoucherQuote(q, id)) return { ok: false, reason: 'blocked' };
    return { ok: true, price: q.price, currency: q.currency };
  }

  private validVoucherQuote(q: Quote, id: number): boolean {
    return q.offerId === id && q.countryCompatibility === 'allowed' && q.canFulfillQuantity === true
      && q.isReturnDataForCustomer === true && q.isRequiredGameUserId === false && q.isRequiredGameServerId === false
      && q.currency === 'USD' && Number.isFinite(q.price) && q.price > 0;
  }

  private async voucherIdentityLive(creds: ProviderCredentials, sku: string): Promise<boolean> {
    try {
      for (let page = 1; page <= 3; page++) {
        const live = await this.searchCatalog(creds, { search: 'Rewarble MasterCard', strict: true, page, limit: 100 });
        const offer = live.offers.find(o => o.sku === String(voucherOfferId(sku)));
        if (offer) return matchesVoucherCatalog(sku, offer);
        if (page * 100 >= live.total) break;
      }
    } catch { /* لا شراء عند تعذّر التحقق. */ }
    return false;
  }

  private async voucherBalance(creds: ProviderCredentials, need: number): Promise<boolean> {
    try {
      const b = await this.request<{ balance: number; currency?: { code?: string } }>(creds, '/api/v1/offers/balance', { method: 'GET', headers: this.headers(creds) });
      return b?.currency?.code === 'USD' && typeof b.balance === 'number' && Number.isFinite(b.balance) && b.balance >= need;
    } catch {
      return false;
    }
  }

  private post<T>(creds: ProviderCredentials, path: string, body: unknown) {
    return this.request<T>(creds, path, { body, headers: this.headers(creds) });
  }

  /** `unitPrice` (what GamesDrop charged per unit) is kept in raw for today's-spend accounting. */
  private toOutcome(order: GdOrder, returnsData: boolean | undefined, unitPrice?: number, transactionId?: string, fallbackRef?: string): FulfilOutcome {
    const orderId = order.orderId !== undefined ? String(order.orderId) : undefined;
    const ref = orderId ?? (order.transactionId || transactionId ? `${TX_PREFIX}${order.transactionId || transactionId}` : fallbackRef ?? 'unknown');
    // keys are secrets: they go to the encrypted order results, never to provider_calls
    const raw = {
      order_id: ref, status: order.status, failureCode: order.failureCode, failureReason: order.failureReason,
      ...(unitPrice !== undefined && { unitPrice }),
    };
    switch ((order.status ?? '').toUpperCase()) {
      case 'COMPLETED':
      case 'DELIVERED': {
        const results: DeliveredResult[] = [];
        if (typeof order.key === 'string' && order.key.trim()) results.push({ resultType: 'code', value: order.key });
        for (const item of order.fulfillmentItems ?? []) {
          const v = item.key ?? item.value;
          if (typeof v === 'string' && v.trim() && v !== order.key) results.push({ resultType: 'code', value: v });
        }
        if (!results.length) {
          if (returnsData) return { status: 'PENDING', providerRef: ref, raw }; // key not attached yet
          results.push({ resultType: 'message', value: 'تم الشحن مباشرة إلى الحساب.' });
        }
        return { status: 'DELIVERED', providerRef: ref, results, raw };
      }
      case 'CANCELED':
      case 'CANCELLED':
      case 'FAILED':
      case 'REFUND':
        return fail((order.failureCode ?? 'supplier_failed').toLowerCase(), order.failureReason ?? `GamesDrop order ${order.status}`, false, raw);
      default:
        return { status: 'PENDING', providerRef: ref, raw };
    }
  }
}

function fail(errorCode: string, errorMessage: string, retryable: boolean, raw: unknown = null): FulfilOutcome {
  return { status: 'FAILED', errorCode, errorMessage, retryable, raw };
}

function pick(inputs: Record<string, string>, keys: string[]) {
  for (const k of keys) {
    const v = inputs[k]?.trim();
    // a Telegram username is typed as "@name"; GamesDrop wants the name itself
    if (v) return k === 'username' ? v.replace(/^@+/, '') : v;
  }
  return undefined;
}

/** GamesDrop errors arrive as `error: "CODE"` or `error: { code }`, sometimes with HTTP 200. */
function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const e = (body as { error?: unknown }).error;
  if (typeof e === 'string' && e) return e.toUpperCase();
  if (e && typeof e === 'object') {
    const c = (e as { code?: unknown }).code;
    if (typeof c === 'string' && c) return c.toUpperCase();
  }
  return undefined;
}
