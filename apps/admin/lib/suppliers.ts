import { api } from '@/lib/api';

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
export type SupplierCode = 'gamesdrop' | 'reloadly';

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

export const suppliers = {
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
  catalog: (id: string, search: string, page = 1) =>
    api.get<{ total: number; offers: CatalogOffer[] }>(
      `/admin/providers/${id}/catalog?page=${page}${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}`,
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
};

/** "1.50 USD" with Latin digits. */
export const money = (n: number | null | undefined, cur?: string | null) =>
  n === null || n === undefined ? '—' : `${n.toLocaleString('en-US', { maximumFractionDigits: 4 })}${cur ? ` ${cur}` : ''}`;
