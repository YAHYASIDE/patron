import { createHash } from 'crypto';
import { Injectable } from '@nestjs/common';
import { BaseHttpAdapter, ProviderHttpError } from './base-http.adapter';
import {
  CatalogOffer, DeliveredResult, FulfilOutcome, FulfilRequest, ProviderAdapter, ProviderAdapterCatalog,
  ProviderCredentials, SupplierQuote, UNCONFIRMED_REF_PREFIX,
} from './provider-adapter.interface';

/**
 * عنوان واجهة FazerCards العامة كما في وثائقها الرسمية (OpenAPI: https://api.fzr.cards/public/docs/openapi.json،
 * والشرح: https://reseller.fazercards.com/en/docs). ثابت هنا لا من قاعدة البيانات: صف المورّد الذي أنشأه
 * الـseed قديمًا يحمل عنوانًا مُخمَّنًا خاطئًا، فلا يُعتمد عليه.
 */
export const FAZERCARDS_API_URL = 'https://api.fzr.cards/api/v2';

/** أنواع العروض التي يشتريها المتجر تلقائيًا: بطاقات الهدايا، شحن الألعاب بمعرّف اللاعب، مفاتيح الألعاب. */
export type FazerKind = 'gc' | 'tu' | 'gk';
export const FAZER_KINDS: readonly FazerKind[] = ['gc', 'tu', 'gk'];

/** أقصى طول لمعرّف العرض المخزَّن في product_providers.providerSku. */
export const FAZER_SKU_MAX = 200;

/**
 * معرّف العرض عند المورّد لا يكفي وحده: الوثائق تقول إن `card_id` و`offer_id` و`key_id` قد تتكرر في فئات
 * أخرى، والزوج (الفئة، العرض) هو الفريد. فيُخزَّن الثلاثة: `gc:<category_id>:<card_id>`، مع ترميز كل جزء.
 */
export function fazerSku(kind: FazerKind, category: string, offer: string): string {
  return `${kind}:${encodeURIComponent(category)}:${encodeURIComponent(offer)}`;
}

export function parseFazerSku(sku: string): { kind: FazerKind; category: string; offer: string } | null {
  const m = /^(gc|tu|gk):([^:]+):([^:]+)$/.exec(sku.trim());
  if (!m) return null;
  try {
    const category = decodeURIComponent(m[2]);
    const offer = decodeURIComponent(m[3]);
    return category && offer ? { kind: m[1] as FazerKind, category, offer } : null;
  } catch {
    return null;
  }
}

/** مفاتيح حقول الزبون عندنا التي تحمل معرّف اللاعب أو الخادم (أول قيمة موجودة تُستعمل). */
const USER_ID_KEYS = ['player_id', 'user_id', 'uid', 'game_user_id', 'gameUserId', 'id', 'bigo_id', 'username'];
const SERVER_KEYS = ['server', 'zone_id', 'server_id', 'gameServerId'];

/** عرض واحد في فئة، بصيغة واحدة للأنواع الثلاثة. */
export interface FazerOffer {
  id: string;
  name: string;
  price: number;
  /** بطاقات الهدايا والمفاتيح فقط؛ عروض الشحن بلا مخزون معلن. */
  stock?: number;
  min?: number;
  max?: number;
}

export interface FazerCategory {
  kind: FazerKind;
  id: string;
  name: string;
  region?: string;
  platform?: string;
}

export interface FazerField {
  key: string;
  label?: string;
  type?: string;
}

export interface FazerOffers {
  name: string;
  offers: FazerOffer[];
  fields: FazerField[];
  region?: string;
  platform?: string;
}

interface FazerOrder {
  id?: string;
  order_id?: string;
  kind?: string;
  status?: string;
  cards?: unknown;
  keys?: unknown;
  fail_reason?: string | null;
  failReason?: string | null;
  price_usd_per_unit?: string;
  price_usd_per_key?: string;
  price_usd?: string;
}

const CATEGORY_PATH: Record<FazerKind, string> = { gc: '/giftcards', tu: '/topups', gk: '/gamekeys' };
const ORDER_PATH: Record<FazerKind, string> = { gc: '/giftcards/order', tu: '/topups/order', gk: '/gamekeys/order' };

/** ذاكرة قوائم الفئات (الوثائق توصي بـ5–15 دقيقة) لبحث اللوحة، حتى لا تُقرأ آلاف الفئات مع كل بحث. */
const CATEGORY_TTL_MS = 10 * 60_000;
const CATEGORY_PAGE = 500;
const CATEGORY_MAX_PAGES = 20;
/** عدد الفئات التي تُقرأ عروضها في صفحة بحث واحدة في اللوحة. */
const SEARCH_CATEGORIES_PER_PAGE = 6;

