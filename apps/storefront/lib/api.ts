import type {
  AppNotification,
  BestSeller,
  MyCode,
  PriceWatch,
  Rates,
  ReviewSummary,
  SavedInput,
  StoreStats,
  SupportTicket,
  Banner,
  Category,
  Currency,
  Game,
  ManualAccount,
  Me,
  Order,
  Paginated,
  Cursored,
  Product,
  Quote,
  TokenPair,
} from './types';
import { getLang, tNow } from './i18n';
import { withRef } from './ref-store';

/**
 * In French or English the catalogue shows the English names: products carry
 * nameAr and nameEn, and the rest of the store reads nameAr. Swapping here
 * once keeps every card, cart line and brand title in the visitor's language.
 */
export type CardBrand = { key: string; nameAr: string; nameEn: string; imageUrl: string | null; count: number };
/** منطقة تفعيل: GLOBAL، EU، ROW، أو رمز دولة (يُعرض بعلمها). */
export type Area = { code: string; nameAr: string; nameEn: string; count: number };
export type BrandAreas = { key: string; nameAr: string | null; nameEn: string | null; areas: Area[] };

/** الكلمات العامة في أسماء الموردين الإنجليزية بالفرنسية («Google Play gift card 10 EUR» ← «carte cadeau»). */
const FR_WORDS: [RegExp, string][] = [
  [/\bgift cards?\b/gi, 'carte cadeau'],
  [/\bMobile top-up\b/g, 'Recharge mobile'],
  [/\btop-up\b/gi, 'recharge'],
  [/\bSteam key\b/g, 'clé Steam'],
  [/\bXbox key\b/g, 'clé Xbox'],
  [/\bsubscription\b/gi, 'abonnement'],
  [/\b(\d+) Months?\b/g, '$1 mois'],
  [/\bDiamonds\b/g, 'diamants'],
  [/\bCoins\b/g, 'pièces'],
];

export function frenchName(name: string): string {
  return FR_WORDS.reduce((s, [re, to]) => s.replace(re, to), name);
}

function localizeProduct(p: Product): Product {
  if (getLang() === 'ar') return p;
  const shown = p.nameEn || p.nameAr;
  return {
    ...p,
    sourceNameAr: p.nameAr,
    nameAr: getLang() === 'fr' ? frenchName(shown) : shown,
    category: p.category && { ...p.category, nameAr: p.category.nameEn || p.category.nameAr },
    game: p.game && { ...p.game, nameAr: p.game.nameEn || p.game.nameAr },
  };
}

/** الاسم العربي الأصلي للمنتج حتى بعد استبداله بالاسم الإنجليزي للعرض (ما يُحفظ في السلّة). */
export function arabicName(p: Product): string {
  return p.sourceNameAr || p.nameAr || p.nameEn;
}

/**
 * Storefront API client for the public Patron API (/api/v1).
 * BASE is inlined at build time from NEXT_PUBLIC_API_URL (see Dockerfile);
 * falls back to a local API for development.
 */
export const BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000/api/v1';

const ACCESS_KEY = 'patron_access';
const REFRESH_KEY = 'patron_refresh';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    /** The whole error body, for details beyond the message (e.g. which cart line). */
    public body?: Record<string, unknown>,
    /** مهلة Retry-After بالمللي ثانية حين يرسلها الخادم (429، 503). */
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}

// ---- token storage (per-browser; wrapped so SSR / private mode never throws) ----
export function getAccess(): string | null {
  try {
    return localStorage.getItem(ACCESS_KEY);
  } catch {
    return null;
  }
}
function getRefresh(): string | null {
  try {
    return localStorage.getItem(REFRESH_KEY);
  } catch {
    return null;
  }
}
export function storeTokens(t: TokenPair) {
  try {
    localStorage.setItem(ACCESS_KEY, t.accessToken);
    localStorage.setItem(REFRESH_KEY, t.refreshToken);
  } catch {
    /* ignore */
  }
}
export function clearTokens() {
  try {
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
  } catch {
    /* ignore */
  }
}
export function isAuthed(): boolean {
  return !!getAccess();
}

