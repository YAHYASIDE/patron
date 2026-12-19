import { Injectable } from '@nestjs/common';
import { BaseHttpAdapter, ProviderHttpError } from './base-http.adapter';
import { rawFreeRange, rawManual, topupField, type TopupField } from './topup-fields';
import {
  CatalogOffer, DeliveredResult, FulfilOutcome, FulfilRequest, ProviderAdapter, ProviderAdapterCatalog,
  ProviderCredentials, SupplierQuote, UNCONFIRMED_REF_PREFIX,
} from './provider-adapter.interface';

/** العنوان الموثّق في https://bulkepin.com/reseller-api و openapi.json (الطلبات عبر HTTPS فقط). */
export const BULKEPIN_BASE_URL = 'https://bulkepin.com/api/public/v1';

/** الأنواع التي نشتريها آليًا: معرّفاتها وحقولها موثّقة بأمثلة في openapi.json. */
export const BULKEPIN_KINDS = ['topups', 'giftcards', 'gamekeys'] as const;
export type BulkEpinKind = (typeof BULKEPIN_KINDS)[number];

/** أقصى كمية في طلب واحد: الوصف يقول 1–10 للبطاقات والمفاتيح والمخطط 1–100، فنأخذ الأصغر. */
const MAX_QTY = 10;
/** منتجات في صفحة بحث اللوحة: كل منتج يحتاج نداء /offers، وحد القراءة 120 نداء في الدقيقة. */
export const BULKEPIN_CATALOG_PAGE = 8;
/** صفحات سجل الطلبات (100 لكل صفحة) التي يُبحث فيها عن طلب بمفتاحنا. */
const LOOKUP_PAGES = 5;
/** بادئة عنوان الطلب: نضع مفتاحنا فيه ليُعثر على الطلب في السجل بلا شراء. */
const TITLE_PREFIX = 'Patron';

/** مفاتيح حقول الزبون التي تحمل حساب اللاعب، ثم الخادم (كما في GamesDrop). */
export const USER_ID_KEYS = ['player_id', 'account_id', 'user_id', 'uid', 'game_user_id', 'gameUserId', 'id', 'bigo_id', 'username'];
export const SERVER_KEYS = ['server', 'zone_id', 'server_id', 'zone', 'gameServerId'];

/** عرض شحن مباشر كما يقرؤه استيراد الشحن (supplier-topups): بحقوله وعلاماته الخام. */
export interface BulkEpinTopupOffer {
  offerId: string;
  name: string;
  /** NaN = لا سعر صالح. */
  price: number;
  inStock: boolean;
  manual: boolean;
  freeRange: boolean;
  fields: TopupField[];
}

/** رموز الأخطاء الموثّقة التي تعني «رُفض الطلب ولم يُشترَ شيء». */
const REFUSALS: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  402: 'insufficient_balance',
  403: 'wallet_blocked',
  404: 'not_found',
  422: 'invalid_request',
  429: 'rate_limited',
};

export interface BulkEpinSku {
  kind: BulkEpinKind;
  productId: string;
  offerId: string;
}

interface UiField {
  key?: unknown;
  label?: unknown;
  type?: unknown;
  required?: unknown;
}

type Obj = Record<string, unknown>;

interface OffersRes {
  ok?: boolean;
  offers?: Obj[];
  fields?: UiField[];
  ui?: { fields?: UiField[] };
}

interface BeQuote {
  ok?: boolean;
  quote?: { unit_price_usd?: number; total_usd?: number; quantity?: number; can_pay?: boolean; balance?: number };
}

interface BeOrder {
  id?: string | number;
  kind?: string;
  product_key?: string;
  title?: string;
  quantity?: number;
  status?: string;
  total_usd?: number;
  error?: string | null;
  codes?: unknown;
}

/**
 * مفتاح الربط: `<kind>:<معرّف المنتج>:<معرّف العرض>`. topups = category_id + offer_id،
 * giftcards = category_id + card_id، gamekeys = game_id + key_id (openapi.json، أمثلة POST /orders).
 */
export function parseBulkEpinSku(raw: string): BulkEpinSku | null {
  const m = /^(topups|giftcards|gamekeys):([^:\s]{1,80}):([^:\s]{1,80})$/.exec(String(raw ?? '').trim());
  return m ? { kind: m[1] as BulkEpinKind, productId: m[2], offerId: m[3] } : null;
}

export const bulkEpinSku = (s: BulkEpinSku) => `${s.kind}:${s.productId}:${s.offerId}`;

