/**
 * إحصاء كتالوج Reloadly ومقارنة أسعاره بـ GamesDrop (طلب المالك، 18 ديسمبر 2026: «قارنه بالمتجر الآخر،
 * أيهما أرخص نأخذ منه»). قراءة فقط: لا شراء ولا تعديل على المنتجات. دوال صافية؛ القراءة من Reloadly
 * ومن قاعدة البيانات في ReloadlyCensusService.
 *
 * أشكال الردود غير مضمونة تمامًا (وثائق Reloadly العامة)، فكل حقل يُقرأ بحذر: ما لا يُفهم يُتجاهل.
 */
import { cardBrand } from './intl-cards';
import { moneyOf } from '../../bootstrap/supplier-names';

/** مفتاح النتيجة في system_settings؛ نسخة جديدة من الإحصاء = مفتاح جديد. */
export const RELOADLY_CENSUS_KEY = 'supplier.reloadly_census.v1';

/** الدول التي طلبها المالك: موريتانيا أولًا ثم الجيران والأسواق القريبة. */
export const AIRTIME_COUNTRIES = ['MR', 'ML', 'SN', 'MA', 'DZ', 'TN', 'EG', 'SA', 'AE', 'TR', 'FR', 'ES'] as const;

/** شركات الاتصال الموريتانية التي يسأل عنها المالك. */
export const MR_OPERATORS: ReadonlyArray<[string, RegExp]> = [
  ['Mattel', /mattel/i],
  ['Mauritel', /mauritel|moov/i],
  ['Chinguitel', /chinguitel|chinguittel/i],
];

/** أكبر طول لسطر سجل واحد (حرفًا)، فلا يقصّه جامع السجلات. */
export const MAX_LOG_LINE = 7500;

// ─── أشكال ردود Reloadly (كل الحقول اختيارية) ───

export interface RlOperator {
  logoUrls?: unknown;
  operatorId?: number;
  id?: number;
  name?: string;
  bundle?: boolean;
  data?: boolean;
  pin?: boolean;
  denominationType?: string;
  minAmount?: number | null;
  maxAmount?: number | null;
  localMinAmount?: number | null;
  localMaxAmount?: number | null;
  fixedAmounts?: number[] | null;
  localFixedAmounts?: number[] | null;
  fx?: { rate?: number; currencyCode?: string } | null;
  commission?: number | null;
  internationalDiscount?: number | null;
  localDiscount?: number | null;
  senderCurrencyCode?: string;
  destinationCurrencyCode?: string;
  country?: { isoName?: string; name?: string } | null;
}

export interface RlGiftProduct {
  logoUrls?: unknown;
  productId?: number;
  productName?: string;
  global?: boolean;
  senderFee?: number | null;
  senderFeePercentage?: number | null;
  discountPercentage?: number | null;
  denominationType?: string;
  recipientCurrencyCode?: string;
  senderCurrencyCode?: string;
  fixedRecipientDenominations?: number[] | null;
  fixedSenderDenominations?: number[] | null;
  fixedRecipientToSenderDenominationsMap?: Record<string, number> | null;
  minRecipientDenomination?: number | null;
  maxRecipientDenomination?: number | null;
  minSenderDenomination?: number | null;
  maxSenderDenomination?: number | null;
  recipientCurrencyToSenderCurrencyExchangeRate?: number | null;
  /** ACTIVE أو INACTIVE إن أعلنها Reloadly. */
  status?: string;
  brand?: { brandId?: number; brandName?: string } | null;
  category?: { id?: number; name?: string } | null;
  country?: { isoName?: string; name?: string } | null;
}