function idempotencyKey(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

type Opts = {
  method?: string;
  body?: unknown;
  auth?: boolean;
  idempotent?: boolean;
  retry?: boolean;
};

/*
 * Cold starts. On the hosting free tier the API sleeps after ~15 idle minutes
 * and takes up to a minute to wake. While it does, requests fail at the
 * network level or get a non-JSON gateway page. GETs are safe to repeat, so
 * they are retried with backoff for about 75s, and the shop shows a "waking
 * up" banner (WakeBanner) instead of an error. Writes are never auto-retried.
 */
export const WAKING_EVENT = 'patron-api-waking';
const WAKE_DELAYS_MS = [1500, 2500, 4000, 6000, 8000, 10000, 10000, 10000, 12000, 12000];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Several requests can be waiting at once; the banner shows while any is.
let waiting = 0;
function setWaiting(delta: 1 | -1) {
  waiting = Math.max(0, waiting + delta);
  try {
    window.dispatchEvent(new CustomEvent(WAKING_EVENT, { detail: waiting > 0 }));
  } catch {
    /* SSR */
  }
}

async function fetchWaking(url: string, init: RequestInit, retryable: boolean): Promise<Response> {
  let counted = false;
  try {
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      try {
        res = await fetch(url, init);
      } catch {
        res = null; // network error: asleep, or offline
      }
      const gatewayPage =
        res !== null && res.status >= 502 && res.status <= 504 && !(res.headers.get('content-type') ?? '').includes('json');
      if (res !== null && !gatewayPage) return res;
      if (!retryable || attempt >= WAKE_DELAYS_MS.length) {
        throw new ApiError(0, tNow('تعذّر الاتصال بالخادم. تحقّق من اتصالك بالإنترنت ثم حدّث الصفحة.'));
      }
      if (!counted) {
        counted = true;
        setWaiting(1);
      }
      await sleep(WAKE_DELAYS_MS[attempt]);
    }
  } finally {
    if (counted) setWaiting(-1);
  }
}

export async function request<T>(path: string, opts: Opts = {}): Promise<T> {
  const { method = 'GET', body, auth = false, idempotent = false, retry = true } = opts;
  const headers: Record<string, string> = { Accept: 'application/json' };
  // a file goes as multipart; the browser sets the boundary itself
  const form = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && !form) headers['Content-Type'] = 'application/json';
  if (idempotent) headers['Idempotency-Key'] = idempotencyKey();
  const sentToken = auth ? getAccess() : null;
  if (sentToken) headers['Authorization'] = `Bearer ${sentToken}`;
  // زائر بلا جلسة: طلب يخصّ الحساب يُرفض هنا دون الخادم (لا 401 في السجلات ولا تحويل إلى الدخول)،
  // والصفحات الشخصية نفسها ترسله إلى /login عبر AuthGate
  if (auth && !sentToken && !getRefresh()) {
    throw new ApiError(401, tNow('سجّل الدخول أولًا.'), 'SIGN_IN_REQUIRED');
  }

  const res = await fetchWaking(
    `${BASE}${path}`,
    {
      method,
      headers,
      body: form ? (body as FormData) : body !== undefined ? JSON.stringify(body) : undefined,
      // the public catalogue may come from the browser cache (the API keeps it a minute);
      // anything about the customer always goes to the server
      cache: method === 'GET' && !auth && path.startsWith('/catalog/') ? 'default' : 'no-store',
    },
    method === 'GET',
  );

  // transparent refresh once on 401 for authed requests
  if (res.status === 401 && auth && retry) {
    // طلب آخر (أو تبويب آخر) جدّد الجلسة أثناء هذا الطلب: نعيده بالرمز الجديد دون تجديد ثانٍ
    const now = getAccess();
    const refreshed = now && now !== sentToken ? 'ok' : await tryRefresh();
    if (refreshed === 'ok') return request<T>(path, { ...opts, retry: false });
    // تعذّر الاتصال (الخادم يُعاد تشغيله أو الشبكة ضعيفة): الجلسة باقية، لا نُخرج الزبون
    if (refreshed === 'offline') throw new ApiError(0, tNow('تعذّر الاتصال بالخادم. تحقّق من اتصالك بالإنترنت ثم حدّث الصفحة.'));
    // the session is over (signed out elsewhere, or expired): sign in again and come back here
    signInAgain();
    throw new ApiError(401, tNow('انتهت جلستك. سجّل الدخول من جديد.'));
  }

  if (res.status === 204) return undefined as T;

  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    const d = (data ?? {}) as { message?: string | string[]; error?: string };
    const msg = Array.isArray(d.message)
      ? d.message.join(getLang() === 'ar' ? '، ' : ', ')
      : d.message || d.error || tNow('خطأ {status}', { status: res.status });
    throw new ApiError(
      res.status,
      msg,
      d.error,
      typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : undefined,
      retryAfterMs(res.headers.get('retry-after')),
    );
  }
  return data as T;
}

/** Retry-After بالثواني أو بتاريخ HTTP، إلى مللي ثانية (undefined إن غاب أو لم يُفهم). */
function retryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