/**
 * Bulk Epin Reseller API (https://bulkepin.com/reseller-api، العقد في /api/public/v1/openapi.json).
 * المفتاح يُرسل `Authorization: Bearer <key>`. الشراء: GET /offers (حقول المستلم للشحن المباشر)
 * ← POST /quote (السعر الآن، لا يحجز شيئًا) ← فحص الحدّين ← POST /orders بمفتاح عدم التكرار
 * (idempotency_key) ← GET /orders/{id} حتى completed / failed / cancelled / refunded.
 *
 * قواعد المال:
 * - لا شراء فوق `maxUnitCost` ولا فوق ما دفعه الزبون (`saleCeiling`)، بأسعار /quote قبل الطلب؛
 *   POST /orders يعيد التسعير ولا يقبل سقفًا، فإن ارتفع السعر بين الخطوتين يُعلَّم في السجل (priceAboveCap).
 * - مهلة أو 5xx أو رد غير مفهوم على POST /orders = «غير مؤكد» (قيد الانتظار)، لا مورّد آخر أبدًا.
 *   الحلّ بلا شراء: البحث عن الطلب بمفتاحنا في عنوانه (lookupByKey)؛ وأي إرسال آخر يحمل المفتاح نفسه،
 *   فيعيد المورّد الطلب الأصلي (duplicate=true) بدل خصم ثانٍ.
 * - لا «تم التسليم» لبطاقة أو مفتاح بلا رموز بعدد الكمية؛ الشحن المباشر يُسلَّم بإيصال.
 * لا يوجد وضع تجربة ولا طلب تجريبي موثّق، فلا يُشترى شيء عند «جرّب الربط». المفتاح والرموز لا تُسجَّل.
 */
@Injectable()
export class BulkEpinAdapter extends BaseHttpAdapter implements ProviderAdapter, ProviderAdapterCatalog {
  readonly code = 'bulkepin';
  readonly quotesLivePrice = true;

  private headers(creds: ProviderCredentials) {
    return { authorization: `Bearer ${creds.apiKey}` };
  }

  private get<T>(creds: ProviderCredentials, path: string) {
    return this.request<T>(creds, path, { method: 'GET', headers: this.headers(creds) });
  }

  private post<T>(creds: ProviderCredentials, path: string, body: unknown) {
    return this.request<T>(creds, path, { body, headers: this.headers(creds) });
  }

  private offers(creds: ProviderCredentials, kind: BulkEpinKind, productId: string) {
    return this.get<OffersRes>(creds, `/offers?kind=${kind}&id=${encodeURIComponent(productId)}`);
  }

  // ─────────────── السعر (قراءة فقط) ───────────────

  /**
   * سعر القطعة الآن، قراءة فقط. البطاقات والمفاتيح: POST /quote (المصدر نفسه الذي يُفحص به السعر قبل الشراء،
   * لا يخصم ولا يحجز). الشحن المباشر: /quote يتطلب رقم اللاعب الذي لا نعرفه هنا، فيُقرأ price_usd من
   * GET /offers (سعر حسابنا النهائي حسب الوثائق)؛ والحدّان يُفحصان على /quote عند الشراء على كل حال.
   * نهائي فقط: العرض غير موجود أو نفد، أو ربط لا يصلح. 503 وغيره لا يثبت شيئًا.
   */
  async quote(providerSku: string, creds: ProviderCredentials, quantity = 1): Promise<SupplierQuote> {
    const sku = parseBulkEpinSku(providerSku);
    if (!sku) return { ok: false, reason: 'mapping' };
    if (!qtyFits(sku.kind, quantity)) return { ok: false, reason: 'mapping' };
    if (sku.kind !== 'topups') return this.quoteByQuote(sku, creds, quantity);
    let res: OffersRes;
    try {
      res = await this.offers(creds, sku.kind, sku.productId);
    } catch (err) {
      const e = err as ProviderHttpError;
      if (e?.status === 404) return { ok: false, reason: 'not_found' };
      return { ok: false, reason: /timed out/i.test(e?.message ?? '') ? 'timeout' : 'error' };
    }
    if (!res || res.ok === false || !Array.isArray(res.offers)) return { ok: false, reason: 'error' };
    const offer = res.offers.find((o) => offerIdOf(sku.kind, o) === sku.offerId);
    if (!offer) return { ok: false, reason: 'not_found' };
    if (!available(offer)) return { ok: false, reason: 'out_of_stock' };
    const price = Number(offer.price_usd);
    if (!Number.isFinite(price) || price <= 0) return { ok: false, reason: 'out_of_stock' };
    return { ok: true, cost: price, currency: 'USD' };
  }

