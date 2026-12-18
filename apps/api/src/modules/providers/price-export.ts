/**
 * تصدير أسعار الشراء من المورّدين إلى ملف CSV (طلب المالك، 18 ديسمبر 2026). قراءة فقط: لا شراء ولا
 * تعديل على المنتجات أو الأسعار. دوال صافية هنا (الأعمدة، الهروب، تحويل كل عرض إلى صف)، والقراءة
 * والكتابة في PriceExportService.
 */
import type { CatalogOffer } from './adapters/provider-adapter.interface';
import type { AirtimeOperator } from './intl-airtime';
import { fixedPairs, giftCostFor, type RlGiftProduct } from './reloadly-census';
import { intlArea } from './intl-cards';
import { moneyOf } from '../../bootstrap/supplier-names';

/** مفتاح الحالة في system_settings. */
export const PRICE_EXPORT_KEY = 'supplier.price_export';
/** بادئة اسم الملف؛ يبقى أحدث ملف وحده في المجلد. */
export const EXPORT_PREFIX = 'supplier-prices-';
export const EXPORT_SUFFIX = '.csv.gz';

export const SOURCE_LIVE = 'حي من API';
export const SOURCE_STORED = 'محفوظ';
export const STORED_NOTE = 'سعر محفوظ، لا يوجد كتالوج حي';

export const DELIVERY = {
  direct: 'شحن مباشر',
  code: 'رمز',
  airtime: 'رصيد هاتف',
  data: 'باقة إنترنت',
  pin: 'PIN',
} as const;

/** صف واحد في الملف، بترتيب الأعمدة. */
export interface ExportRow {
  supplier: string;
  offerId: string;
  name: string;
  category: string;
  value: string;
  country: string;
  region: string;
  priceUsd: number | null;
  feeUsd: number | null;
  feePercent: number | null;
  availability: string;
  delivery: string;
  source: string;
  pricedAt: string;
  linked: string;
  notes: string;
}

/** رأس الملف: سطر واحد بالعربية، بترتيب حقول ExportRow. */
export const COLUMNS: ReadonlyArray<[keyof ExportRow, string]> = [
  ['supplier', 'المورد'],
  ['offerId', 'معرّف العرض عند المورد'],
  ['name', 'اسم المنتج'],
  ['category', 'الفئة'],
  ['value', 'القيمة (المبلغ والعملة)'],
  ['country', 'الدولة'],
  ['region', 'المنطقة'],
  ['priceUsd', 'سعر الشراء بالدولار'],
  ['feeUsd', 'الرسوم بالدولار'],
  ['feePercent', 'نسبة الرسوم'],
  ['availability', 'التوفر'],
  ['delivery', 'نوع التسليم'],
  ['source', 'مصدر السعر'],
  ['pricedAt', 'تاريخ تحديث السعر'],
  ['linked', 'منتجنا المرتبط'],
  ['notes', 'ملاحظات'],
];

/** علامة ترتيب البايت: Excel يقرأ الملف UTF-8 فتظهر العربية سليمة. */
export const BOM = '\uFEFF';
const EOL = '\r\n';

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const nums = (a: unknown): number[] => (Array.isArray(a) ? a.map(num).filter((n): n is number => n !== null) : []);
/** عدد بلا فواصل آلاف ولا أصفار زائدة: 10.5، 0.0123. */
const fmt = (n: number) => String(round4(n));

/**
 * خلية CSV: الأعداد كما هي، والنص محميّ من حقن الصيغ (خلية تبدأ بـ = + - @ أو مسافة جدولة تُسبق بفاصلة
 * علوية فلا ينفّذها Excel)، ثم بين علامتي تنصيص إن احتوت فاصلة أو تنصيصًا أو سطرًا جديدًا.
 */
export function csvCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? fmt(v) : '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvLine(cells: ReadonlyArray<string | number | null | undefined>): string {
  return cells.map(csvCell).join(',') + EOL;
}

export const headerLine = () => BOM + csvLine(COLUMNS.map(([, label]) => label));

export const rowLine = (r: ExportRow) => csvLine(COLUMNS.map(([k]) => r[k]));