function signInAgain() {
  try {
    const here = location.pathname + location.search;
    if (!location.pathname.startsWith('/login')) location.assign(`/login?next=${encodeURIComponent(here)}`);
  } catch {
    /* SSR */
  }
}

/**
 * تجديد الجلسة مرة واحدة مهما كثرت الطلبات المرفوضة معًا: عند فتح المتجر بعد غياب تُرفض عدة طلبات
 * في اللحظة نفسها، ولو جدّد كلٌّ منها بالرمز القديم لظنّ الخادم أنه مسروق وأنهى الجلسة.
 * بين التبويبات يمنع قفل المتصفح (navigator.locks) التجديد المزدوج، ومن وجد الرمز قد تغيّر يكتفي به.
 * الرموز تُمسح فقط إن رفضها الخادم (401/403)، لا عند انقطاع الاتصال.
 */
type Refresh = 'ok' | 'ended' | 'offline';
let refreshing: Promise<Refresh> | null = null;

function tryRefresh(): Promise<Refresh> {
  if (refreshing) return refreshing;
  const before = getRefresh();
  const run = () => refreshOnce(before);
  let locks: LockManager | undefined;
  try {
    locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  } catch {
    locks = undefined;
  }
  const lockManager = locks;
  const p: Promise<Refresh> = lockManager ? (async () => await lockManager.request('patron-refresh', run))() : run();
  const shared = p.finally(() => {
    refreshing = null;
  });
  refreshing = shared;
  return shared;
}

async function refreshOnce(before: string | null): Promise<Refresh> {
  const refreshToken = getRefresh();
  if (!refreshToken) return 'ended';
  // تبويب آخر جدّد قبلنا: رموزه الجديدة في التخزين المشترك
  if (before && refreshToken !== before) return 'ok';
  try {
    const t = await request<TokenPair>('/auth/refresh', { method: 'POST', body: { refreshToken }, retry: false });
    storeTokens(t);
    return 'ok';
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      clearTokens();
      return 'ended';
    }
    return 'offline';
  }
}

const qs = (params: Record<string, string | number | boolean | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '' && v !== null) sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
};

/** Wake a sleeping API early (a retried GET), before a POST that is not retried. */
export function warmUp() {
  request('/health/live').catch(() => undefined);
}

// ─────────────── auth ───────────────
export const auth = {
  async login(email: string, password: string) {
    const t = await request<TokenPair>('/auth/login', { method: 'POST', body: { email, password } });
    storeTokens(t);
    return t;
  },
  async logout() {
    const refreshToken = getRefresh();
    try {
      if (refreshToken) await request('/auth/logout', { method: 'POST', body: { refreshToken } });
    } finally {
      clearTokens();
    }
  },
  me() {
    return request<Me>('/auth/me', { auth: true });
  },
  /** WhatsApp sign-in: a new number signs straight in; a verified one needs the code the shop sends. */
  async phoneStart(body: { phone: string; fullName?: string }) {
    const res = await request<({ status: 'SIGNED_IN' } & TokenPair) | { status: 'CODE_REQUIRED' }>(
      '/auth/phone/start',
      // the ?ref code a visitor came with: kept by the server only when this creates the account
      { method: 'POST', body: withRef(body) },
    );
    if (res.status === 'SIGNED_IN') storeTokens(res);
    return res.status;
  },
  async phoneLogin(phone: string, code: string) {
    const t = await request<TokenPair>('/auth/phone/login', { method: 'POST', body: { phone, code } });
    storeTokens(t);
    return t;
  },
  requestPhoneCode(phone?: string) {
    return request<{ status: 'SENT' | 'VERIFIED'; phone: string }>('/auth/phone/request-code', {
      method: 'POST',
      body: phone ? { phone } : {},
      auth: true,
    });
  },
  verifyPhone(code: string) {
    return request<{ message: string }>('/auth/phone/verify', { method: 'POST', body: { code }, auth: true });
  },
};