  private async quoteByQuote(sku: BulkEpinSku, creds: ProviderCredentials, quantity: number): Promise<SupplierQuote> {
    let res: BeQuote;
    try {
      res = await this.post<BeQuote>(creds, '/quote', {
        kind: sku.kind,
        product_key: sku.productId,
        quantity,
        params: sku.kind === 'giftcards' ? { category_id: sku.productId, card_id: sku.offerId } : { game_id: sku.productId, key_id: sku.offerId },
      });
    } catch (err) {
      const e = err as ProviderHttpError;
      if (e?.status === 404) return { ok: false, reason: 'not_found' };
      if (e?.status === 422) return { ok: false, reason: 'mapping' };
      return { ok: false, reason: /timed out/i.test(e?.message ?? '') ? 'timeout' : 'error' };
    }
    const unit = Number(res?.quote?.unit_price_usd);
    if (!res || res.ok === false || !Number.isFinite(unit) || unit <= 0) return { ok: false, reason: 'error' };
    return { ok: true, cost: unit, currency: 'USD' };
  }

  // ─────────────── الشراء ───────────────

  async fulfil(req: FulfilRequest, creds: ProviderCredentials): Promise<FulfilOutcome> {
    const sku = parseBulkEpinSku(req.providerSku);
    // لم يُشترَ شيء: مورّد آخر مربوط قد يسلّم
    if (!sku) return fail('bad_sku', `Bulk Epin link must be kind:product:offer, got "${req.providerSku}"`, true);
    if (!qtyFits(sku.kind, req.quantity)) {
      return fail('quantity_unsupported', `Bulk Epin ${sku.kind} accepts quantity 1${sku.kind === 'topups' ? '' : `–${MAX_QTY}`} per order`, true);
    }
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(req.idempotencyKey)) {
      return fail('bad_idempotency_key', 'Bulk Epin needs an idempotency key of 8–80 safe characters', true);
    }

    const params: Obj = sku.kind === 'topups'
      ? { category_id: sku.productId, offer_id: sku.offerId }
      : sku.kind === 'giftcards'
        ? { category_id: sku.productId, card_id: sku.offerId }
        : { game_id: sku.productId, key_id: sku.offerId };

    // الشحن المباشر: حقول المستلم بمفاتيحها الدقيقة من العرض الحي
    if (sku.kind === 'topups') {
      let res: OffersRes;
      try {
        res = await this.offers(creds, sku.kind, sku.productId);
      } catch (err) {
        return this.preOrderFailure(err);
      }
      const offer = Array.isArray(res?.offers) ? res.offers.find((o) => offerIdOf(sku.kind, o) === sku.offerId) : undefined;
      if (!offer) return fail('not_found', 'Bulk Epin no longer lists this offer', true, { offers: Array.isArray(res?.offers) ? res.offers.length : null });
      const fields = recipientFields(res, offer);
      const filled = fillFields(fields, req.inputs);
      // لم يُرسل شيء: حقل لا نملكه هنا قد يملأه مورّد آخر بأسمائه، فلا يُوقف الانتقال إليه
      if ('missing' in filled) return fail(`missing_${filled.missing}`, `This offer needs "${filled.missing}"`, true);
      params.fields = filled.values;
    }

    const body = {
      kind: sku.kind,
      product_key: sku.productId,
      title: `${TITLE_PREFIX} ${req.idempotencyKey}`,
      quantity: req.quantity,
      params,
    };

    // السعر الآن لهذا المستلم وهذه الكمية، دون خصم ولا حجز
    let quoted: BeQuote;
    try {
      quoted = await this.post<BeQuote>(creds, '/quote', body);
    } catch (err) {
      return this.preOrderFailure(err);
    }
    const unit = Number(quoted?.quote?.unit_price_usd);
    const tooDear = this.priceCheck(unit, req, { quote: quoted?.quote ?? null });
    if (tooDear) return tooDear;
    if (quoted?.quote?.can_pay === false) return fail('insufficient_balance', 'Bulk Epin balance cannot cover this order', true);

