import { api } from '@/lib/api';
import { countryName } from '@/lib/countries';

/** Contract: apps/api/src/modules/providers (providers.controller, provider-setup.service). */
export type ProviderRow = { id: string; code: string; name: string; isActive: boolean; isHealthy: boolean; balance: string | number };

export type SupplierStatus = {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  connected: boolean;
  /** Why the last check failed (null when connected). */
  problem?: {
    reason: 'invalid_token' | 'forbidden' | 'timeout' | 'unreachable' | 'supplier_error' | 'unexpected';
    code: string | null;
  } | null;
  balance: { balance: number; currency: string } | null;
  lowBalanceAlert: number | null;
  dailyLimit: number | null;
  spentToday: number;
  countryCode: string;
  /** وضع التجربة عند المورّد (Reloadly sandbox). */
  sandbox?: boolean;
  linkedProducts: number;
};

/** المورّدون الذين يُربطون من اللوحة. */
export type SupplierCode = 'gamesdrop' | 'reloadly' | 'bulkepin' | 'fazercards';

export type CatalogOffer = {
  sku: string;
  productName: string;
  offerName: string;
  price: number;
  currency: string;
  inStock: boolean;
  needsPlayerId: boolean;
  needsServer: boolean;
  region?: string;
  countryCompatibility?: string;
  /** حقول المستلم المطلوبة بأسماء المورّد (Bulk Epin: player_id، server…). */
  requiredFields?: string[];
  linkedProductId: string | null;
};

export type SupplierLink = {
  id: string;
  productId: string;
  productName: string;
  productSku: string;
  sellPrice: number;
  sellCurrency: string;
  providerSku: string;
  providerCost: number;
  providerCurrency: string | null;
  margin: number | null;
  autoDelivery: boolean;
  /** سعر البيع مجمّد: الفحص اليومي لا يغيّره. */
  priceLocked?: boolean;
  /** أوقف المتجر الربط لأن المورّد خصم أكثر من الحد (يزول بإعادة تفعيل التسليم التلقائي). */
  capStop?: { at: string | null; orderNumber: string | null; unitPrice: number | null; cap: number | null; hidProduct?: boolean } | null;
};

export type ProductHit = { id: string; sku: string; nameAr: string };

export type DraftBrand = { key: string; label: string; linked: number; search: string };

export type GamesDropDraftPreview = {
  brand: string;
  search: string;
  anchors: number;
  excluded: number;
  duplicates: number;
  fingerprint: string;
  offers: Array<{
    offerId: string; title: string; cost: number; sell: number; maxCost: number;
    local: Record<'MRU' | 'DZD', string | null>;
  }>;
};

export type ActivationStatus =
  | 'already' | 'ready' | 'raise' | 'locked' | 'price_rose' | 'below_cost' | 'not_found' | 'out_of_stock' | 'blocked' | 'currency' | 'error';

export type ActivationPlan = {
  counts: Partial<Record<ActivationStatus, number>>;
  items: Array<{
    linkId: string; productId: string; sku: string; name: string; visible: boolean; offerId: string;
    maxCost: number; price: number | null; lowestSellUsd: number; status: ActivationStatus; detail: string | null;
    /** سعر البيع مجمّد بيد المالك: التفعيل لا يرفعه. */
    priceLocked?: boolean;
    /** عند «raise»: سعر البيع الجديد بالدولار وأقصى تكلفة، والأسعار الثابتة التي ستُرفع. */
    raise: { sellPrice: number; maxCost: number; fixed: Array<{ currencyCode: string; from: number; to: number }> } | null;
  }>;
};

/** ما حدث لمنتج في الفحص. rose وfrozen من فحوص القاعدة القديمة (قبل 18 ديسمبر 2026) وقد تبقى في آخر نتيجة. */
export type PriceWatchChange = {
  sku: string; name: string; productId: string;
  action: 'raised' | 'restored' | 'dropped' | 'stopped' | 'resumed' | 'thin' | 'locked_rose' | 'jump_stopped' | 'limit_raised' | 'rose' | 'frozen';
  from: number | null; to: number; sellUsd: number; sellUsdBefore?: number; marginPercent: number; locked?: boolean;
};
export type PriceWatchState = {
  enabled: boolean;
  minMarginPercent: number;
  running: boolean;
  lastRun: null | {
    at: string; finishedAt: string; trigger: 'schedule' | 'manual'; minMarginPercent: number;
    checked: number; ok: number; rose: number; limitRaised: number; unavailable: number; errors: number;
    raised?: number; dropped?: number; restored?: number; stopped?: number; resumed?: number; thin?: number; jumped?: number; stale?: number;
    /** القاعدة القديمة فقط. */
    frozen?: number;
    changes: PriceWatchChange[];
  };
};