// ─────────────── catalog (public) ───────────────
export type PrepaidPreviewCard = { network: 'Visa' | 'Mastercard' | 'American Express'; name: string; face: number; faceMax: number | null; currency: string; productId?: string; country?: string | null; region?: string | null; mauritania?: 'allowed' | 'blocked' | 'unknown'; available?: boolean };
export const catalog = {
  prepaidCards(market: 'MR' | 'GLOBAL' = 'MR') {
    return request<{ status: 'review'; market: 'MR' | 'GLOBAL'; cards: PrepaidPreviewCard[] }>('/catalog/prepaid-cards' + qs({ market }));
  },
  currencies() {
    return request<Currency[]>('/catalog/currencies');
  },
  categories() {
    return request<Category[]>('/catalog/categories');
  },
  games(params: { categoryId?: string; isFeatured?: boolean; search?: string; page?: number; limit?: number } = {}) {
    return request<Paginated<Game>>(`/catalog/games${qs(params)}`);
  },
  game(idOrSlug: string) {
    return request<Game>(`/catalog/games/${encodeURIComponent(idOrSlug)}`);
  },
  products(
    params: {
      categoryId?: string;
      gameId?: string;
      type?: string;
      isFeatured?: boolean;
      search?: string;
      currency?: string;
      page?: number;
      limit?: number;
      after?: string;
      match?: 'prefix';
      /** رابط قسم (slug): منتجات هذا القسم وحده، مثل `pc-keys`. */
      category?: string;
      /** روابط أقسام (slug) تُستبعد من النتائج، مفصولة بفواصل (حتى 6)، مثل `pc-keys,intl-cards`. */
      excludeCategory?: string;
      /** علامة بطاقة في قسم البطاقات (كل بطاقات أديداس مثلًا). */
      brand?: string;
      /** منطقة تفعيل واحدة من العلامة (GLOBAL، EU، AU…). */
      area?: string;
      /** رابط لعبة (slug): منتجاتها وحدها (الخادم الأقدم يتجاهله أو يرفضه). */
      game?: string;
      /** عرض المتجر: الحقول التي يقرؤها المتجر فقط، بصفحة حتى 1000 (الخادم الأقدم يرفضه بـ 400). */
      view?: 'store';
    } = {},
  ) {
    return request<Paginated<Product>>(`/catalog/products${qs(params)}`).then((r) => ({
      ...r,
      data: r.data.map(localizeProduct),
    }));
  },
  /** علامات قسم البطاقات: بطاقة واحدة لكل علامة مع عدد بطاقاتها. */
  cardBrands(params: { category: string; search?: string; page?: number; limit?: number }) {
    return request<Paginated<CardBrand>>(`/catalog/card-brands${qs(params)}`).then((r) => ({
      ...r,
      data: r.data.map((b) => (getLang() === 'ar' ? b : { ...b, nameAr: b.nameEn || b.nameAr })),
    }));
  },
  /** مناطق علامة واحدة: العالمي وأوروبا أولًا ثم الدول، مع عدد ما في كل منطقة. */
  brandAreas(category: string, key: string) {
    return request<BrandAreas>(`/catalog/card-brands/${encodeURIComponent(key)}/areas${qs({ category })}`).then((r) =>
      getLang() === 'ar'
        ? r
        : { ...r, nameAr: r.nameEn || r.nameAr, areas: r.areas.map((a) => ({ ...a, nameAr: a.nameEn || a.nameAr })) },
    );
  },
  product(idOrSku: string, currency?: string) {
    return request<Product>(`/catalog/products/${encodeURIComponent(idOrSku)}${qs({ currency })}`).then(localizeProduct);
  },
  banners() {
    return request<Banner[]>('/catalog/banners');
  },
};

// ─────────────── checkout / orders / payments (customer) ───────────────
export const shop = {
  quote(body: {
    items: { productId: string; quantity: number; inputs?: { key: string; value: string }[] }[];
    currency?: string;
    couponCode?: string;
  }) {
    return request<Quote>('/checkout/quotes', { method: 'POST', body, auth: true });
  },
  createOrder(quoteId: string) {
    return request<Order>('/checkout/orders', { method: 'POST', body: { quoteId }, auth: true, idempotent: true });
  },
  order(id: string) {
    return request<Order>(`/orders/${id}`, { auth: true });
  },
  orders(params: { cursor?: string; limit?: number; status?: string } = {}) {
    return request<Cursored<Order>>(`/orders${qs(params)}`, { auth: true });
  },
  reveal(itemId: string) {
    return request<{ resultType: string; value: string; deliveredAt?: string }[]>(
      `/orders/items/${itemId}/reveal`,
      { method: 'POST', auth: true },
    );
  },
  paymentMethods() {
    return request<string[]>('/payments/methods');
  },
  pay(orderId: string, gateway: string, returnUrl?: string) {
    return request<{ paymentId: string; status: string; gatewayRef?: string; redirectUrl?: string }>('/payments', {
      method: 'POST',
      body: { orderId, gateway, returnUrl },
      auth: true,
      idempotent: true,
    });
  },
  /** The shop's own WhatsApp number (null when the owner has not set one). */
  info() {
    return request<{ supportWhatsapp: string | null }>('/shop/info');
  },
  manualAccounts() {
    return request<{ accounts: ManualAccount[]; note: string | null }>('/payments/manual-accounts');
  },
  /** The screenshot of the transfer; required before reporting it. */
  uploadProof(paymentId: string, image: Blob) {
    const body = new FormData();
    body.append('file', image, 'receipt.jpg');
    return request<{ proofId: string }>(`/payments/${paymentId}/proof`, { method: 'POST', body, auth: true });
  },
  submitTransfer(paymentId: string, body: { accountId: string; payerPhone: string; reference?: string; payerName?: string }) {
    return request<{ paymentId: string; status: string }>(`/payments/${paymentId}/transfer`, {
      method: 'POST',
      body,
      auth: true,
    });
  },
  confirmPayment(paymentId: string) {
    return request<{ status: string }>(`/payments/${paymentId}/confirm`, { method: 'POST', auth: true });
  },
  wallet() {
    return request<{ currencyCode: string; balance: string; currency?: Currency }[]>('/wallet', { auth: true });
  },
};