    return this.createOrder(creds, req, sku, { ...body, idempotency_key: req.idempotencyKey }, unit);
  }

  private async createOrder(
    creds: ProviderCredentials,
    req: FulfilRequest,
    sku: BulkEpinSku,
    body: Obj,
    quotedUnit: number,
  ): Promise<FulfilOutcome> {
    let res: { ok?: boolean; duplicate?: boolean; order?: BeOrder };
    try {
      res = await this.post(creds, '/orders', body);
    } catch (err) {
      const e = err as ProviderHttpError;
      const refused = e instanceof ProviderHttpError && e.status !== null ? REFUSALS[e.status] : undefined;
      // رفض موثّق (4xx): لم يُخصم شيء. 422 = بيانات المستلم أو الطلب خاطئة، لن تتغيّر عند مورّد آخر
      // كل رفض موثّق قابل لإعادة المحاولة عند مورّد آخر، و422 منه (انظر preOrderFailure)
      if (refused) return fail(beCode(e.body) ?? refused, e.message, true, safeBody(e.body, e.status));
      // مهلة، انقطاع بعد الإرسال، 5xx أو رمز غير موثّق: ربما أُنشئ الطلب. لا شراء آخر.
      return this.unknownOutcome(req.idempotencyKey, e?.message ?? 'create order failed', e?.status ?? null);
    }
    const order = res?.order;
    if (!res || res.ok === false || !order || order.id === undefined || order.id === null || order.id === '') {
      return this.unknownOutcome(req.idempotencyKey, 'Bulk Epin answered without an order id', 200);
    }
    // مفتاح مستعمل لطلب آخر عندهم: لم يُخصم الآن شيء، لكن لا نسلّم طلبًا ليس لهذا البند
    if (res.duplicate === true && order.product_key !== undefined && String(order.product_key) !== sku.productId) {
      return fail('idempotency_conflict', 'Bulk Epin returned an existing order for another product under this key', false, { order_id: String(order.id) });
    }
    const unitPrice = this.unitPaid(order, quotedUnit);
    const raw: Obj = { duplicate: res.duplicate === true, ...(unitPrice !== undefined && { unitPrice }) };
    if (unitPrice !== undefined && this.aboveCap(unitPrice, req)) {
      // السعر ارتفع بين /quote و/orders: الطلب قائم ولا إلغاء موثّق، فيُسلَّم ويُعلَّم للمالك
      raw.priceAboveCap = true;
      raw.cap = Math.min(...[req.maxUnitCost, req.saleCeiling].filter((n): n is number => typeof n === 'number' && n > 0));
      this.logger.warn(`bulkepin order ${String(order.id)} charged ${unitPrice} per unit, above the cap for ${req.reference}`);
    }
    return this.toOutcome(order, sku.kind, raw);
  }

  /** سعر القطعة الذي خُصم فعلًا (total_usd ÷ الكمية)، وإلا سعر /quote. لحساب صرف اليوم. */
  private unitPaid(order: BeOrder, quotedUnit: number): number | undefined {
    const total = Number(order.total_usd);
    const qty = Number(order.quantity) > 0 ? Number(order.quantity) : 1;
    if (Number.isFinite(total) && total > 0) return Math.round((total / qty) * 10_000) / 10_000;
    return Number.isFinite(quotedUnit) && quotedUnit > 0 ? quotedUnit : undefined;
  }

  private aboveCap(price: number, req: FulfilRequest) {
    if (req.saleCeiling !== undefined && price > req.saleCeiling) return true;
    return req.maxUnitCost !== undefined && req.maxUnitCost > 0 && price > req.maxUnitCost * 1.005;
  }

  /** الحدّان نفساهما في GamesDrop وبالرموز نفسها. */
  private priceCheck(price: number, req: FulfilRequest, raw: unknown): FulfilOutcome | null {
    const { maxUnitCost, saleCeiling } = req;
    if (!Number.isFinite(price) || price <= 0) return fail('bad_quote', 'Bulk Epin returned no usable price', true, raw);
    if (saleCeiling !== undefined && price > saleCeiling) {
      return fail('below_sale_price', `Supplier price ${price} is above what the customer paid (${saleCeiling} per unit)`, true, raw);
    }
    if (maxUnitCost !== undefined && maxUnitCost > 0 && price > maxUnitCost * 1.005) {
      // كما في Reloadly (otherMayDeliver): سعر Bulk Epin فوق الحد لا يمنع مورّدًا آخر مربوطًا أرخص
      return fail('price_above_cost', `Supplier price ${price} is above the agreed cost ${maxUnitCost}`, true, raw);
    }
    return null;
  }

  /** فشل قبل POST /orders: لم يُرسل طلب شراء، فلا شيء «غير مؤكد». */
  private preOrderFailure(err: unknown): FulfilOutcome {
    const e = err as ProviderHttpError;
    if (e instanceof ProviderHttpError && e.status !== null && REFUSALS[e.status]) {
      // 422 قد يعني بيانات لاعب خاطئة أو طلبًا لا يناسب Bulk Epin وحده، والوثائق لا تفرّق بينهما برمز. لم يُخصم
      // شيء، فيُجرَّب المورّد التالي: إن كانت البيانات خاطئة فعلًا سيرفضها هو أيضًا دون شراء
      return fail(beCode(e.body) ?? REFUSALS[e.status], e.message, true, safeBody(e.body, e.status));
    }
    return this.toTransportFailure(err);
  }

  private unknownOutcome(idempotencyKey: string, why: string, httpStatus: number | null): FulfilOutcome {
    const ref = `${UNCONFIRMED_REF_PREFIX}${idempotencyKey}`;
    return { status: 'PENDING', providerRef: ref, raw: { order_id: ref, note: why, httpStatus } };
  }

  // ─────────────── المتابعة ───────────────

  async checkStatus(providerRef: string, creds: ProviderCredentials): Promise<FulfilOutcome> {
    if (providerRef.startsWith(UNCONFIRMED_REF_PREFIX)) {
      return this.lookupByKey(providerRef.slice(UNCONFIRMED_REF_PREFIX.length), creds);
    }
    let res: { ok?: boolean; order?: BeOrder };
    try {
      res = await this.get(creds, `/orders/${encodeURIComponent(providerRef)}`);
    } catch (err) {
      // تعذّر السؤال (ومنه 404 بلا رمز) لا يثبت شيئًا
      return this.lookupFailed(providerRef, err);
    }
    if (!res?.order || res.ok === false) return this.lookupFailed(providerRef, new Error('order response without an order'));
    const kind = parseKind(res.order.kind);
    if (!kind) return { status: 'PENDING', providerRef, raw: { order_id: providerRef, note: `unknown kind ${String(res.order.kind)}` } };
    return this.toOutcome({ ...res.order, id: res.order.id ?? providerRef }, kind, {});
  }

  /**
   * طلب أُرسل ولم يُعرف مصيره: يُبحث عنه في سجل الطلبات (GET /orders، الأحدث أولًا) بعنوانه الذي يحمل
   * مفتاحنا، بلا تسعير ولا إنشاء طلب. لا يوجد في الوثائق بحث بمفتاح عدم التكرار، والعنوان قد لا يُحفظ كما
   * أرسلناه؛ فإن لم يُعثر عليه يبقى «غير مؤكد» حتى يحسمه الموظف مع المورّد، ولا يُعدّ رفضًا أبدًا.
   */
  async lookupByKey(idempotencyKey: string, creds: ProviderCredentials): Promise<FulfilOutcome> {
    const ref = `${UNCONFIRMED_REF_PREFIX}${idempotencyKey}`;
    const title = `${TITLE_PREFIX} ${idempotencyKey}`;
    try {
      for (let page = 0; page < LOOKUP_PAGES; page++) {
        const res = await this.get<{ ok?: boolean; orders?: BeOrder[] }>(creds, `/orders?limit=100&offset=${page * 100}`);
        const rows = Array.isArray(res?.orders) ? res.orders : [];
        const hit = rows.find((o) => typeof o.title === 'string' && o.title.trim() === title);
        if (hit && hit.id !== undefined && hit.id !== null && hit.id !== '') return this.checkStatus(String(hit.id), creds);
        if (rows.length < 100) break;
      }
    } catch (err) {
      return this.lookupFailed(ref, err);
    }
    return {
      status: 'PENDING',
      providerRef: ref,
      raw: {
        order_id: ref,
        note: 'no Bulk Epin order with this key in recent history',
        needsStaff: 'انقطع الاتصال أثناء طلب شراء من Bulk Epin ولم نجد الطلب في سجلّهم. راجع لوحة Bulk Epin: إن لم يُنفَّذ فاضغط «المورّد أكّد عدم التنفيذ»، وإن نُفّذ فسلّم الزبون يدويًا.',
      },
    };
  }

  /** حالة طلب Bulk Epin ← نتيجة. الرموز تذهب إلى النتائج المشفّرة فقط، لا إلى raw (provider_calls). */
  private toOutcome(order: BeOrder, kind: BulkEpinKind, extra: Obj): FulfilOutcome {
    const ref = String(order.id);
    const raw = { order_id: ref, status: order.status ?? null, error: order.error ?? null, ...extra };
    switch (String(order.status ?? '').toLowerCase()) {
      case 'completed': {
        if (kind === 'topups') {
          return {
            status: 'DELIVERED',
            providerRef: ref,
            results: [
              { resultType: 'receipt', value: `Bulk Epin #${ref}` },
              { resultType: 'message', value: 'تم الشحن مباشرة إلى الحساب.' },
            ],
            raw,
          };
        }
        const items = Array.isArray(order.codes) ? order.codes.map(codeItem).filter((r) => r.length > 0) : [];
        const qty = Number(order.quantity) > 0 ? Number(order.quantity) : 1;
        // بطاقة أو مفتاح بلا رموز كاملة: لا تسليم، ويُنبَّه الموظف مرة واحدة (needsStaff يقرؤه المحرّك)
        if (items.length < qty) {
          return {
            status: 'PENDING',
            providerRef: ref,
            raw: {
              ...raw,
              note: `completed with ${items.length}/${qty} codes`,
              needsStaff: `أكمل Bulk Epin الطلب ${ref} لكنه أرسل ${items.length} من ${qty} رموز. راجع الطلب في لوحة Bulk Epin وسلّم الزبون يدويًا.`,
            },
          };
        }
        const results: DeliveredResult[] = items.flat();
        return { status: 'DELIVERED', providerRef: ref, results, raw };
      }
      case 'failed':
      case 'cancelled':
      case 'refunded':
        // المورّد يعيد المبلغ إلى رصيدنا تلقائيًا (Refund policy §1)
        return fail(`supplier_${String(order.status).toLowerCase()}`, order.error ? String(order.error).slice(0, 200) : `Bulk Epin order ${order.status}`, false, raw);
      default:
        // pending / processing أو حالة جديدة: ننتظر
        return { status: 'PENDING', providerRef: ref, raw };
    }
  }

  // ─────────────── الكتالوج ───────────────

  /**
   * بحث للّوحة (قراءة فقط): صفحة من GET /products ثم GET /offers لكل منتج فيها. `category` = النوع
   * (topups | giftcards | gamekeys، الافتراضي topups). `total` = عدد المنتجات لا العروض.
   */
  async searchCatalog(
    creds: ProviderCredentials,
    q: { search?: string; category?: string; page?: number; limit?: number },
  ): Promise<{ total: number; offers: CatalogOffer[]; hasMore?: boolean }> {
    const kind = parseKind(q.category) ?? 'topups';
    const limit = q.limit && q.limit > 0 ? Math.min(q.limit, 200) : BULKEPIN_CATALOG_PAGE;
    const page = q.page && q.page > 0 ? q.page : 1;
    const { total, items } = await this.readProducts(creds, kind, (page - 1) * limit, limit, q.search);
    const offers: CatalogOffer[] = [];
    // نداءان في الوقت نفسه على الأكثر: حد القراءة مشترك مع الشراء
    for (let i = 0; i < items.length; i += 2) {
      const batch = await Promise.all(items.slice(i, i + 2).map((p) => this.productOffers(creds, kind, p)));
      for (const b of batch) offers.push(...b);
    }
    return { total, offers, hasMore: page * limit < total };
  }

  /** صفحة من GET /products لنوع واحد (قراءة فقط). يرمي عند الفشل. */
  async readProducts(creds: ProviderCredentials, kind: BulkEpinKind, offset: number, limit: number, search?: string) {
    const qs = new URLSearchParams({ kind, limit: String(limit), offset: String(Math.max(0, offset)) });
    if (search?.trim()) qs.set('search', search.trim().slice(0, 120));
    const res = await this.get<{ ok?: boolean; total?: number; items?: Obj[] }>(creds, `/products?${qs.toString()}`);
    if (!res || res.ok === false || !Array.isArray(res.items)) {
      throw new ProviderHttpError('BulkEpinAdapter products response without items', 200, null, false);
    }
    return { total: Number.isSafeInteger(res.total) ? Number(res.total) : res.items.length, items: res.items };
  }

  /**
   * عروض منتج واحد مثل صفوف الكتالوج. في بحث اللوحة فشل منتج واحد لا يُسقط الصفحة؛ والتصدير يطلب
   * `strict` فيرمي الخطأ ليعيد المحاولة بنفسه.
   */
  async productOffers(creds: ProviderCredentials, kind: BulkEpinKind, product: Obj, strict = false): Promise<CatalogOffer[]> {
    const productId = productIdOf(kind, product);
    if (!productId) return [];
    const productName = text(product.name) ?? text(product.title) ?? productId;
    let res: OffersRes;
    try {
      res = await this.offers(creds, kind, productId);
    } catch (err) {
      if (strict) throw err;
      this.logger.warn(`bulkepin offers ${kind}/${productId}: ${(err as Error)?.message ?? err}`);
      return [];
    }
    const rows = Array.isArray(res?.offers) ? res.offers : [];
    return rows.flatMap((o): CatalogOffer[] => {
      const offerId = offerIdOf(kind, o);
      if (!offerId) return [];
      const fields = kind === 'topups' ? recipientFields(res, o) : [];
      const required = fields.filter((f) => f.required).map((f) => f.key);
      const price = Number(o.price_usd);
      return [{
        sku: bulkEpinSku({ kind, productId, offerId }),
        productId,
        productName,
        offerName: text(o.name) ?? text(o.title) ?? text(o.label) ?? offerId,
        price: Number.isFinite(price) ? price : 0,
        currency: 'USD',
        inStock: Number.isFinite(price) && price > 0 && available(o),
        needsPlayerId: required.some((k) => !isServerKey(k)),
        needsServer: required.some(isServerKey),
        requiredFields: required,
        ...((text(o.region) ?? text(product.region)) && { region: text(o.region) ?? text(product.region) }),
        ...((text(product.platform) ?? text(o.platform)) && { platform: text(product.platform) ?? text(o.platform) }),
      }];
    });
  }

  /**
   * عروض فئة شحن واحدة بتفاصيلها لاستيراد الشحن (قراءة فقط): حقول المستلم بخياراتها إن وُجدت، وعلامتا التسليم
   * اليدوي والمبلغ الحر. يرمي عند الفشل (المستدعي يعيد المحاولة).
   */
  async topupCategory(creds: ProviderCredentials, product: Obj): Promise<{ categoryId: string; categoryName: string; region?: string; offers: BulkEpinTopupOffer[] } | null> {
    const categoryId = productIdOf('topups', product);
    if (!categoryId) return null;
    const categoryName = text(product.name) ?? text(product.title) ?? categoryId;
    const res = await this.offers(creds, 'topups', categoryId);
    const rows = Array.isArray(res?.offers) ? res.offers : [];
    const shared = [res?.ui?.fields, res?.fields];
    const offers: BulkEpinTopupOffer[] = [];
    for (const o of rows) {
      const offerId = offerIdOf('topups', o);
      if (!offerId) continue;
      // حقول العرض أولًا ثم حقول الرد، كما في الشراء (recipientFields)
      const fields = new Map<string, TopupField>();
      for (const list of [(o.ui as { fields?: unknown[] } | undefined)?.fields, ...shared]) {
        if (!Array.isArray(list)) continue;
        for (const f of list) {
          const field = topupField(f, false);
          if (field && !fields.has(field.key)) fields.set(field.key, field);
        }
      }
      const price = Number(o.price_usd);
      offers.push({
        offerId,
        name: text(o.name) ?? text(o.title) ?? text(o.label) ?? offerId,
        price: Number.isFinite(price) && price > 0 ? price : NaN,
        inStock: Number.isFinite(price) && price > 0 && available(o),
        manual: rawManual(o),
        freeRange: rawFreeRange(o),
        fields: [...fields.values()],
      });
    }
    const region = text(product.region);
    return { categoryId, categoryName, ...(region && { region }), offers };
  }

  /** لا طلب تجريبي ولا وضع تجربة موثّق: نتحقق من المفتاح (GET /ping) فقط، ولا يُشترى شيء. */
  async testOrder(creds: ProviderCredentials): Promise<FulfilOutcome> {
    try {
      await this.get(creds, '/ping');
    } catch (err) {
      return this.toTransportFailure(err);
    }
    return fail('no_test_order', 'المفتاح صالح (ping). Bulk Epin لا يوفّر طلبًا تجريبيًا، فلم يُشترَ شيء.', false);
  }

  // ─────────────── الرصيد ───────────────

  async getBalance(creds: ProviderCredentials) {
    const res = await this.get<{ ok?: boolean; balance?: number; currency?: string }>(creds, '/balance');
    if (!res || res.ok === false || !Number.isFinite(Number(res.balance))) {
      throw new ProviderHttpError('BulkEpinAdapter balance response without a balance', 200, null, false);
    }
    return { balance: Number(res.balance), currency: typeof res.currency === 'string' && res.currency ? res.currency.toUpperCase() : 'USD' };
  }

  async healthCheck(creds: ProviderCredentials) {
    try {
      await this.getBalance(creds);
      return true;
    } catch {
      return false;
    }
  }
}