/**
 * FazerCards Public API v2 (https://reseller.fazercards.com/en/docs، المواصفة الكاملة
 * https://api.fzr.cards/public/docs/openapi.json). المفتاح في الرأس `X-API-Key` (يبدأ بـ`fc_`).
 *
 * الشراء: قراءة سعر العرض ومخزونه من فئته الآن (قراءة فقط) → حواجز السعر → POST إلى مسار النوع مع رأس
 * `Idempotency-Key` = مفتاحنا الثابت للبند والمورّد. المورّد يوثّق أن إعادة الطلب بالمفتاح نفسه تعيد الطلب
 * الأصلي ولا تخصم مرة ثانية؛ لذلك:
 * - مهلة أو 5xx أو 409 بعد الإرسال = «غير مؤكد» (PENDING بمرجع unconfirmed:) لا انتقال إلى مورّد آخر، ويحلّه
 *   المحرّك بإعادة الطلب نفسه بالمفتاح نفسه؛
 * - كل رفض قبل الإرسال مصدره كتالوج المورّد (اختفى العرض، نفد، ارتفع السعر…) يُعاد retryable: لا يثبت
 *   شيئًا عن طلب سابق ربما نُفِّذ، فلا يُغلق المحرّك البند عند إعادة الإرسال بسببه؛
 * - لا يُعلن «تم التسليم» لبطاقة أو مفتاح بلا رمز: «مكتمل» بلا رموز يبقى قيد الانتظار.
 *
 * لا يوجد عند المورّد بحث بمرجعنا (GET /orders لا يعيد مفتاح عدم التكرار)، فلا lookupByKey، ولا منتج
 * تجريبي موثّق، فلا طلب تجريبي. الويب هوك غير مستعمل: الاستعلام الدوري كل دقيقة يكفي.
 * الرموز لا تُكتب في السجل ولا في provider_calls.
 */
@Injectable()
export class FazerCardsAdapter extends BaseHttpAdapter implements ProviderAdapter, ProviderAdapterCatalog {
  readonly code = 'fazercards';
  readonly quotesLivePrice = true;

  private readonly categoryCache = new Map<string, { at: number; rows: FazerCategory[] }>();

  private api(creds: ProviderCredentials): ProviderCredentials {
    return { ...creds, baseUrl: FAZERCARDS_API_URL };
  }

  private headers(creds: ProviderCredentials, extra: Record<string, string> = {}) {
    return { 'x-api-key': creds.apiKey, accept: 'application/json', ...extra };
  }

  private get<T>(creds: ProviderCredentials, path: string) {
    return this.request<T>(this.api(creds), path, { method: 'GET', headers: this.headers(creds) });
  }

  // ─────────────── الكتالوج (قراءة فقط) ───────────────

  /** عروض فئة واحدة الآن: الأسعار والمخزون وحقول الزبون (للشحن). */
  async readOffers(creds: ProviderCredentials, kind: FazerKind, category: string): Promise<FazerOffers> {
    const q = encodeURIComponent(category);
    if (kind === 'gc') {
      const r = await this.get<{ name?: string; offers?: unknown }>(creds, `/giftcards/cards?category_id=${q}`);
      return { name: str(r?.name), offers: offersOf(r?.offers, 'card_id'), fields: [] };
    }
    if (kind === 'tu') {
      const r = await this.get<{ name?: string; offers?: unknown; fields?: unknown }>(creds, `/topups/offers?category_id=${q}`);
      const fields = Array.isArray(r?.fields)
        ? (r.fields as Array<Record<string, unknown>>)
          .filter((f) => typeof f?.key === 'string' && f.key)
          .map((f) => ({ key: String(f.key), label: str(f.label), type: str(f.type) }))
        : [];
      return { name: str(r?.name), offers: offersOf(r?.offers, 'offer_id'), fields };
    }
    const r = await this.get<{ GameName?: string; region?: string; platform?: string; keys?: unknown }>(creds, `/gamekeys/keys?game_id=${q}`);
    return {
      name: str(r?.GameName), offers: offersOf(r?.keys, 'key_id'), fields: [],
      ...(str(r?.region) && { region: str(r?.region) }),
      ...(str(r?.platform) && { platform: str(r?.platform) }),
    };
  }