/** اسم الملف بتاريخ البدء: supplier-prices-20261218T101500Z.csv.gz */
export function exportFileName(at: Date): string {
  return `${EXPORT_PREFIX}${at.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}${EXPORT_SUFFIX}`;
}

export const isExportFile = (name: string) => /^supplier-prices-\d{8}T\d{6}Z\.csv\.gz$/.test(name);

/** سعر بالدولار فقط؛ عملة أخرى تُترك فارغة ويُذكر السعر الأصلي في الملاحظات (لا تحويل تقديري). */
function usdOrNote(price: number | null, currency: string | null | undefined, notes: string[]): number | null {
  if (price === null) return null;
  const cur = (currency || 'USD').toUpperCase();
  if (cur === 'USD') return round4(price);
  notes.push(`السعر بعملة الحساب: ${fmt(price)} ${cur}`);
  return null;
}

const joinNotes = (notes: Array<string | number | null | undefined | false>) => notes.filter(Boolean).join('؛ ');

// ─── GamesDrop ───

const GD_CATEGORY: Record<string, string> = { 'Top Up': 'شحن ألعاب وتطبيقات', 'Gift Cards': 'بطاقات هدايا' };
const COMPAT: Record<string, string> = { allowed: 'مسموح', blocked: 'محظور', unverified: 'غير مؤكد', not_checked: 'لم يُفحص' };

/**
 * صف عرض GamesDrop. category: فئة المورّد التي قُرئ منها (null = خارج الفئتين). shopCountry: دولة الحساب
 * عند المورّد (التفعيل فيها يُذكر في الملاحظات).
 */
export function gamesdropRow(o: CatalogOffer, category: string | null, at: string, linked: string | undefined, shopCountry = 'MR'): ExportRow {
  const notes: string[] = [];
  const productName = o.productName.trim();
  const offerName = o.offerName.trim();
  const name = productName && offerName && !offerName.toLowerCase().includes(productName.toLowerCase())
    ? `${productName} - ${offerName}`
    : offerName || productName;
  const money = moneyOf(offerName.normalize('NFKC'));
  const area = intlArea({ offerName, region: o.region });
  const price = Number.isFinite(o.price) && o.price > 0 ? o.price : null;
  const priceUsd = usdOrNote(price, o.currency, notes);
  if (o.countryCompatibility) notes.push(`التفعيل في ${shopCountry}: ${COMPAT[o.countryCompatibility] ?? o.countryCompatibility}`);
  const cat = category ? (GD_CATEGORY[category] ?? category) : 'أخرى';
  return {
    supplier: 'GamesDrop',
    offerId: o.sku,
    name,
    category: o.platform ? `${cat} (${o.platform})` : cat,
    value: money ? `${money[0]} ${money[1]}` : '',
    country: /^[A-Z]{2}$/.test(area.code) ? area.code : '',
    region: o.region ?? area.ar,
    priceUsd,
    feeUsd: null,
    feePercent: null,
    availability: o.inStock ? 'متوفر' : 'غير متوفر',
    delivery: o.needsPlayerId ? DELIVERY.direct : DELIVERY.code,
    source: SOURCE_LIVE,
    pricedAt: at,
    linked: linked ?? '',
    notes: joinNotes(notes),
  };
}

// ─── Bulk Epin ───

const BE_CATEGORY: Record<string, string> = { topups: 'شحن ألعاب وتطبيقات', giftcards: 'بطاقات هدايا', gamekeys: 'مفاتيح ألعاب' };