// ─────────────── دوال مساعدة ───────────────

function fail(errorCode: string, errorMessage: string, retryable: boolean, raw: unknown = null): FulfilOutcome {
  return { status: 'FAILED', errorCode, errorMessage, retryable, raw };
}

function parseKind(v: unknown): BulkEpinKind | null {
  return typeof v === 'string' && (BULKEPIN_KINDS as readonly string[]).includes(v) ? (v as BulkEpinKind) : null;
}

/** الشحن المباشر بكمية 1 فقط؛ البطاقات والمفاتيح حتى MAX_QTY. */
function qtyFits(kind: BulkEpinKind, quantity: number) {
  if (!Number.isInteger(quantity) || quantity < 1) return false;
  return kind === 'topups' ? quantity === 1 : quantity <= MAX_QTY;
}

const text = (v: unknown): string | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
};

function productIdOf(kind: BulkEpinKind, p: Obj): string | undefined {
  return kind === 'gamekeys' ? (text(p.game_id) ?? text(p.id)) : (text(p.category_id) ?? text(p.id));
}

function offerIdOf(kind: BulkEpinKind, o: Obj): string | undefined {
  if (kind === 'topups') return text(o.offer_id) ?? text(o.id);
  if (kind === 'giftcards') return text(o.card_id) ?? text(o.id);
  return text(o.key_id) ?? text(o.id);
}