export interface Paged<T> {
  content?: T[];
  totalElements?: number;
  totalPages?: number;
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const round2 = (n: number) => Math.round(n * 100) / 100;
const nums = (a: unknown): number[] => (Array.isArray(a) ? a.map(num).filter((n): n is number => n !== null) : []);

/** صفوف صفحة من Reloadly: الشكل المقسّم {content} أو مصفوفة مباشرة. */
export function pageRows<T>(res: Paged<T> | T[] | null | undefined): T[] {
  if (Array.isArray(res)) return res;
  return Array.isArray(res?.content) ? res.content : [];
}

// ─── الشحن (رصيد الهاتف) ───

/**
 * صف مختصر لمشغّل: الفئات المحلية (أو المدى)، وتكلفتنا التقديرية للوحدة المحلية = 1 ÷ سعر الصرف
 * (بعملة حسابنا)، والعمولة والخصم كما يعلنها Reloadly.
 */
export function operatorRow(op: RlOperator) {
  const rate = num(op.fx?.rate);
  const fixedLocal = nums(op.localFixedAmounts);
  const fixed = nums(op.fixedAmounts);
  const type = (op.denominationType ?? '').toUpperCase() || null;
  return {
    id: op.operatorId ?? op.id ?? null,
    name: op.name ?? null,
    bundle: op.bundle === true,
    data: op.data === true,
    pin: op.pin === true,
    type,
    local: fixedLocal.length
      ? { fixed: fixedLocal }
      : num(op.localMinAmount) !== null || num(op.localMaxAmount) !== null
        ? { min: num(op.localMinAmount), max: num(op.localMaxAmount) }
        : null,
    // الفئات الثابتة بعملة الحساب حين لا توجد قيم محلية (باقات البيانات غالبًا)
    ...(!fixedLocal.length && fixed.length && { senderFixed: fixed }),
    cur: op.destinationCurrencyCode ?? op.fx?.currencyCode ?? null,
    sender: op.senderCurrencyCode ?? null,
    fx: rate,
    costPerLocal: rate && rate > 0 ? round4(1 / rate) : null,
    commission: num(op.commission),
    intlDiscount: num(op.internationalDiscount),
    localDiscount: num(op.localDiscount),
  };
}
export type OperatorRow = ReturnType<typeof operatorRow>;

/** أيّ شركات موريتانيا يدعمها Reloadly، ومعرّفاتها عنده. */
export function mauritaniaOperators(rows: OperatorRow[]) {
  return Object.fromEntries(MR_OPERATORS.map(([name, re]) => {
    const found = rows.filter((r) => re.test(r.name ?? ''));
    return [name, found.length ? found.map((r) => ({ id: r.id, name: r.name, bundle: r.bundle, data: r.data })) : false];
  }));
}

// ─── البطاقات ───

/**
 * أسماء يكتبها Reloadly تختلف عن مفاتيح علاماتنا (SUPPLIER_BRANDS / metadata.cardBrand.key).
 * تُطبّق بعد التطبيع، على الطرفين.
 */
const BRAND_ALIASES: Record<string, string> = {
  steam: 'steam-wallet',
  pubg: 'pubg-mobile',
  'pubg-mobile-uc': 'pubg-mobile',
  'playstation-network': 'playstation',
  'playstation-store': 'playstation',
  'psn': 'playstation',
  'itunes': 'apple',
  'apple-itunes': 'apple',
  'app-store-itunes': 'apple',
  'xbox': 'xbox-intl',
  'xbox-live': 'xbox-intl',
  'nintendo-eshop': 'nintendo-intl',
  'nintendo': 'nintendo-intl',
  'razer-gold-pin': 'razer-gold',
  'amazon-com': 'amazon',
  'google-play-store': 'google-play',
};

/**
 * مفتاح العلامة الموحّد: نفس خوارزمية بطاقات GamesDrop (cardBrand: قائمة علاماتنا أولًا، ثم الاسم بلا
 * كلمات «بطاقة/هدية» ولا الدولة ولا المبلغ)، ثم الأسماء البديلة.
 */
export function brandKey(name: string | null | undefined): string | null {
  const label = (name ?? '').replace(/\s+/g, ' ').trim();
  if (!label) return null;
  // «Garena Free Fire» ماسات فري فاير، لا «رصيد جارينا» (Garena Shells)
  if (/free\s*fire/i.test(label)) return 'free-fire';
  const key = cardBrand({ productName: label, offerName: label }).key;
  if (!key || key === 'other') return null;
  return BRAND_ALIASES[key] ?? key;
}

/** بطاقات Visa وMastercard المسبقة الدفع (المالك يسأل عنها بالاسم). */
export function isPrepaidCard(p: RlGiftProduct): boolean {
  const text = `${p.brand?.brandName ?? ''} ${p.productName ?? ''}`;
  return /\b(visa|master\s?card)\b/i.test(text) || /\bprepaid\s+card\b/i.test(text);
}

/** تكلفة بطاقة واحدة بعملة الحساب: المبلغ بعد الخصم + الرسوم الثابتة + نسبة الرسوم. */
export function unitCost(sender: number, p: Pick<RlGiftProduct, 'discountPercentage' | 'senderFee' | 'senderFeePercentage'>): number {
  const discount = num(p.discountPercentage) ?? 0;
  const fee = num(p.senderFee) ?? 0;
  const feePct = num(p.senderFeePercentage) ?? 0;
  return round4(sender * (1 - discount / 100) + fee + (sender * feePct) / 100);
}

/**
 * الفئات الثابتة: [قيمة البطاقة بعملتها، المبلغ بعملة الحساب]. الخريطة أدق من المصفوفتين (قد لا
 * تكونان بالترتيب نفسه)؛ بغيرها تُقرن المصفوفتان فقط إن تساوى طولهما.
 */
export function fixedPairs(p: RlGiftProduct): Array<{ face: number; sender: number }> {
  const map = p.fixedRecipientToSenderDenominationsMap;
  if (map && typeof map === 'object' && !Array.isArray(map)) {
    const out: Array<{ face: number; sender: number }> = [];
    for (const [k, v] of Object.entries(map)) {
      const face = num(k);
      const sender = num(v);
      if (face !== null && sender !== null && face > 0 && sender > 0) out.push({ face, sender });
    }
    if (out.length) return out.sort((a, b) => a.face - b.face);
  }
  const r = nums(p.fixedRecipientDenominations);
  const s = nums(p.fixedSenderDenominations);
  if (r.length && r.length === s.length) return r.map((face, i) => ({ face, sender: s[i] })).filter((x) => x.face > 0 && x.sender > 0);
  return [];
}

/**
 * المبلغ بعملة الحساب لبطاقة قيمتها `face` بعملتها: من الفئات الثابتة، أو من المدى الحر بسعر التحويل.
 * null إن لم تُعرض هذه القيمة (فئة غير موجودة أو خارج المدى أو بلا سعر تحويل).
 */
export function senderAmountFor(p: RlGiftProduct, face: number): number | null {
  const pairs = fixedPairs(p);
  if (pairs.length) return pairs.find((x) => Math.abs(x.face - face) < 0.005)?.sender ?? null;
  const min = num(p.minRecipientDenomination);
  const max = num(p.maxRecipientDenomination);
  const rate = num(p.recipientCurrencyToSenderCurrencyExchangeRate);
  if (min === null || max === null || !rate || rate <= 0 || face < min || face > max) return null;
  return round4(face * rate);
}

/**
 * تكلفة بطاقة واحدة قيمتها `face` الآن بعملة الحساب (الحساب نفسه في الإحصاء والربط والشراء)، أو null
 * إن لم تُعرض القيمة.
 */
export function giftCostFor(p: RlGiftProduct, face: number): number | null {
  const sender = senderAmountFor(p, face);
  return sender === null ? null : unitCost(sender, p);
}

/** وصف الفئات للسجل: الثابتة أو المدى. */
export function denominations(p: RlGiftProduct) {
  const fixed = nums(p.fixedRecipientDenominations);
  if (fixed.length) return { cur: p.recipientCurrencyCode ?? null, fixed: fixed.slice(0, 20) };
  return { cur: p.recipientCurrencyCode ?? null, min: num(p.minRecipientDenomination), max: num(p.maxRecipientDenomination) };
}

// ─── فهرس منتجات المتجر المربوطة بـ GamesDrop ───

/** منتج من المتجر مربوط بـ GamesDrop، بما يكفي للمقارنة فقط. */
export interface ShopRow {
  sku: string;
  brand: string;
  face: number;
  currency: string;
  /** رمز الدولة (حرفان) أو منطقة واسعة (GLOBAL، EU…) أو null إن لم تُعرف. */
  area: string | null;
  /** تكلفة GamesDrop بالدولار. */
  cost: number;
}

export interface ShopProductInput {
  sku: string;
  nameEn: string;
  currency: string;
  costPrice: unknown;
  providerCost: unknown;
  metadata: unknown;
  gameNameEn?: string | null;
}

/** «GC-APPLE-US-25» ← US: أول مقطع من حرفين بعد البادئة. */
function skuCountry(sku: string): string | null {
  const parts = sku.toUpperCase().split('-');
  for (let i = 1; i < parts.length; i++) if (/^[A-Z]{2}$/.test(parts[i])) return parts[i];
  return null;
}

/**
 * صف المقارنة لمنتج مربوط بـ GamesDrop، أو null إن لم تُعرف علامته أو قيمته. التكلفة: آخر سعر معروف
 * (costPrice) بالدولار، وإلا حدّ شراء رابط GamesDrop (providerCost، أعلى بنحو 3%). للمنتج ذي أكثر من
 * مورّد يمرّر المستدعي costPrice فارغًا: costPrice هناك سعر أرخص الروابط لا سعر GamesDrop.
 */
export function shopRow(p: ShopProductInput): ShopRow | null {
  if (p.currency !== 'USD') return null;
  const meta = (p.metadata && typeof p.metadata === 'object' ? p.metadata : {}) as {
    cardBrand?: { key?: unknown }; area?: { code?: unknown };
  };
  const metaKey = typeof meta.cardBrand?.key === 'string' ? meta.cardBrand.key : null;
  const brand = metaKey ? (BRAND_ALIASES[metaKey] ?? metaKey) : (brandKey(p.gameNameEn) ?? brandKey(p.nameEn));
  if (!brand) return null;
  const money = moneyOf(p.nameEn.normalize('NFKC'));
  if (!money) return null;
  const face = Number(money[0]);
  if (!Number.isFinite(face) || face <= 0) return null;
  const cost = num(Number(p.costPrice)) ?? 0;
  const ceiling = num(Number(p.providerCost)) ?? 0;
  const usd = cost > 0 ? cost : ceiling;
  if (!(usd > 0)) return null;
  const area = typeof meta.area?.code === 'string' ? meta.area.code : skuCountry(p.sku);
  return { sku: p.sku, brand, face, currency: money[1], area, cost: round4(usd) };
}

const isCountry = (a: string | null) => !!a && /^[A-Z]{2}$/.test(a);

/**
 * فهرس صغير في الذاكرة: لكل «علامة|عملة» أرخص منتج لكل (قيمة، منطقة). يُبنى صفحةً صفحةً من
 * قاعدة البيانات ثم تُقرأ عروض Reloadly عليه واحدًا واحدًا.
 */
export class ShopIndex {
  private readonly rows = new Map<string, ShopRow[]>();
  readonly brands = new Set<string>();
  size = 0;