/** صف عرض Bulk Epin (price_usd = سعر حسابنا بالدولار). kind: نوع المورّد الذي قُرئ منه. */
export function bulkepinRow(o: CatalogOffer, kind: string, at: string, linked: string | undefined): ExportRow {
  const notes: string[] = [];
  const productName = o.productName.trim();
  const offerName = o.offerName.trim();
  const name = productName && offerName && !offerName.toLowerCase().includes(productName.toLowerCase())
    ? `${productName} - ${offerName}`
    : offerName || productName;
  const money = moneyOf(offerName.normalize('NFKC'));
  const area = intlArea({ offerName, region: o.region });
  const price = Number.isFinite(o.price) && o.price > 0 ? round4(o.price) : null;
  if (o.requiredFields?.length) notes.push(`حقول المستلم: ${o.requiredFields.join('، ')}`);
  const cat = BE_CATEGORY[kind] ?? kind;
  return {
    supplier: 'Bulk Epin',
    offerId: o.sku,
    name,
    category: o.platform ? `${cat} (${o.platform})` : cat,
    value: money ? `${money[0]} ${money[1]}` : '',
    country: /^[A-Z]{2}$/.test(area.code) ? area.code : '',
    region: o.region ?? area.ar,
    priceUsd: price,
    feeUsd: null,
    feePercent: null,
    availability: o.inStock ? 'متوفر' : 'غير متوفر',
    delivery: kind === 'topups' ? DELIVERY.direct : DELIVERY.code,
    source: SOURCE_LIVE,
    pricedAt: at,
    linked: linked ?? '',
    notes: joinNotes(notes),
  };
}

// ─── Reloadly: البطاقات ───

/** مفتاح ربط بطاقة: gc:<productId>:<القيمة> بلا وسم (نفس صيغة giftSku). */
export const giftKey = (productId: number, face: number) => `gc:${productId}:${Number(face.toFixed(2))}`;

/** رابط مخزَّن ← مفتاحه الموحّد (البطاقات والشحن)، أو null إن لم تُفهم صيغته. */
export function linkKey(providerSku: string): string | null {
  const sku = providerSku.trim();
  const gift = /^gc:(\d+):(\d+(?:\.\d+)?)(?:~[A-Za-z0-9-]{1,40})?$/.exec(sku);
  if (gift) return giftKey(Number(gift[1]), Number(gift[2]));
  const top = /^(\d+):(usd:)?(\d+(?:\.\d+)?)$/i.exec(sku);
  if (top) return topupKey(Number(top[1]), Number(top[3]), !top[2]);
  return null;
}

/** مفتاح ربط شحن: <operatorId>:<قيمة محلية> أو <operatorId>:usd:<قيمة بعملة الحساب>. */
export const topupKey = (operatorId: number, amount: number, local: boolean) => `${operatorId}:${local ? '' : 'usd:'}${Number(amount.toFixed(4))}`;

/** رسوم بطاقة بعملة الحساب: الثابتة + النسبة من المبلغ. */
function giftFee(sender: number, p: RlGiftProduct): number {
  return round4((num(p.senderFee) ?? 0) + (sender * (num(p.senderFeePercentage) ?? 0)) / 100);
}

/**
 * صفوف بطاقة Reloadly: صف لكل فئة ثابتة، أو صف واحد للمدى الحر بأدنى قيمة وسعر الوحدة في الملاحظات.
 * linked: مفتاح giftKey ← رموز منتجاتنا.
 */
export function reloadlyGiftRows(p: RlGiftProduct, at: string, linked: (key: string) => string | undefined): ExportRow[] {
  if (typeof p.productId !== 'number') return [];
  const pid = p.productId;
  const cur = p.recipientCurrencyCode ?? '';
  const sender = p.senderCurrencyCode ?? 'USD';
  const discount = num(p.discountPercentage);
  const base = {
    supplier: 'Reloadly',
    offerId: String(pid),
    name: (p.productName ?? '').trim() || (p.brand?.brandName ?? '').trim(),
    category: p.category?.name ? `بطاقات هدايا (${p.category.name})` : 'بطاقات هدايا',
    country: p.country?.isoName ?? (p.global ? 'GLOBAL' : ''),
    region: p.global ? 'عالمي' : (p.country?.name ?? ''),
    feePercent: num(p.senderFeePercentage),
    availability: !p.status || p.status.toUpperCase() === 'ACTIVE' ? 'متوفر' : 'غير متاح',
    delivery: DELIVERY.code,
    source: SOURCE_LIVE,
    pricedAt: at,
  };
  const discountNote = discount ? `خصم المورّد ${fmt(discount)}%` : null;
  const pairs = fixedPairs(p);
  if (pairs.length) {
    return pairs.map(({ face, sender: amount }) => {
      const notes: string[] = [];
      const cost = giftCostFor(p, face);
      return {
        ...base,
        value: `${fmt(face)} ${cur}`.trim(),
        priceUsd: usdOrNote(cost, sender, notes),
        feeUsd: sender.toUpperCase() === 'USD' ? giftFee(amount, p) : null,
        linked: linked(giftKey(pid, face)) ?? '',
        notes: joinNotes([discountNote, ...notes]),
      };
    });
  }
  const min = num(p.minRecipientDenomination);
  const max = num(p.maxRecipientDenomination);
  const rate = num(p.recipientCurrencyToSenderCurrencyExchangeRate);
  const notes: string[] = [];
  const cost = min !== null ? giftCostFor(p, min) : null;
  const priceUsd = usdOrNote(cost, sender, notes);
  const unit = rate && rate > 0 ? round4(rate * (1 - (discount ?? 0) / 100) * (1 + (num(p.senderFeePercentage) ?? 0) / 100)) : null;
  return [{
    ...base,
    value: min !== null || max !== null ? `${min ?? ''}–${max ?? ''} ${cur}`.trim() : '',
    priceUsd,
    feeUsd: sender.toUpperCase() === 'USD' && min !== null && rate ? giftFee(min * rate, p) : null,
    linked: linked(`gc:${pid}:*`) ?? '',
    notes: joinNotes([
      'مدى حر: السعر المعروض لأدنى قيمة',
      unit !== null && `سعر الوحدة: 1 ${cur} = ${fmt(unit)} ${sender} قبل الرسوم الثابتة`,
      discountNote,
      ...notes,
    ]),
  }];
}