export type CatalogImportState = {
  running: boolean;
  lastRun: null | { at: string; created: number; newGames: number; groups: number; remaining: number; skipped: number; failed: string[] };
  census: null | {
    at: string; total: number; canSell: number; alreadyLinked: number; notLinked: number; newProductGroups: number;
    newByCategory: Record<string, number>; newTopProducts: Record<string, number>;
  };
};

// ─── لوحة المورّدين ومقارنة الأسعار (supplier-board.controller) ───

/** بطاقة مورّد في القائمة: من قاعدة البيانات فقط (آخر رصيد وحالة محفوظين). */
export type SupplierCard = {
  id: string; code: string; name: string; isActive: boolean; isHealthy: boolean; lastHealthCheckAt: string | null;
  balance: number; currency: string | null; dailyLimit: number | null; sandbox: boolean;
  /** مورّد قديم غير مُختبر (ليس GamesDrop ولا Reloadly). */
  legacy: boolean;
  linkedProducts: number; sellingProducts: number; spentToday: number; failedToday: number;
};

export type StopFlag = 'priceJumpStop' | 'lockedStop' | 'airtimeGone' | 'airtimeHeld' | 'keyPaused' | 'autoFrozen' | 'supplierGone';

type Counts = Record<string, number>;

export type GamesDropCatalog = {
  kind: 'gamesdrop';
  census: null | {
    at: string | null; total: number | null; canSell: number | null; alreadyLinked: number | null; notLinked: number | null;
    byCategory: Counts; newByCategory: Counts; notSellable: Counts; newTopProducts: Counts;
  };
  bulk: null | {
    at: string | null;
    keys: { created?: number; total?: number; remaining?: number } | null;
    intl: { created?: number; total?: number; remaining?: number } | null;
    paused: number | null; resumed: number | null; raised: number | null; stopped: number | null; jumped: number | null;
  };
  lastImport: { at?: string; created?: number; remaining?: number; groups?: number } | null;
};

export type ReloadlyCatalog = {
  kind: 'reloadly';
  census: null | {
    at: string | null; sandbox: boolean; note: string | null;
    operators: { total: number | null; countries: number | null; byCountry: Counts } | null;
    airtimeCountries: Counts;
    mauritania: Record<string, false | Array<{ id: number; name: string }>> | null;
    giftcards: { total: number | null; brands: number | null; byCountry: Counts; byCategory: Counts } | null;
    visa: number;
    compare: { matched?: number; matchedBrands?: number; cheaperAtReloadly?: number; cheaperAtGamesDrop?: number; equal?: number } | null;
    missingBrands: Array<{ key: string; name: string; products: number; countries: number }>;
    errors: number;
  };
  airtime: {
    at?: string; operators?: number; countries?: number; created?: number; existing?: number; gone?: number; back?: number;
    gate?: unknown; complete?: boolean;
  } | null;
};

export type SupplierOverview = {
  provider: { id: string; code: string; name: string; baseUrl: string; isActive: boolean; priority: number; createdAt: string; legacy: boolean };
  /** null إن تعذّر فحص الاتصال الآن. */
  status: SupplierStatus | null;
  catalog: GamesDropCatalog | ReloadlyCatalog | { kind: 'other' };
  products: {
    total: number; selling: number; hidden: number; linkOff: number; priceLocked: number;
    stopFlags: Record<StopFlag, number>;
    airtimeHeldReasons: Array<{ reason: string; count: number }>;
    byCategory: Array<{ slug: string; name: string; total: number; selling: number; hidden: number }>;
    stoppedSample: Array<{ id: string; sku: string; name: string; at: string; stop: { flag: StopFlag; reason: string | null } | null }>;
  };
  attempts: Array<{
    id: string; createdAt: string; success: boolean; errorCode: string | null; httpStatus: number | null; durationMs: number | null;
    attemptNo: number; cost: number; itemId: string | null; productName: string | null; productId: string | null; itemStatus: string | null;
    orderId: string | null; orderNumber: string | null;
  }>;
  stats: { days7: { ok: number; failed: number; spend: number }; days30: { ok: number; failed: number; spend: number }; lastOkAt: string | null };
};