  addBrand(key: string | null) {
    if (key) this.brands.add(key);
  }

  add(row: ShopRow) {
    this.brands.add(row.brand);
    const k = `${row.brand}|${row.currency}`;
    const list = this.rows.get(k) ?? [];
    const same = list.findIndex((r) => Math.abs(r.face - row.face) < 0.005 && r.area === row.area);
    if (same >= 0) {
      if (row.cost < list[same].cost) list[same] = row;
      return;
    }
    list.push(row);
    this.size++;
    this.rows.set(k, list);
  }

  /** قيم منتجاتنا لعلامة وعملة (للمقارنة بفئات المدى الحر). */
  faces(brand: string, currency: string): number[] {
    return [...new Set((this.rows.get(`${brand}|${currency}`) ?? []).map((r) => r.face))];
  }

  /**
   * أفضل منتج مقابل: الدولة نفسها أولًا («exact»)، وإلا منطقة واسعة أو غير معروفة («loose»).
   * منتج لدولة أخرى لا يُقارن أبدًا (بطاقة أمريكية ليست بطاقة تركية).
   */
  find(brand: string, currency: string, face: number, country: string | null, global: boolean): { row: ShopRow; exact: boolean } | null {
    const list = this.rows.get(`${brand}|${currency}`);
    if (!list) return null;
    let best: { row: ShopRow; exact: boolean } | null = null;
    for (const r of list) {
      if (Math.abs(r.face - face) >= 0.005) continue;
      let exact: boolean;
      if (isCountry(r.area)) {
        if (r.area !== country) continue;
        exact = true;
      } else {
        exact = global && (r.area === 'GLOBAL' || r.area === null);
      }
      if (!best || (exact && !best.exact) || (exact === best.exact && r.cost < best.row.cost)) best = { row: r, exact };
    }
    return best;
  }
}

// ─── التجميع ───

export interface Pair {
  brand: string;
  name: string;
  face: number;
  cur: string;
  country: string | null;
  rl: number;
  gd: number;
  /** التوفير عند Reloadly بالنسبة لتكلفة GamesDrop (سالب = GamesDrop أرخص). */
  savingPct: number;
  exact: boolean;
  rlId: number | null;
  gdSku: string;
}

const TOP_N = 30;
const bump = (m: Record<string, number>, k: string | null | undefined) => {
  const key = (k ?? '').trim() || '—';
  m[key] = (m[key] ?? 0) + 1;
};
export const topOf = (m: Record<string, number>, n: number) =>
  Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n));

