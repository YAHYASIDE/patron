/**
 * The contract every external provider must satisfy.
 *
 * Fulfilment code never knows which provider it is talking to — it resolves an
 * adapter from the registry by code. Adding FoxReload, or a third provider next
 * quarter, is a new class plus a database row: no `if (provider === ...)`
 * anywhere in the order pipeline.
 */

export interface ProviderCredentials {
  baseUrl: string;
  apiKey: string;
  apiSecret?: string;
  config?: Record<string, unknown>;
  timeoutMs: number;
}

/**
 * بادئة مرجع طلب أُرسل إلى المورّد ولم يُعرف مصيره (مهلة أو 5xx). يحلّه
 * ProviderEngine.pollItem بإعادة الطلب نفسه بالمفتاح نفسه، لا بالشراء من مورّد آخر.
 */
export const UNCONFIRMED_REF_PREFIX = 'unconfirmed:';

/**
 * رمز سطر «status» يسجّله الموظف حين يؤكد المورّد أنه لم ينفّذ طلبًا معلّقًا: يُغلق الطلب
 * المفتوح عند المورّد، ويُجدّد مفتاح عدم التكرار للشراء التالي كما بعد رفض صريح.
 */
export const STAFF_CLOSED_CODE = 'supplier_closed_by_staff';

export interface FulfilRequest {
  /**
   * ثابت لكل بند ومورّد عبر إعادة المحاولات (لا يتغيّر إلا بعد رفض صريح من المورّد).
   * Providers use it to dedupe retries.
   */
  idempotencyKey: string;
  providerSku: string;
  quantity: number;
  /** Customer-supplied fields (player_id, zone_id, email ...), decrypted. */
  inputs: Record<string, string>;
  reference: string; // our order item id, for support tickets
  /**
   * The most we agreed to pay per unit (product_providers.providerCost, in the
   * provider's currency). Adapters that quote a live price must refuse to buy
   * above it, so a supplier price rise can never turn a sale into a loss.
   */
  maxUnitCost?: number;
  /**
   * ما دفعه الزبون في القطعة محوّلًا إلى عملة الأساس ناقص سنت: حدّ صارم بلا هامش تقريب.
   * المورّد ذو السعر اللحظي يرفض الشراء فوقه بالسبب `below_sale_price`.
   */
  saleCeiling?: number;
}

/**
 * حقول اختيارية في `raw` يقرؤها المحرّك من أي مورّد:
 * - `unitPrice`: ما خصمه المورّد فعلًا في القطعة (لحساب صرف اليوم).
 * - `priceAboveCap: true`: خُصم أكثر من الحد بعد قبول الطلب (السعر ارتفع بين التسعير والشراء). يُسلَّم
 *   الطلب، ثم يوقف المحرّك ربط هذا المنتج بالمورّد وينبّه المالك تنبيهًا عاجلًا.
 * - `accountRefusal: true` (مع FAILED): المفتاح أو المحفظة مرفوضان للحساب كله؛ يعلّم المحرّك المورّد متعثّرًا وينبّه.
 * - `needsStaff`: نص عربي لحالة عالقة تحتاج موظفًا (اكتمل بلا رموز، أو لم يُعثر على طلب غير مؤكد)؛ ينبّه
 *   المحرّك مرة واحدة لكل بند.
 */
export type FulfilOutcome =
  | { status: 'DELIVERED'; providerRef: string; results: DeliveredResult[]; raw: unknown }
  /** Accepted but not yet complete — the engine will poll or await a webhook. */
  | { status: 'PENDING'; providerRef: string; raw: unknown }
  | { status: 'FAILED'; errorCode: string; errorMessage: string; retryable: boolean; raw: unknown };

export interface DeliveredResult {
  resultType: 'code' | 'serial' | 'receipt' | 'message';
  value: string;
}

/**
 * سعر القطعة الواحدة عند المورّد الآن، بلا أي شراء. `ok: false` بسبب نهائي (`not_found`، `out_of_stock`،
 * `blocked`، `mapping` = ربط المنتج بالمورّد لا يصلح للشراء) جواب صريح؛ `error` و`timeout`
 * و`unsupported` لا تثبت شيئًا.
 */
export type SupplierQuote =
  | { ok: true; cost: number; currency: 'USD' }
  | { ok: false; reason: SupplierQuoteFailure };
export type SupplierQuoteFailure = 'not_found' | 'out_of_stock' | 'blocked' | 'mapping' | 'error' | 'timeout' | 'unsupported';

export interface ProviderAdapter {
  readonly code: string;

  /**
   * يسعّر المورّد لحظيًا ويرفض بنفسه الشراء فوق `maxUnitCost` و`saleCeiling`.
   * غير ذلك فالسعر هو التكلفة المتفق عليها، ويتحقق المحرّك منها قبل الإرسال.
   */
  readonly quotesLivePrice?: boolean;