/** شكل العرض غير موثّق: نعدّه غير متوفر فقط إن قال ذلك صراحة. */
function available(o: Obj): boolean {
  if (o.price_usd === null || o.price_usd === undefined) return false;
  if (o.in_stock === false || o.available === false || o.is_available === false) return false;
  if (typeof o.stock === 'number' && o.stock <= 0) return false;
  return true;
}

const isServerKey = (k: string) => /server|zone/i.test(k);
const isAccountKey = (k: string) => /player|user|account|uid|login|(^|_)id$/i.test(k);

/** حقول المستلم: ui.fields على مستوى العرض أولًا (مدموجة)، ثم مستوى الرد. */
function recipientFields(res: OffersRes, offer: Obj): Array<{ key: string; required: boolean }> {
  const lists = [(offer.ui as { fields?: UiField[] } | undefined)?.fields, res.ui?.fields, res.fields];
  const out = new Map<string, boolean>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const f of list) {
      const key = typeof f?.key === 'string' ? f.key.trim() : '';
      if (!key || out.has(key)) continue;
      out.set(key, f.required === true);
    }
  }
  return [...out].map(([key, required]) => ({ key, required }));
}

/** قيم الحقول بمفاتيح المورّد من مدخلات الزبون: المفتاح نفسه، ثم أسماء الحساب أو الخادم المعتادة. */
function fillFields(fields: Array<{ key: string; required: boolean }>, inputs: Record<string, string>):
  { values: Record<string, string> } | { missing: string } {
  const values: Record<string, string> = {};
  for (const f of fields) {
    let v: string | undefined = inputs[f.key]?.trim();
    // الاسم المعتاد فقط لحقل حساب أو خادم، فلا تُملأ خانة أخرى برقم اللاعب
    if (!v && isServerKey(f.key)) v = pick(inputs, SERVER_KEYS);
    else if (!v && isAccountKey(f.key)) v = pick(inputs, USER_ID_KEYS);
    if (v) values[f.key] = v;
    else if (f.required) return { missing: f.key.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40) || 'field' };
  }
  return { values };
}