  /** كل فئات نوع واحد (ترقيم بالمؤشر، 500 في الصفحة)، بذاكرة 10 دقائق. */
  async listCategories(creds: ProviderCredentials, kind: FazerKind, fresh = false): Promise<FazerCategory[]> {
    const cacheKey = `${kind}:${createHash('sha256').update(creds.apiKey).digest('hex').slice(0, 16)}`;
    const hit = this.categoryCache.get(cacheKey);
    if (!fresh && hit && Date.now() - hit.at < CATEGORY_TTL_MS) return hit.rows;
    const rows: FazerCategory[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < CATEGORY_MAX_PAGES; page++) {
      const res: { items?: unknown; meta?: { next_cursor?: unknown; has_more?: unknown } } = await this.get(
        creds,
        `${CATEGORY_PATH[kind]}?limit=${CATEGORY_PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      for (const it of Array.isArray(res?.items) ? (res.items as Array<Record<string, unknown>>) : []) {
        const id = str(kind === 'gk' ? it?.game_id : it?.category_id);
        if (!id) continue;
        rows.push({
          kind, id, name: str(it.name),
          ...(kind === 'gk' && str(it.region) && { region: str(it.region) }),
          ...(kind === 'gk' && str(it.platform) && { platform: str(it.platform) }),
        });
      }
      const next = res?.meta?.next_cursor;
      cursor = res?.meta?.has_more === true && typeof next === 'string' && next ? next : null;
      if (!cursor) break;
    }
    this.categoryCache.set(cacheKey, { at: Date.now(), rows });
    return rows;
  }

  /**
   * بحث اللوحة لربط منتج بعرض (قراءة فقط): يطابق `search` أسماء الفئات، ويقرأ عروض 6 فئات في كل صفحة.
   * `category` (اختياري): giftcards | topups | gamekeys. `total` = عدد الفئات المطابقة (لا العروض).
   */
  async searchCatalog(creds: ProviderCredentials, q: { search?: string; category?: string; page?: number }): Promise<{ total: number; offers: CatalogOffer[] }> {
    const only = KIND_BY_NAME[(q.category ?? '').toLowerCase()];
    const kinds = only ? [only] : FAZER_KINDS;
    const term = (q.search ?? '').trim().toLowerCase();
    const matched: FazerCategory[] = [];
    for (const kind of kinds) {
      for (const c of await this.listCategories(creds, kind)) {
        if (!term || c.name.toLowerCase().includes(term) || c.id.toLowerCase().includes(term)) matched.push(c);
      }
    }
    const page = q.page && q.page > 0 ? q.page : 1;
    const slice = matched.slice((page - 1) * SEARCH_CATEGORIES_PER_PAGE, page * SEARCH_CATEGORIES_PER_PAGE);
    const offers: CatalogOffer[] = [];
    for (const c of slice) offers.push(...catalogOffersOf(c, await this.readOffers(creds, c.kind, c.id)));
    return { total: matched.length, offers };
  }

  /** لا منتج تجريبي موثّق عند FazerCards: لا يُرسل أي طلب، ويُقال ذلك صراحة. */
  testOrder(): Promise<FulfilOutcome> {
    return Promise.resolve(fail('test_unsupported', 'FazerCards لا يوثّق منتجًا تجريبيًا، فلا يُجرى طلب تجريبي. افحص الربط بالرصيد.', false));
  }

  /**
   * سعر القطعة الآن بالدولار (قراءة فقط). جواب نهائي: العرض غير موجود، أو نفد/لا تكفي الكمية؛ خطأ
   * الشبكة أو المصادقة لا يثبت شيئًا عن العرض فيعود `error`/`timeout`.
   */
  async quote(providerSku: string, creds: ProviderCredentials, quantity = 1): Promise<SupplierQuote> {
    const sku = parseFazerSku(providerSku);
    if (!sku) return { ok: false, reason: 'mapping' };
    const qty = Number.isInteger(quantity) && quantity > 0 ? quantity : 1;
    if (sku.kind === 'tu' && qty > 1) return { ok: false, reason: 'mapping' };
    let read: FazerOffers;
    try {
      read = await this.readOffers(creds, sku.kind, sku.category);
    } catch (err) {
      const e = err as ProviderHttpError;
      if (e?.status === 404) return { ok: false, reason: 'not_found' };
      return { ok: false, reason: /timed out/i.test(e?.message ?? '') ? 'timeout' : 'error' };
    }
    const offer = read.offers.find((o) => o.id === sku.offer);
    if (!offer) return { ok: false, reason: 'not_found' };
    if (!stockFits(offer, qty)) return { ok: false, reason: 'out_of_stock' };
    if (!(offer.price > 0)) return { ok: false, reason: 'error' };
    return { ok: true, cost: offer.price, currency: 'USD' };
  }

  // ─────────────── الشراء ───────────────

  async fulfil(req: FulfilRequest, creds: ProviderCredentials): Promise<FulfilOutcome> {
    const sku = parseFazerSku(req.providerSku);
    if (!sku) return fail('bad_sku', `FazerCards offer must look like gc|tu|gk:<category>:<offer>, got "${req.providerSku}"`, false);
    // طلب الشحن عند المورّد بلا كمية: عرض واحد لكل طلب
    if (sku.kind === 'tu' && req.quantity !== 1) return fail('quantity_unsupported', 'FazerCards top-ups are one offer per order', false);

    // كل رفض من هنا حتى الإرسال مصدره كتالوج المورّد الآن: retryable (انظر تعليق الصنف)
    let read: FazerOffers;
    try {
      read = await this.readOffers(creds, sku.kind, sku.category);
    } catch (err) {
      const e = err as ProviderHttpError;
      return fail(e?.status === 404 ? 'offer_not_found' : 'catalog_unavailable', e?.message ?? 'catalog read failed', true, { httpStatus: e?.status ?? null });
    }
    const offer = read.offers.find((o) => o.id === sku.offer);
    if (!offer) return fail('offer_not_found', 'FazerCards no longer lists this offer', true);
    if (!stockFits(offer, req.quantity)) return fail('out_of_stock', 'Not enough stock at FazerCards for this quantity', true, { stock: offer.stock ?? null });
    const tooDear = priceCheck(offer.price, req);
    if (tooDear) return tooDear;

    let body: Record<string, unknown>;
    if (sku.kind === 'tu') {
      const fields = fieldValues(read.fields, req.inputs);
      if ('missing' in fields) return fail('missing_input', `This top-up needs the field "${fields.missing}"`, true);
      body = { category_id: sku.category, offer_id: sku.offer, fields: fields.values };
    } else if (sku.kind === 'gc') {
      body = { category_id: sku.category, card_id: sku.offer, quantity: req.quantity };
    } else {
      body = { game_id: sku.category, key_id: sku.offer, quantity: req.quantity };
    }

    let res: { ok?: unknown; order?: FazerOrder } | null;
    try {
      res = await this.request(this.api(creds), ORDER_PATH[sku.kind], {
        body,
        headers: this.headers(creds, { 'idempotency-key': req.idempotencyKey }),
      });
    } catch (err) {
      const e = err as ProviderHttpError;
      // 409 = تعارض (مثلًا الطلب نفسه بالمفتاح نفسه قيد التنفيذ): ربما نُفِّذ، فلا شراء من غيره
      if (e instanceof ProviderHttpError && e.status === 409) return unconfirmed(req.idempotencyKey, 'HTTP 409 on order');
      if (e instanceof ProviderHttpError && e.status !== null && e.status < 500) {
        // رفض صريح لم يُشترَ فيه شيء (400 رصيد أو حقل، 401/403 مفتاح أو اشتراك، 404، 429)
        return fail(errorCodeOf(e), e.message, true, { httpStatus: e.status, code: supplierCode(e.body) });
      }
      return this.toSubmitFailure(err, req.idempotencyKey);
    }
    const order = res?.order;
    if (res?.ok !== true || !order || !orderIdOf(order)) {
      // 2xx بلا طلب واضح: لا يُعرف هل خُصم الرصيد، فيُعامل «غير مؤكد» ويُعاد بالمفتاح نفسه
      return unconfirmed(req.idempotencyKey, 'order response without an order id');
    }
    return this.toOutcome(order, sku.kind, unitPriceOf(order, req.quantity) ?? offer.price);
  }

  async checkStatus(providerRef: string, creds: ProviderCredentials): Promise<FulfilOutcome> {
    if (!/^ord-\d+$/.test(providerRef)) return this.lookupFailed(providerRef, new Error('not a FazerCards order id'));
    try {
      const res = await this.get<{ ok?: unknown; order?: FazerOrder }>(creds, `/orders/${providerRef}`);
      if (res?.ok !== true || !res.order) return this.lookupFailed(providerRef, new Error('order response without an order'));
      return this.toOutcome({ ...res.order, id: providerRef });
    } catch (err) {
      return this.lookupFailed(providerRef, err);
    }
  }

  async getBalance(creds: ProviderCredentials) {
    const res = await this.get<{ ok?: unknown; balance?: unknown; currency?: unknown }>(creds, '/balance');
    const balance = num(res?.balance);
    if (res?.ok !== true || balance === undefined) {
      throw new ProviderHttpError('FazerCardsAdapter balance response without a balance', 200, null, false);
    }
    return { balance, currency: str(res.currency) || 'USD' };
  }

  async healthCheck(creds: ProviderCredentials) {
    try {
      await this.getBalance(creds);
      return true;
    } catch {
      return false;
    }
  }

  /** `unitPrice` (ما دفعناه في القطعة) يبقى في raw لحساب صرف اليوم. الرموز لا تدخل raw أبدًا. */
  private toOutcome(order: FazerOrder, skuKind?: FazerKind, unitPrice?: number): FulfilOutcome {
    const ref = orderIdOf(order) ?? 'unknown';
    const status = str(order.status).toLowerCase();
    const kind = str(order.kind) || (skuKind === 'gc' ? 'gift_card' : skuKind === 'gk' ? 'game_key' : skuKind === 'tu' ? 'topup' : '');
    const failReason = order.fail_reason ?? order.failReason ?? null;
    const raw = {
      order_id: ref, status, kind,
      ...(failReason && { fail_reason: String(failReason).slice(0, 300) }),
      ...(unitPrice !== undefined && Number.isFinite(unitPrice) && { unitPrice }),
    };
    switch (status) {
      case 'completed': {
        const codes = [...codesOf(order.cards), ...codesOf(order.keys)];
        if (codes.length) {
          return { status: 'DELIVERED', providerRef: ref, results: codes.map((value): DeliveredResult => ({ resultType: 'code', value })), raw };
        }
        // بطاقة أو مفتاح (أو نوع غير معروف) «مكتمل» بلا رمز: لا تسليم بلا رمز؛ يُسأل عنه لاحقًا
        if (kind !== 'topup') return { status: 'PENDING', providerRef: ref, raw };
        return { status: 'DELIVERED', providerRef: ref, results: [{ resultType: 'message', value: 'تم الشحن مباشرة إلى الحساب.' }], raw };
      }
      case 'failed':
      case 'refund':
        // فشل الطلب عند المورّد ورُدّ المبلغ إلى رصيدنا: رفض نهائي لهذا المفتاح
        return fail(
          status === 'refund' ? 'supplier_refund' : 'supplier_failed',
          failReason ? String(failReason).slice(0, 300) : `FazerCards order ${status}`,
          false,
          raw,
        );
      default:
        // created / processing وأي حالة غير معروفة: ننتظر
        return { status: 'PENDING', providerRef: ref, raw };
    }
  }
}

const KIND_BY_NAME: Record<string, FazerKind> = { giftcards: 'gc', gc: 'gc', topups: 'tu', tu: 'tu', gamekeys: 'gk', gk: 'gk' };

function str(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

function offersOf(list: unknown, idKey: string): FazerOffer[] {
  if (!Array.isArray(list)) return [];
  const out: FazerOffer[] = [];
  for (const o of list as Array<Record<string, unknown>>) {
    const id = str(o?.[idKey]);
    // عرض بلا معرّف «غير مضبوط عند المورّد ولا يُطلب» (الوثائق)
    if (!id) continue;
    const stock = num(o.stock);
    const min = num(o.min_order_quantity);
    const max = num(o.max_order_quantity);
    out.push({
      id, name: str(o.name), price: num(o.price_usd) ?? NaN,
      ...(stock !== undefined && { stock }),
      ...(min !== undefined && { min }),
      ...(max !== undefined && { max }),
    });
  }
  return out;
}

/** عروض فئة بصيغة كتالوج اللوحة والتصدير. */
export function catalogOffersOf(c: FazerCategory, r: FazerOffers): CatalogOffer[] {
  const needsServer = r.fields.some((f) => /server|zone/i.test(f.key));
  const region = r.region ?? c.region;
  const platform = r.platform ?? c.platform;
  return r.offers.map((o) => ({
    sku: fazerSku(c.kind, c.id, o.id),
    productId: c.id,
    productName: r.name || c.name,
    offerName: o.name,
    price: o.price,
    currency: 'USD',
    inStock: stockFits(o, 1),
    needsPlayerId: c.kind === 'tu',
    needsServer,
    ...(region && { region }),
    ...(platform && { platform }),
  }));
}

/** المخزون المعلن يكفي الكمية، والكمية داخل حدّي الطلب عند المورّد. عروض الشحن بلا مخزون معلن. */
function stockFits(o: FazerOffer, qty: number): boolean {
  if (o.stock !== undefined && o.stock < qty) return false;
  if (o.min !== undefined && qty < o.min) return false;
  if (o.max !== undefined && o.max > 0 && qty > o.max) return false;
  return true;
}

/**
 * حواجز السعر كما في GamesDrop، لكن retryable: FazerCards بلا بحث بمرجعنا، فقد تأتي هذه الفحوص عند إعادة
 * إرسال طلب ربما نُفِّذ، ولا يجوز أن يُغلق البند بسببها. في المحاولة الأولى لم يُشترَ شيء، فالانتقال إلى
 * مورّد آخر (بحواجزه هو) آمن.
 */
function priceCheck(price: number, req: FulfilRequest): FulfilOutcome | null {
  if (!Number.isFinite(price) || price <= 0) return fail('bad_quote', 'FazerCards returned no usable price', true);
  if (req.saleCeiling !== undefined && price > req.saleCeiling) {
    return fail('below_sale_price', `Supplier price ${price} is above what the customer paid (${req.saleCeiling} per unit)`, true, { price });
  }
  if (req.maxUnitCost !== undefined && req.maxUnitCost > 0 && price > req.maxUnitCost * 1.005) {
    return fail('price_above_cost', `Supplier price ${price} is above the agreed cost ${req.maxUnitCost}`, true, { price });
  }
  return null;
}

/** حقول الزبون كما يطلبها المورّد: المفتاح نفسه إن وُجد عندنا، وإلا معرّف اللاعب أو الخادم بأسمائنا المعتادة. */
function fieldValues(fields: FazerField[], inputs: Record<string, string>): { values: Record<string, string> } | { missing: string } {
  const values: Record<string, string> = {};
  for (const f of fields) {
    let v: string | undefined = inputs[f.key]?.trim();
    if (!v && /server|zone/i.test(f.key)) v = pick(inputs, SERVER_KEYS);
    else if (!v && /(player|user|uid|login|account|^id$|_id$)/i.test(f.key)) v = pick(inputs, USER_ID_KEYS);
    if (!v) return { missing: f.key };
    values[f.key] = v;
  }
  return { values };
}

function pick(inputs: Record<string, string>, keys: string[]) {
  for (const k of keys) {
    const v = inputs[k]?.trim();
    if (v) return v;
  }
  return undefined;
}

/** الرموز المسلّمة: `cards` للبطاقات و`keys` للمفاتيح، مصفوفة نصوص (وتُقبل كائنات فيها code/key/pin احتياطًا). */
function codesOf(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    if (typeof x === 'string' && x.trim()) out.push(x.trim());
    else if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>;
      const c = [o.code, o.key, o.pin, o.value].find((y): y is string => typeof y === 'string' && y.trim() !== '');
      if (c) out.push(c.trim());
    }
  }
  return out;
}

function orderIdOf(o: FazerOrder): string | undefined {
  const id = str(o.id) || str(o.order_id);
  return /^ord-\d+$/.test(id) ? id : undefined;
}

function unitPriceOf(o: FazerOrder, quantity: number): number | undefined {
  const per = num(o.price_usd_per_unit) ?? num(o.price_usd_per_key);
  if (per !== undefined && per > 0) return per;
  const total = num(o.price_usd);
  return total !== undefined && total > 0 && quantity > 0 ? total / quantity : undefined;
}

/** رمز المورّد القصير من جسم الخطأ (`code`)، دون أي نص حر. */
function supplierCode(body: unknown): string | null {
  const c = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
  return typeof c === 'string' && /^[a-z0-9_]{1,40}$/i.test(c) ? c.toLowerCase() : null;
}

function errorCodeOf(e: ProviderHttpError): string {
  const c = supplierCode(e.body);
  return c ? `fazer_${c}` : `http_${e.status}`;
}

function unconfirmed(idempotencyKey: string, note: string): FulfilOutcome {
  const ref = `${UNCONFIRMED_REF_PREFIX}${idempotencyKey}`;
  return { status: 'PENDING', providerRef: ref, raw: { order_id: ref, note } };
}

function fail(errorCode: string, errorMessage: string, retryable: boolean, raw: unknown = null): FulfilOutcome {
  return { status: 'FAILED', errorCode, errorMessage, retryable, raw };
}