// ─── Reloadly: الشحن ───

/** رسوم الشحن الدولي: ثابتة بعملة الحساب + نسبة من المبلغ. */
function topupFee(base: number, op: AirtimeOperator): number {
  const fixed = num(op.fees?.international) ?? 0;
  const pct = num(op.fees?.internationalPercentage) ?? 0;
  return round4((fixed > 0 ? fixed : 0) + (pct > 0 ? (base * pct) / 100 : 0));
}

function describe(map: Record<string, string> | null | undefined, amount: number): string | null {
  if (!map || typeof map !== 'object') return null;
  for (const [k, v] of Object.entries(map)) {
    if (num(k) !== null && Math.abs(Number(k) - amount) < 1e-9 && typeof v === 'string' && v.trim()) return v.trim().replace(/\s+/g, ' ').slice(0, 120);
  }
  return null;
}

/**
 * صفوف مشغّل شحن عند Reloadly: صف لكل قيمة ثابتة (محلية إن قبلها المشغّل، وإلا بعملة الحساب)، أو صف
 * واحد للمدى بأدنى قيمة محلية مع سعر الصرف والعمولة والرسوم في الملاحظات. linked: مفتاح topupKey
 * (أو `<id>:*` لكل روابط المشغّل) ← رموز منتجاتنا.
 */