// ─────────────── the 50 additions (docs/api-contract-50.md) ───────────────

/** Public store facts: best sellers, trust numbers, exchange rates, reviews. */
export const store = {
  bestSellers(limit = 8) {
    return request<BestSeller[]>(`/catalog/best-sellers${qs({ limit })}`);
  },
  stats() {
    return request<StoreStats>('/catalog/stats');
  },
  rates() {
    return request<Rates>('/catalog/rates');
  },
  reviews(productIds: string[]) {
    return request<ReviewSummary>(`/catalog/reviews${qs({ productIds: productIds.join(',') })}`);
  },
};

/** The signed-in customer's own data. */
export const me = {
  updateProfile(body: { fullName?: string; country?: string; city?: string; locale?: string; defaultCurrency?: string }) {
    return request<Me>('/users/me', { method: 'PATCH', body, auth: true });
  },
  savedInputs(gameId?: string) {
    return request<SavedInput[]>(`/me/saved-inputs${qs({ gameId })}`, { auth: true });
  },
  saveInput(body: { gameId: string; label?: string; values: Record<string, string> }) {
    return request<SavedInput>('/me/saved-inputs', { method: 'POST', body, auth: true });
  },
  deleteInput(id: string) {
    return request<{ deleted: true }>(`/me/saved-inputs/${id}`, { method: 'DELETE', auth: true });
  },
  favorites() {
    return request<string[]>('/me/favorites', { auth: true });
  },
  addFavorite(brandKey: string) {
    return request<{ brandKey: string }>(`/me/favorites/${encodeURIComponent(brandKey)}`, { method: 'PUT', auth: true });
  },
  removeFavorite(brandKey: string) {
    return request<{ deleted: true }>(`/me/favorites/${encodeURIComponent(brandKey)}`, { method: 'DELETE', auth: true });
  },
  watches() {
    return request<PriceWatch[]>('/me/watches', { auth: true });
  },
  watch(productId: string, kind: 'price' | 'stock') {
    return request<PriceWatch>('/me/watches', { method: 'POST', body: { productId, kind }, auth: true });
  },
  unwatch(id: string) {
    return request<{ deleted: true }>(`/me/watches/${id}`, { method: 'DELETE', auth: true });
  },
  notifications(page = 1, limit = 20) {
    return request<Paginated<AppNotification>>(`/notifications${qs({ page, limit })}`, { auth: true });
  },
  unreadCount() {
    return request<{ count: number }>('/notifications/unread-count', { auth: true });
  },
  markRead(ids?: string[]) {
    return request<{ updated: number }>('/notifications/read', { method: 'POST', body: ids ? { ids } : {}, auth: true });
  },
  codes() {
    return request<MyCode[]>('/me/codes', { auth: true });
  },
  reviewed() {
    return request<string[]>('/me/reviews', { auth: true });
  },
  review(body: { orderItemId: string; rating: number; comment?: string }) {
    return request<{ id: string }>('/reviews', { method: 'POST', body, auth: true });
  },
  tickets() {
    return request<SupportTicket[]>('/support/tickets', { auth: true });
  },
  openTicket(body: { orderId?: string; subject: string; message: string }) {
    return request<SupportTicket>('/support/tickets', { method: 'POST', body, auth: true });
  },
  walletTransactions() {
    return request<Paginated<{ id: string; type: string; amount: string; currencyCode: string; balanceAfter?: string; description?: string | null; createdAt: string }>>(
      '/wallet/transactions',
      { auth: true },
    );
  },
};