export type CompareCost = { code: string; name: string; cost: number; currency: string | null };
export type CompareRow = {
  source: 'live' | 'scan';
  productId: string | null; sku: string | null; name: string; brand: string | null;
  face: number | null; faceCurrency: string | null; country: string | null;
  costs: CompareCost[]; cheapest: string | null; savingPct: number | null; exact?: boolean;
};
export type CompareResult = {
  page: number; pageSize: number; total: number; pages: number; liveTotal: number; scanTotal: number;
  rows: CompareRow[];
  summary: {
    live: { matched: number; cheaperAt: Counts; equal: number; savingPct: { avg: number | null; median: number | null } };
    scan: null | {
      at: string | null; sandbox: boolean; matched: number; matchedExactCountry: number; matchedBrands: number;
      cheaperAtReloadly: number; cheaperAtGamesDrop: number; equal: number;
      savingPct: { all?: { avg: number | null; median: number | null }; exactCountry?: { avg: number | null; median: number | null } } | null;
      missingBrands: Array<{ key: string; name: string; products: number; countries: number }>;
    };
  };
  filters: { brands: string[]; countries: string[] };
};
export type CompareQuery = { search?: string; brand?: string; country?: string; cheaper?: 'reloadly' | 'gamesdrop' | ''; page?: number };

/** ما يبيعه كل مورّد، بكلمات المالك. */
export const SUPPLIER_ABOUT: Record<string, string> = {
  gamesdrop: 'شحن الألعاب، بطاقات الهدايا، ومفاتيح ألعاب الحاسوب',
  reloadly: 'رصيد الهاتف للدول، وبطاقات الهدايا',
  bulkepin: 'شحن الألعاب، بطاقات الهدايا، ومفاتيح الألعاب',
  fazercards: 'بطاقات الهدايا، شحن الألعاب بمعرّف اللاعب، ومفاتيح الألعاب',
};

/** اسم الدولة بالعربية، أو «عالمي» لمنطقة واسعة. */
export function areaName(code: string | null | undefined): string {
  if (!code || code === '—') return 'غير محدد';
  if (code === 'GLOBAL') return 'عالمي';
  return /^[A-Za-z]{2}$/.test(code) ? countryName(code) : code;
}

export function comparePath(q: CompareQuery): string {
  const p = new URLSearchParams();
  if (q.search?.trim()) p.set('search', q.search.trim());
  if (q.brand) p.set('brand', q.brand);
  if (q.country) p.set('country', q.country);
  if (q.cheaper) p.set('cheaper', q.cheaper);
  if (q.page && q.page > 1) p.set('page', String(q.page));
  const qs = p.toString();
  return `/admin/providers/compare${qs ? `?${qs}` : ''}`;
}

export const suppliers = {
  board: () => api.get<SupplierCard[]>('/admin/providers/board'),
  overview: (id: string) => api.get<SupplierOverview>(`/admin/providers/${id}/overview`),
  list: () => api.get<ProviderRow[]>('/admin/providers'),
  connect: (body: {
    code: SupplierCode;
    apiKey: string;
    /** Reloadly: المفتاح السري (Client Secret)، مطلوب له. */
    apiSecret?: string;
    sandbox?: boolean;
    countryCode?: string;
    dailyLimit?: number;
    lowBalanceAlert?: number;
  }) =>
    api.post<SupplierStatus>('/admin/providers/connect', body),
  status: (id: string) => api.get<SupplierStatus>(`/admin/providers/${id}/status`),
  limits: (id: string, body: { dailyLimit?: number; lowBalanceAlert?: number; isActive?: boolean }) =>
    api.patch<SupplierStatus>(`/admin/providers/${id}/limits`, body),
  catalog: (id: string, search: string, page = 1, category?: string) =>
    api.get<{ total: number; hasMore?: boolean; offers: CatalogOffer[] }>(
      `/admin/providers/${id}/catalog?page=${page}${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}${
        category ? `&category=${encodeURIComponent(category)}` : ''
      }`,
    ),
  draftBrands: (id: string) => api.get<DraftBrand[]>(`/admin/providers/${id}/draft-import/brands`),
  draftPreview: (id: string, brand: string) =>
    api.get<GamesDropDraftPreview>(`/admin/providers/${id}/draft-import?brand=${encodeURIComponent(brand)}`),
  saveDrafts: (id: string, brand: string, fingerprint: string) =>
    api.post<{ created: number }>(`/admin/providers/${id}/draft-import`, { brand, fingerprint }),
  activationPlan: (id: string) => api.get<ActivationPlan>(`/admin/providers/${id}/activate-available`),
  activateAvailable: (id: string, linkIds: string[]) =>
    api.post<{ activated: number; raised: number; skipped: Array<{ sku: string; name: string; status: ActivationStatus }> }>(
      `/admin/providers/${id}/activate-available`, { linkIds },
    ),
  priceWatch: () => api.get<PriceWatchState>('/admin/providers/price-watch'),
  savePriceWatch: (body: { enabled: boolean; minMarginPercent: number }) => api.put<PriceWatchState>('/admin/providers/price-watch', body),
  runPriceWatch: () => api.post<{ started: boolean; running: boolean }>('/admin/providers/price-watch/run'),
  runCatalogImport: () => api.post<{ started: boolean; running: boolean }>('/admin/providers/catalog-import/run'),
  links: (id: string) => api.get<SupplierLink[]>(`/admin/providers/${id}/links`),
  link: (id: string, body: { productId: string; providerSku: string; providerCost: number }) =>
    api.post<SupplierLink>(`/admin/providers/${id}/links`, body),
  unlink: (linkId: string) => api.del<{ ok: true }>(`/admin/providers/links/${linkId}`),
  auto: (linkId: string, enabled: boolean) => api.post<{ id: string; autoDelivery: boolean }>(`/admin/providers/links/${linkId}/auto`, { enabled }),
  testOrder: (id: string) =>
    api.post<{ ok: boolean; status: string; providerRef?: string; error?: string; message?: string }>(`/admin/providers/${id}/test-order`),
  products: (q: string) =>
    api.get<{ data: ProductHit[] }>(`/admin/catalog/products?limit=8&search=${encodeURIComponent(q.trim())}`),
  startPriceExport: () =>
    api.post<{ started: boolean; status: PriceExportStatus | null; reason?: 'supplier_topups' }>('/admin/providers/price-export'),
  startTopups: () => api.post<{ started: boolean; running: boolean }>('/admin/providers/supplier-topups'),
  matchSuggestions: (id: string) => api.get<MatchList>(`/admin/providers/${id}/match-suggestions`),
  applyMatches: (id: string, items: Array<{ productId: string; providerSku: string }>) =>
    api.post<MatchApplyResult>(`/admin/providers/${id}/match-suggestions/apply`, { items }),
};