export function reloadlyOperatorRows(op: AirtimeOperator, at: string, linked: (key: string) => string | undefined): ExportRow[] {
  const id = op.operatorId ?? op.id;
  if (typeof id !== 'number') return [];
  const kind = op.pin === true ? DELIVERY.pin : op.data === true ? DELIVERY.data : DELIVERY.airtime;
  const local = op.destinationCurrencyCode ?? op.fx?.currencyCode ?? '';
  const sender = op.senderCurrencyCode ?? 'USD';
  const rate = num(op.fx?.rate);
  const feePct = num(op.fees?.internationalPercentage);
  const commission = num(op.commission);
  const base = {
    supplier: 'Reloadly',
    offerId: String(id),
    category: op.bundle === true ? 'شحن الهاتف (باقة)' : 'شحن الهاتف',
    country: op.country?.isoName ?? '',
    region: op.country?.name ?? '',
    feePercent: feePct && feePct > 0 ? feePct : null,
    availability: 'متوفر',
    delivery: kind,
    source: SOURCE_LIVE,
    pricedAt: at,
  };
  const name = (op.name ?? '').trim();
  const common = [
    rate && `سعر الصرف: 1 ${sender} = ${fmt(rate)} ${local}`,
    commission && `عمولة ${fmt(commission)}%`,
    num(op.internationalDiscount) && `خصم دولي ${fmt(num(op.internationalDiscount)!)}%`,
  ];
  const fixedLocal = nums(op.localFixedAmounts);
  const fixedSender = nums(op.fixedAmounts);
  const isFixed = (op.denominationType ?? '').toUpperCase() === 'FIXED';
  const useLocal = op.supportsLocalAmounts !== false && rate !== null && rate > 0;

  const row = (amount: number, localAmount: boolean, extra: Array<string | null | false | undefined>): ExportRow => {
    const notes: string[] = [];
    const baseCost = localAmount ? amount / rate! : amount;
    const desc = describe(localAmount ? op.localFixedAmountsDescriptions : op.fixedAmountsDescriptions, amount);
    return {
      ...base,
      name: desc ? `${name} - ${desc}` : name,
      value: `${fmt(amount)} ${localAmount ? local : sender}`.trim(),
      priceUsd: usdOrNote(round4(baseCost + topupFee(baseCost, op)), sender, notes),
      feeUsd: sender.toUpperCase() === 'USD' ? topupFee(baseCost, op) : null,
      linked: linked(topupKey(id, amount, localAmount)) ?? '',
      notes: joinNotes([...extra, ...common, ...notes]),
    };
  };

  if (isFixed || (!op.localMinAmount && !op.minAmount && (fixedLocal.length || fixedSender.length))) {
    if (fixedLocal.length && useLocal) return fixedLocal.map((a) => row(a, true, []));
    if (fixedSender.length) return fixedSender.map((a) => row(a, false, []));
  }
  // مدى: صف واحد بأدنى قيمة
  const lmin = num(op.localMinAmount);
  const lmax = num(op.localMaxAmount);
  if (useLocal && lmin !== null) {
    const r = row(lmin, true, ['مدى حر: السعر المعروض لأدنى قيمة']);
    return [{ ...r, name, value: `${fmt(lmin)}–${lmax === null ? '' : fmt(lmax)} ${local}`.trim(), linked: linked(`${id}:*`) ?? '' }];
  }
  const smin = num(op.minAmount);
  const smax = num(op.maxAmount);
  if (smin !== null) {
    const r = row(smin, false, ['مدى حر: السعر المعروض لأدنى قيمة']);
    return [{ ...r, name, value: `${fmt(smin)}–${smax === null ? '' : fmt(smax)} ${sender}`.trim(), linked: linked(`${id}:*`) ?? '' }];
  }
  return [{
    ...base, name, value: '', priceUsd: null, feeUsd: null, linked: linked(`${id}:*`) ?? '',
    notes: joinNotes(['لم يعلن المورّد قيمًا لهذا المشغّل', ...common]),
  }];
}

// ─── المورّدون القدامى (بلا كتالوج) ───

export interface StoredLink {
  providerSku: string;
  providerCost: unknown;
  isActive: boolean;
  updatedAt: Date;
  product: {
    sku: string;
    nameAr: string;
    nameEn: string;
    type: string;
    isActive: boolean;
    category?: { nameAr: string } | null;
  };
}

const TYPE_DELIVERY: Record<string, string> = {
  GAME_TOPUP: DELIVERY.direct, GIFT_CARD: DELIVERY.code, SUBSCRIPTION: DELIVERY.code, LICENSE: DELIVERY.code,
};

/** صف منتج من متجرنا مربوط بمورّد قديم: التكلفة المحفوظة (providerCost) بالدولار، لا سعر حي. */
export function storedRow(supplier: string, l: StoredLink): ExportRow {
  const cost = num(Number(l.providerCost));
  const money = moneyOf((l.product.nameEn || '').normalize('NFKC'));
  return {
    supplier,
    offerId: l.providerSku,
    name: l.product.nameAr || l.product.nameEn,
    category: l.product.category?.nameAr ?? '',
    value: money ? `${money[0]} ${money[1]}` : '',
    country: '',
    region: '',
    priceUsd: cost !== null && cost > 0 ? round4(cost) : null,
    feeUsd: null,
    feePercent: null,
    availability: l.isActive && l.product.isActive ? 'مفعّل في المتجر' : 'موقوف في المتجر',
    delivery: TYPE_DELIVERY[l.product.type] ?? '',
    source: SOURCE_STORED,
    pricedAt: l.updatedAt.toISOString(),
    linked: l.product.sku,
    notes: STORED_NOTE,
  };
}