function median(a: number[]): number | null {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return round2(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
}
const avg = (a: number[]) => (a.length ? round2(a.reduce((x, y) => x + y, 0) / a.length) : null);

/** يحتفظ بأكبر N عنصر فقط (يُقصّ كلما تضاعف الحجم)، فلا تكبر الذاكرة مع الكتالوج. */
function keepTop(list: Pair[], item: Pair, score: (p: Pair) => number) {
  list.push(item);
  if (list.length > TOP_N * 4) {
    list.sort((a, b) => score(b) - score(a));
    list.length = TOP_N;
  }
}

/**
 * يجمع عروض Reloadly واحدًا واحدًا: الأعداد حسب الدولة والفئة والعلامة، بطاقات Visa/Mastercard،
 * والمقارنة بفهرس GamesDrop. لا يحفظ العروض نفسها.
 */
export class GiftAggregator {
  total = 0;
  readonly byCountry: Record<string, number> = {};
  readonly byCategory: Record<string, number> = {};
  readonly byBrand: Record<string, { name: string; products: number; countries: number }> = {};
  private readonly brandCountries = new Map<string, Set<string>>();
  readonly visa: Array<Record<string, unknown>> = [];
  readonly denominationTypes: Record<string, number> = {};
  /** عروض عملة حسابها ليست الدولار: لا تُقارن (تكلفة GamesDrop بالدولار). */
  nonUsdSender = 0;
  /** فئات بمدى حر (RANGE) قورنت بقيم منتجاتنا داخل المدى. */
  rangeMatched = 0;
  readonly savingsExact: number[] = [];
  readonly savingsAll: number[] = [];
  matched = 0;
  matchedExact = 0;
  cheaperAtReloadly = 0;
  cheaperAtGamesDrop = 0;
  equal = 0;
  private readonly topRl: Pair[] = [];
  private readonly topGd: Pair[] = [];
  /** العلامات المطابقة (عند الطرفين). */
  private readonly matchedBrands = new Set<string>();

  constructor(private readonly shop: ShopIndex) {}

  add(p: RlGiftProduct) {
    this.total++;
    const country = p.country?.isoName && /^[A-Z]{2}$/i.test(p.country.isoName) ? p.country.isoName.toUpperCase() : null;
    bump(this.byCountry, p.global ? 'GLOBAL' : country);
    bump(this.byCategory, p.category?.name);
    bump(this.denominationTypes, (p.denominationType ?? '').toUpperCase());
    const brandName = p.brand?.brandName ?? p.productName ?? '';
    const key = brandKey(brandName) ?? brandKey(p.productName);
    if (key) {
      const b = (this.byBrand[key] ??= { name: brandName.slice(0, 60), products: 0, countries: 0 });
      b.products++;
      const set = this.brandCountries.get(key) ?? new Set<string>();
      set.add(country ?? 'GLOBAL');
      this.brandCountries.set(key, set);
      b.countries = set.size;
    }
    if (isPrepaidCard(p) && this.visa.length < 200) {
      this.visa.push({
        id: p.productId ?? null, name: (p.productName ?? '').slice(0, 80), brand: p.brand?.brandName ?? null,
        country: p.global ? 'GLOBAL' : country, ...denominations(p),
        discount: num(p.discountPercentage), fee: num(p.senderFee), feePct: num(p.senderFeePercentage),
      });
    }
    if (key) this.compare(p, key, country);
  }

  private compare(p: RlGiftProduct, key: string, country: string | null) {
    const cur = (p.recipientCurrencyCode ?? '').toUpperCase();
    if (!cur) return;
    if ((p.senderCurrencyCode ?? 'USD').toUpperCase() !== 'USD') {
      this.nonUsdSender++;
      return;
    }
    const global = p.global === true || !country;
    const name = (p.productName ?? '').slice(0, 60);
    const pairs = fixedPairs(p);
    if (pairs.length) {
      for (const { face, sender } of pairs) this.record(p, key, name, cur, face, sender, country, global);
      return;
    }
    // مدى حر: لكل قيمة عندنا داخل المدى، المبلغ بعملة الحساب = القيمة × سعر التحويل
    const min = num(p.minRecipientDenomination);
    const max = num(p.maxRecipientDenomination);
    const rate = num(p.recipientCurrencyToSenderCurrencyExchangeRate);
    if (min === null || max === null || !rate || rate <= 0) return;
    for (const face of this.shop.faces(key, cur)) {
      if (face < min || face > max) continue;
      if (this.record(p, key, name, cur, face, round4(face * rate), country, global)) this.rangeMatched++;
    }
  }

  private record(p: RlGiftProduct, key: string, name: string, cur: string, face: number, sender: number, country: string | null, global: boolean) {
    const hit = this.shop.find(key, cur, face, country, global);
    if (!hit) return false;
    const rl = unitCost(sender, p);
    const gd = hit.row.cost;
    const savingPct = round2(((gd - rl) / gd) * 100);
    const pair: Pair = {
      brand: key, name, face, cur, country: global ? 'GLOBAL' : country, rl, gd, savingPct, exact: hit.exact,
      rlId: p.productId ?? null, gdSku: hit.row.sku,
    };
    this.matched++;
    this.matchedBrands.add(key);
    this.savingsAll.push(savingPct);
    if (hit.exact) {
      this.matchedExact++;
      this.savingsExact.push(savingPct);
    }
    if (rl < gd - 0.005) {
      this.cheaperAtReloadly++;
      keepTop(this.topRl, pair, (x) => x.savingPct);
    } else if (gd < rl - 0.005) {
      this.cheaperAtGamesDrop++;
      keepTop(this.topGd, pair, (x) => -x.savingPct);
    } else {
      this.equal++;
    }
    return true;
  }

  summary() {
    const topRl = [...this.topRl].sort((a, b) => b.savingPct - a.savingPct).slice(0, TOP_N);
    const topGd = [...this.topGd].sort((a, b) => a.savingPct - b.savingPct).slice(0, TOP_N);
    const missing = Object.entries(this.byBrand)
      .filter(([k]) => !this.shop.brands.has(k))
      .sort((a, b) => b[1].products - a[1].products)
      .slice(0, 50)
      .map(([key, b]) => ({ key, ...b }));
    return {
      giftcards: {
        total: this.total,
        brands: Object.keys(this.byBrand).length,
        byCountry: this.byCountry,
        byCategory: this.byCategory,
        denominationTypes: this.denominationTypes,
        topBrands: Object.fromEntries(Object.entries(this.byBrand).sort((a, b) => b[1].products - a[1].products).slice(0, 300)),
      },
      visa: this.visa,
      compare: {
        shopRows: this.shop.size,
        matched: this.matched,
        matchedExactCountry: this.matchedExact,
        matchedBrands: this.matchedBrands.size,
        rangeMatched: this.rangeMatched,
        nonUsdSender: this.nonUsdSender,
        cheaperAtReloadly: this.cheaperAtReloadly,
        cheaperAtGamesDrop: this.cheaperAtGamesDrop,
        equal: this.equal,
        savingPct: {
          all: { avg: avg(this.savingsAll), median: median(this.savingsAll) },
          exactCountry: { avg: avg(this.savingsExact), median: median(this.savingsExact) },
        },
        topCheaperAtReloadly: topRl,
        topCheaperAtGamesDrop: topGd,
        missingBrands: missing,
      },
    };
  }
}

/**
 * يقسم قائمة على أسطر سجل لا يتجاوز كل منها `max` حرفًا: «<prefix> [i/n] [...]».
 * عنصر واحد أطول من الحد يُكتب وحده (لا يُقصّ).
 */
export function chunkLines(prefix: string, items: unknown[], max = MAX_LOG_LINE): string[] {
  const parts: string[][] = [];
  let cur: string[] = [];
  let len = 0;
  for (const it of items) {
    const s = JSON.stringify(it);
    if (cur.length && len + s.length + 1 > max - prefix.length - 20) {
      parts.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(s);
    len += s.length + 1;
  }
  if (cur.length || !parts.length) parts.push(cur);
  return parts.map((p, i) => `${prefix}${parts.length > 1 ? ` [${i + 1}/${parts.length}]` : ''} [${p.join(',')}]`);
}