/** Contract: apps/api/src/modules/providers/supplier-match.service.ts (MatchList). */
export type MatchSuggestion = {
  productId: string;
  productSku: string;
  productName: string;
  sellPrice: number;
  sellCurrency: string;
  currentSupplier: string;
  currentCost: number;
  providerSku: string;
  offerName: string;
  newCost: number;
  savingPercent: number;
};

export type MatchList = { exportFinishedAt: string | null; reason?: string; items: MatchSuggestion[] };

export type MatchApplyResult = {
  linked: number;
  items: Array<{ productId: string; providerSku: string; linkId: string; providerCost: number; newCost: number }>;
  skipped: Array<{ productId: string; reason: string }>;
};

/** Contract: apps/api/src/modules/providers/supplier-topups.service.ts (TopupsSummary). */
export type TopupsSupplierRun = { state: 'done' | 'failed' | 'skipped'; offers: number; complete: boolean; goneApplied: boolean; reason?: string };

export type TopupsSummary = {
  at: string;
  finishedAt: string | null;
  suppliers: Partial<Record<'bulkepin' | 'fazercards', TopupsSupplierRun>>;
  groups: number;
  created: number;
  merged: number;
  linksAdded: number;
  existing: number;
  deletedKept: number;
  excluded: Record<string, number>;
  hidden: number;
  shown: number;
  linksDisabled: number;
  linksEnabled: number;
  raised: number;
  stopped: number;
  jumps: number;
  failed: number;
  errors: string[];
};

export type TopupsStatus = { running: boolean; lastRun: TopupsSummary | null; reasons: Record<string, string> };

/** Contract: apps/api/src/modules/providers/price-export.service.ts (ExportStatus). */
export type PriceExportSupplier = {
  state: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  rows: number;
  reason?: string;
};

export type PriceExportStatus = {
  state: 'running' | 'done' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  heartbeatAt: string;
  totalRows: number;
  suppliers: Record<string, PriceExportSupplier>;
  fileName: string | null;
  sizeBytes: number | null;
  lastFile: { name: string; size: number; rows: number; finishedAt: string } | null;
  error?: string;
  /** «جارٍ» لكن لم يتقدّم منذ 10 دقائق (أُعيد تشغيل الخادم): يمكن البدء من جديد. */
  stale?: boolean;
};

/** "1.50 USD" with Latin digits. */
export const money = (n: number | null | undefined, cur?: string | null) =>
  n === null || n === undefined ? '—' : `${n.toLocaleString('en-US', { maximumFractionDigits: 4 })}${cur ? ` ${cur}` : ''}`;