/**
 * هل تملأ مدخلات منتجنا (مفاتيح حقول لعبته) حقول المستلم المطلوبة عند Bulk Epin؟ بالقاعدة نفسها التي يملأ
 * بها الشراء الحقول (fillFields)، فلا يُقترح ربط عرض شحن سيرفضه الشراء لحقل ناقص.
 */
export function bulkEpinFieldsCovered(required: string[], inputKeys: string[]): boolean {
  const inputs = Object.fromEntries(inputKeys.map((k) => [k, 'x']));
  return !('missing' in fillFields(required.map((key) => ({ key, required: true })), inputs));
}

function pick(inputs: Record<string, string>, keys: string[]) {
  for (const k of keys) {
    const v = inputs[k]?.trim();
    if (v) return k === 'username' ? v.replace(/^@+/, '') : v;
  }
  return undefined;
}

/** حقول الرمز في عنصر كائن (شكل codes غير موثّق إلا كنصوص): رمز/PIN/مفتاح ← code، رقم البطاقة/التسلسلي ← serial. */
const CODE_FIELDS = ['code', 'key', 'pin', 'activation_code', 'redeem_code', 'password'];
const SERIAL_FIELDS = ['serial', 'serial_number', 'card_number', 'number'];

/** عنصر واحد من codes ← نتائجه (عنصر = قطعة واحدة). فارغ = لا رمز فيه. */
function codeItem(c: unknown): DeliveredResult[] {
  if (typeof c === 'string') return c.trim() ? [{ resultType: 'code', value: c.trim() }] : [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return [];
  const o = c as Obj;
  const out: DeliveredResult[] = [];
  for (const k of SERIAL_FIELDS) {
    const v = text(o[k]);
    if (v) out.push({ resultType: 'serial', value: v });
  }
  for (const k of CODE_FIELDS) {
    const v = text(o[k]);
    if (v) out.push({ resultType: 'code', value: v });
  }
  // رقم تسلسلي وحده بلا رمز لا يُعدّ قطعة مسلَّمة
  return out.some((r) => r.resultType === 'code') ? out : [];
}

/** رمز الخطأ عند Bulk Epin (`code`، حروف صغيرة)، إن كان رمزًا قصيرًا آمنًا. */
function beCode(body: unknown): string | undefined {
  const c = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
  return typeof c === 'string' && /^[a-z][a-z0-9_]{1,40}$/.test(c) ? c : undefined;
}

/**
 * جسم الخطأ دون نص حر طويل: الرمز ومدة الانتظار فقط. 401 (مفتاح مرفوض) و403 (المحفظة موقوفة) يخصّان الحساب كله
 * لا هذا المنتج (الوثائق)، فيُعلَّمان accountRefusal ليوقف المحرّك المورّد وينبّه المالك.
 */
function safeBody(body: unknown, status: number | null = null) {
  const b = (body && typeof body === 'object' ? body : {}) as { code?: unknown; retry_after_seconds?: unknown };
  return {
    code: beCode(body) ?? null,
    retryAfter: typeof b.retry_after_seconds === 'number' ? b.retry_after_seconds : null,
    ...((status === 401 || status === 403) && { accountRefusal: true }),
  };
}