  /**
   * «غير موجود» (order_not_found) عند السؤال بمفتاحنا يُعدّ تأكيدًا أن الطلب لم يُنفَّذ فقط بعد هذه المدة
   * منذ الإرسال وبعد إجابات متتالية (ProviderEngine.notFound). غير معرَّف: لا يُحرَّر الطلب بـ«غير موجود»
   * أبدًا ويبقى حتى يحسمه المورّد أو الموظف (مثل Reloadly الذي قد يتأخر تقريره).
   */
  readonly notFoundFinalAfterMs?: number;

  /**
   * المحوّل يفهم لاحقة وقت الإرسال الأول في المفتاح (`<key>~t<ms>`) ويحذفها قبل الإرسال، فيحسب منها مهلة
   * إعادة الإرسال الآمنة (FazerCards). المحرّك يضيفها لنية شراء لم يصل ردّها من وقت كتابتها، وإلا لا يضيفها
   * أبدًا: محوّل لا يفهمها سيرسلها كما هي مفتاحًا جديدًا عند المورّد.
   */
  readonly marksFirstSend?: boolean;

  /**
   * سعر القطعة الآن عند المورّد بالدولار (قراءة فقط، لا تشتري ولا تُنشئ طلبًا). يستعمله المحرّك
   * لمقارنة المورّدين قبل الشراء، والطلب قبل الدفع ليتحقق أن مورّدًا يبيعه بأقل مما سيدفعه الزبون.
   * لا يرمي: خطأ الشبكة يعود `{ ok: false, reason: 'error' }`. `quantity` (افتراضيًا 1) يتحقق به
   * المورّد الذي يعرف مخزونه من كفاية الكمية؛ السعر دائمًا للقطعة الواحدة.
   */
  quote?(providerSku: string, creds: ProviderCredentials, quantity?: number): Promise<SupplierQuote>;

  /** Submit a fulfilment request. MUST be safe to call twice with the same key. */
  fulfil(req: FulfilRequest, creds: ProviderCredentials): Promise<FulfilOutcome>;

  /** Poll a previously accepted request. */
  checkStatus(providerRef: string, creds: ProviderCredentials, strictVoucher?: boolean): Promise<FulfilOutcome>;

  /**
   * سؤال المورّد عن طلب أُرسل بمفتاحنا ولم يُعرف مصيره، بلا أي شراء: لا تسعير ولا إنشاء طلب.
   * المورّد الذي يدعمه يُسأل به بدل إعادة الإرسال عند حلّ طلب «غير مؤكد».
   */
  lookupByKey?(idempotencyKey: string, creds: ProviderCredentials, strictVoucher?: boolean): Promise<FulfilOutcome>;

  /** Remaining credit with the provider, in the provider's own currency. */
  getBalance(creds: ProviderCredentials): Promise<{ balance: number; currency: string }>;

  /** Cheap liveness probe for the health checker. */
  healthCheck(creds: ProviderCredentials): Promise<boolean>;

  /** Verify an inbound webhook signature. Return null if unsupported. */
  verifyWebhook?(rawBody: string, headers: Record<string, string>, creds: ProviderCredentials): boolean;

  /** Map an inbound webhook to an outcome the engine understands. */
  parseWebhook?(payload: unknown): { providerRef: string; outcome: FulfilOutcome; eventId: string } | null;
}

/** One sellable offer in a supplier's catalog, as the owner sees it when linking a product. */
export interface CatalogOffer {
  /** What goes into product_providers.providerSku. */
  sku: string;
  /** منتج المورّد الذي تتجمّع تحته الفئات، إن أعطاه المورّد. */
  productId?: string;
  productName: string;
  offerName: string;
  price: number;
  currency: string;
  inStock: boolean;
  /** Direct top-up needing a player id (vs a code / gift card). */
  needsPlayerId: boolean;
  needsServer: boolean;
  region?: string;
  /** Activation in the shop's country: allowed | blocked | unverified | not_checked. */
  countryCompatibility?: string;
  /** المنصة كما يسمّيها المورّد (Steam، PlayStation، Mobile…). */
  platform?: string;
  /** مفاتيح حقول المستلم المطلوبة كما يسمّيها المورّد (Bulk Epin: player_id، server…). */
  requiredFields?: string[];
}

export interface ProviderAdapterCatalog {
  /** Search the supplier's catalog (read-only: buys nothing). */
  searchCatalog(
    creds: ProviderCredentials,
    q: { search?: string; category?: string; page?: number },
  ): Promise<{ total: number; offers: CatalogOffer[]; /** صفحة تالية (حين لا يعدّ `total` العروض نفسها). */ hasMore?: boolean }>;
  /**
   * A purchase the supplier documents as a test (no real stock, no real money),
   * proving the key and the order flow end to end.
   */
  testOrder(creds: ProviderCredentials, reference: string): Promise<FulfilOutcome>;
}

export function hasCatalog(a: ProviderAdapter): a is ProviderAdapter & ProviderAdapterCatalog {
  return typeof (a as Partial<ProviderAdapterCatalog>).searchCatalog === 'function';
}

export const PROVIDER_ADAPTER = Symbol('PROVIDER_ADAPTER');
