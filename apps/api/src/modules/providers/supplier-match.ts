/**
 * «منتجات أرخص عند هذا المورّد» (طلب المالك، 19 ديسمبر 2026): يقارن عروض Bulk Epin أو FazerCards في ملف
 * تصدير أسعار الشراء بمنتجاتنا التي نبيعها اليوم عبر GamesDrop أو Reloadly، ويقترح ربط العرض الأرخص.
 * دوال صافية هنا (قراءة CSV، تقطيع الأسماء، المطابقة، الاقتراحات)؛ القراءة والكتابة في SupplierMatchService.
 * المطابقة محافظة عمدًا: اقتراح ناقص أهون من ربط منتج بعرض لمنطقة أو فئة أخرى.
 */
import { COLUMNS, type ExportRow } from './price-export';

/** رمز المورّد الجديد ← اسمه في عمود «المورد» في الملف. */
export const MATCH_SUPPLIERS: Readonly<Record<string, string>> = { bulkepin: 'Bulk Epin', fazercards: 'FazerCards' };
/** المورّدون الحاليون الذين تُقرأ منهم تكلفتنا اليوم (اسم العمود ← رمز المورّد في قاعدة البيانات). */
export const CURRENT_SUPPLIERS: Readonly<Record<string, string>> = { GamesDrop: 'gamesdrop', Reloadly: 'reloadly' };
/** يُقترح العرض فقط إن كان أرخص من تكلفتنا الحالية بنصف بالمئة على الأقل. */
export const MIN_SAVING_FACTOR = 0.995;

// ─── قراءة CSV ───

/**
 * قارئ CSV تدريجي (RFC 4180): خلايا بين علامتي تنصيص قد تحوي فواصل وأسطرًا وتنصيصًا مضاعفًا. يُغذّى بقطع
 * من الملف المفكوك ويعيد الصفوف المكتملة فقط، فلا يُحمَّل الملف كله في الذاكرة.
 */
export class CsvReader {
  private cell = '';
  private row: string[] = [];
  private quoted = false;
  /** آخر حرف كان تنصيصًا داخل خلية مقتبسة (قد يكون نهايتها أو نصف تنصيص مضاعف). */
  private quotePending = false;
  private first = true;

  push(chunk: string): string[][] {
    const out: string[][] = [];
    let s = chunk;
    if (this.first && s.length) {
      // علامة ترتيب البايت في أول الملف
      if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
      this.first = false;
    }
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (this.quoted) {
        if (this.quotePending) {
          this.quotePending = false;
          if (ch === '"') {
            this.cell += '"';
            continue;
          }
          this.quoted = false;
          // يكمل كحرف عادي خارج التنصيص
        } else if (ch === '"') {
          this.quotePending = true;
          continue;
        } else {
          this.cell += ch;
          continue;
        }
      }
      if (ch === '"' && this.cell === '') {
        this.quoted = true;
      } else if (ch === ',') {
        this.row.push(this.cell);
        this.cell = '';
      } else if (ch === '\n') {
        this.row.push(this.cell.endsWith('\r') ? this.cell.slice(0, -1) : this.cell);
        out.push(this.row);
        this.row = [];
        this.cell = '';
      } else {
        this.cell += ch;
      }
    }
    return out;
  }

  /** الصف الأخير إن لم ينتهِ الملف بسطر جديد. */
  end(): string[][] {
    if (this.quotePending) {
      this.quotePending = false;
      this.quoted = false;
    }
    if (this.cell === '' && this.row.length === 0) return [];
    this.row.push(this.cell);
    const last = this.row;
    this.row = [];
    this.cell = '';
    return [last];
  }
}

/** صف عرض من الملف بعد قراءته. linked: رموز منتجاتنا المرتبطة (قد تكون عدة). */
export interface OfferRow {
  supplier: string;
  offerId: string;
  name: string;
  category: string;
  value: string;
  country: string;
  region: string;
  priceUsd: number | null;
  available: boolean;
  /** نوع التسليم كما في الملف (شحن مباشر، رمز…). */
  delivery: string;
  linked: string[];
  notes: string;
}

/** يزيل حماية حقن الصيغ التي أضافها csvCell (فاصلة علوية قبل = + - @). */
const unguard = (s: string) => (/^'[=+\-@\t\r]/.test(s) ? s.slice(1) : s);

const INDEX = Object.fromEntries(COLUMNS.map(([k], i) => [k, i])) as Record<keyof ExportRow, number>;

/** صف الملف ← OfferRow، أو null لسطر الرأس أو صف ناقص. */
export function parseExportRow(cells: string[]): OfferRow | null {
  if (cells.length < COLUMNS.length) return null;
  const get = (k: keyof ExportRow) => unguard(cells[INDEX[k]] ?? '').trim();
  if (get('supplier') === COLUMNS[0][1]) return null;
  const price = Number(get('priceUsd'));
  return {
    supplier: get('supplier'),
    offerId: get('offerId'),
    name: get('name'),
    category: get('category'),
    value: get('value'),
    country: get('country'),
    region: get('region'),
    priceUsd: get('priceUsd') !== '' && Number.isFinite(price) && price > 0 ? price : null,
    available: get('availability') === 'متوفر',
    delivery: get('delivery'),
    linked: get('linked').split(/\s+/).filter(Boolean),
    notes: get('notes'),
  };
}

/**
 * صف مورّد حالي يصلح مصدرًا لتكلفة منتجنا: له سعر بالدولار ومنتج مرتبط، وليس صف «مدى حر» (سعره لأدنى
 * قيمة فقط، فلا يدلّ على تكلفة كل منتج مرتبط به).
 */
export function isCostRow(r: OfferRow): boolean {
  return r.supplier in CURRENT_SUPPLIERS && r.priceUsd !== null && r.linked.length > 0
    && !/–/.test(r.value) && !r.notes.includes('مدى حر');
}

// ─── تقطيع الأسماء ───

const CURRENCIES = new Set([
  'usd', 'eur', 'gbp', 'try', 'sar', 'aed', 'brl', 'inr', 'idr', 'myr', 'php', 'cad', 'aud', 'jpy', 'pln', 'mxn', 'zar', 'egp', 'kwd',
  'qar', 'bhd', 'omr', 'jod', 'mad', 'tnd', 'dzd', 'ngn', 'kes', 'ghs', 'pkr', 'bdt', 'lkr', 'thb', 'vnd', 'krw', 'cny', 'hkd', 'twd',
  'sgd', 'nzd', 'chf', 'sek', 'nok', 'dkk', 'czk', 'huf', 'ron', 'bgn', 'uah', 'rub', 'kzt', 'clp', 'cop', 'pen', 'ars', 'uyu', 'mru',
  'xof', 'xaf',
]);

const REGIONS = new Set([
  'us', 'uk', 'eu', 'tr', 'sa', 'ae', 'br', 'in', 'id', 'my', 'ph', 'ca', 'au', 'jp', 'pl', 'mx', 'de', 'fr', 'it', 'es', 'nl', 'latam',
  'mena', 'gcc', 'sg', 'kr', 'na', 'asia', 'row', 'at', 'be', 'ch', 'se', 'no', 'dk', 'fi', 'ie', 'pt', 'gr', 'cz', 'hu', 'ro', 'bg',
  'sk', 'si', 'hr', 'nz', 'za', 'eg', 'ma', 'dz', 'tn', 'kw', 'qa', 'bh', 'om', 'jo', 'lb', 'iq', 'th', 'vn', 'hk', 'tw', 'cn', 'pk',
  'bd', 'ng', 'ke', 'ar', 'cl', 'co', 'pe', 'ua', 'ru', 'kz', 'il', 'mr', 'ml', 'sn',
]);

/** رموز مناطق تشبه كلمات إنجليزية: تُعدّ منطقة فقط إن كُتبت بحروف كبيرة منفصلة (ID، IN…) أو جاءت من عمود الدولة. */
const AMBIGUOUS = new Set(['in', 'id', 'it', 'no', 'at', 'be', 'my', 'na', 'row', 'co', 'ma', 'ar', 'om', 'us']);
/**
 * في اسم منتجنا تكون هذه منطقة فقط بين قوسين أو من عمودَي الدولة والمنطقة: «Player ID» ليست إندونيسيا، ومنطقة
 * زائدة في منتجنا توسّع ما يطابقه (عكس الأمان).
 */
const STRICT_OURS = new Set(['in', 'id', 'it', 'no', 'at', 'be', 'na', 'co', 'ma', 'ar', 'om']);

/** أسماء مناطق طويلة ← رمزها. */
const REGION_ALIASES: Array<[RegExp, string]> = [
  [/\bunited states( of america)?\b/g, 'us'],
  [/\busa\b/g, 'us'],
  [/\bunited kingdom\b/g, 'uk'],
  [/\bgreat britain\b/g, 'uk'],
  [/\bgb\b/g, 'uk'],
  [/\beurope(an)?\b/g, 'eu'],
  [/\bnorth america\b/g, 'na'],
  [/\blatin america\b/g, 'latam'],
  [/\bmiddle east\b/g, 'mena'],
  [/\bsaudi arabia\b/g, 'sa'],
  [/\bunited arab emirates\b/g, 'ae'],
  [/\buae\b/g, 'ae'],
  [/\bksa\b/g, 'sa'],
  [/\bturkey\b|\bturkiye\b/g, 'tr'],
  [/\bbrazil\b/g, 'br'],
  [/\bindia\b/g, 'in'],
  [/\bindonesia\b/g, 'id'],
  [/\bmalaysia\b/g, 'my'],
  [/\bphilippines\b/g, 'ph'],
  [/\bsingapore\b/g, 'sg'],
  [/\bcanada\b/g, 'ca'],
  [/\baustralia\b/g, 'au'],
  [/\bjapan\b/g, 'jp'],
  [/\bpoland\b/g, 'pl'],
  [/\bmexico\b/g, 'mx'],
  [/\bgermany\b/g, 'de'],
  [/\bfrance\b/g, 'fr'],
  [/\bitaly\b/g, 'it'],
  [/\bspain\b/g, 'es'],
  [/\bnetherlands\b/g, 'nl'],
  [/\bkorea\b/g, 'kr'],
  [/\brest of (the )?world\b/g, 'row'],
];

/** كلمات لا تميّز منتجًا من آخر (أو تتعلق بطريقة التسليم لا بالمنتج)، ورموز المناطق الملتبسة حين لا تكون منطقة. */
const FILLER = new Set([
  'auto', 'direct', 'topup', 'top', 'up', 'the', 'mobile', 'id', 'via', 'player', 'game', 'gift', 'card', 'cards', 'code', 'pin', 'wallet',
  'voucher', 'digital', 'key', 'account', 'redeem', 'recharge', 'and', 'of', 'for', 'in', 'with', 'bonus', 'plus', 'x', 'other',
  ...AMBIGUOUS,
]);
/** لا تُحسب منطقة ولا كلمة. */
const IGNORED = new Set(['global', 'international', 'worldwide', 'ww']);

export interface NameTokens {
  /** الأعداد مرتّبة بلا تكرار. */
  numbers: string[];
  currencies: Set<string>;
  regions: Set<string>;
  words: Set<string>;
}

/** يوحّد النص: حروف صغيرة، & ← and، فواصل الآلاف (1,000 و 1 000 ← 1000)، والكسور العشرية كرمز واحد. */
export function normalizeName(text: string): string {
  let s = text.normalize('NFKC').toLowerCase().replace(/&/g, ' and ');
  // فواصل الآلاف: 1,000 أو 1 000 أو 1.000.000 (مكررة حتى تُدمج كل المجموعات)
  for (let i = 0; i < 3; i++) s = s.replace(/(\d)[, \u00a0\u202f](\d{3})(?!\d)/g, '$1$2');
  // 10.50 ← 10d5: كسر عشري لا يُفكّك إلى عددين
  s = s.replace(/(\d+)\.(\d+)/g, (m) => String(Number(m)).replace('.', 'd'));
  return s;
}

/** يستخرج أسماء المناطق الطويلة (United States ← us) من نص موحّد، ويعيد النص دونها. */
function takeAliases(s: string, regions: Set<string>): string {
  let out = s;
  for (const [re, code] of REGION_ALIASES) {
    out = out.replace(re, () => {
      regions.add(code);
      return ' ';
    });
  }
  return out;
}

/** رموز كُتبت بحروف كبيرة منفصلة في النص الأصلي (ID، US…)، ورموز بين قوسين. */
function marked(text: string): { upper: Set<string>; parens: Set<string> } {
  const t = text.normalize('NFKC');
  const upper = new Set<string>();
  const parens = new Set<string>();
  for (const m of t.matchAll(/(?<![A-Za-z])([A-Z]{2,5})(?![A-Za-z])/g)) upper.add(m[1].toLowerCase());
  for (const m of t.matchAll(/\(([A-Za-z]{2,5})\)/g)) parens.add(m[1].toLowerCase());
  return { upper, parens };
}

/**
 * يقطّع نصًا: الأعداد، العملات، المناطق، والكلمات الباقية دون الحشو والكلمات ذات الحرف الواحد.
 * `extraRegions`: رموز من عمودَي الدولة والمنطقة (تُعدّ منطقة دائمًا). `side`: «ours» لمنتجنا (رموز ملتبسة
 * أقل تُعدّ منطقة)، «offer» للعرض الجديد (كل رمز كبير يُعدّ منطقة، فيضيق التطابق).
 */
export function nameTokens(text: string, extraRegions: Iterable<string> = [], side: 'ours' | 'offer' = 'offer'): NameTokens {
  const { upper, parens } = marked(text);
  const numbers = new Set<string>();
  const currencies = new Set<string>();
  const regions = new Set<string>();
  const words = new Set<string>();
  const clean = takeAliases(normalizeName(text), regions).replace(/[^a-z0-9 ]+/g, ' ');
  for (const t of clean.split(/\s+/)) {
    if (!t || IGNORED.has(t)) continue;
    if (/^\d+$/.test(t)) {
      numbers.add(String(Number(t)));
      continue;
    }
    if (CURRENCIES.has(t)) {
      currencies.add(t);
      continue;
    }
    if (REGIONS.has(t)) {
      const isRegion = !AMBIGUOUS.has(t) || parens.has(t) || (upper.has(t) && !(side === 'ours' && STRICT_OURS.has(t)));
      if (isRegion) {
        regions.add(t);
        continue;
      }
    }
    if (FILLER.has(t) || t.length < 2) continue;
    words.add(t);
  }
  for (const r of extraRegions) regions.add(r);
  return { numbers: [...numbers].sort(), currencies, regions, words };
}

/** رموز منطقة من عمودَي الدولة والمنطقة: ما كان رمزًا أو اسمًا معروفًا فقط (النص العربي و«Other» يُتركان). */
export function columnRegions(...cols: string[]): string[] {
  const out = new Set<string>();
  for (const c of cols) {
    const s = takeAliases(normalizeName(c), out).replace(/[^a-z0-9 ]+/g, ' ');
    for (const t of s.split(/\s+/)) if (t && REGIONS.has(t)) out.add(t);
  }
  return [...out];
}

/** تقطيع منتجنا: اسم عرض المورّد الحالي + عمود القيمة + الدولة والمنطقة. */
export function ourTokens(r: OfferRow): NameTokens {
  return nameTokens(`${r.name} ${r.value}`, columnRegions(r.country, r.region), 'ours');
}

/** تقطيع العرض الجديد: اسمه + عمود الدولة (يضيّق المطابقة فقط). */
export function offerTokens(r: OfferRow): NameTokens {
  return nameTokens(r.name, columnRegions(r.country), 'offer');
}

/** مفاتيح الألعاب والإصدارات (Steam، Xbox One، CD Key، Edition، PC) لا تُطابق أبدًا: تختلف بالمنصة والإصدار. */
export function isGameKey(r: Pick<OfferRow, 'name' | 'category'>): boolean {
  return /\bsteam\b|\bxbox one\b|\bcd[\s-]?key\b|\bedition\b|\bpc\b/i.test(r.name)
    || r.category.includes('مفاتيح ألعاب') || /\bsteam\b|\bpc\b/i.test(r.category);
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

/**
 * هل العرض الجديد هو منتجنا نفسه؟ الأعداد نفسها (ولا بد من عدد)، العملة نفسها إن ذكرها الاثنان، تشابه الكلمات
 * ≥ 0.75، وأمان المنطقة: منطقة العرض فارغة أو جزء من منطقة منتجنا (بطاقة لاتينية أو ماليزية لا تطابق منتجًا
 * بلا منطقة).
 */
export function tokensMatch(ours: NameTokens, offer: NameTokens): boolean {
  if (!ours.numbers.length || ours.numbers.join(' ') !== offer.numbers.join(' ')) return false;
  if (ours.currencies.size && offer.currencies.size && !sameSet(ours.currencies, offer.currencies)) return false;
  if ([...offer.regions].some((r) => !ours.regions.has(r))) return false;
  return jaccard(ours.words, offer.words) >= 0.75;
}

// ─── الاقتراحات ───

/** منتج من متجرنا كما تقرؤه الخدمة من قاعدة البيانات. */
export interface MatchProduct {
  id: string;
  sku: string;
  nameAr: string;
  sellPrice: number;
  currency: string;
  /** المورّدون الحاليون الذين له عندهم ربط مفعّل (أسماء العمود: GamesDrop، Reloadly). */
  activeSuppliers: Set<string>;
  /** له ربط (مفعّل أو لا) عند المورّد الجديد. */
  linkedToTarget: boolean;
}

export interface MatchSuggestion {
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
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * يقترح لكل منتج نبيعه اليوم أرخص عرض مطابق عند المورّد الجديد (`target`، اسمه في عمود «المورد»):
 * - تكلفتنا الحالية = أرخص صف من مورّد حالي مرتبط بالمنتج وللمنتج عنده ربط مفعّل؛
 * - يُقترح فقط إن كان العرض أرخص بنصف بالمئة على الأقل، والعرض متوفر وغير مرتبط بأي منتج (في الملف أو في
 *   `takenOffers`)، والمنتج غير مربوط أصلًا بهذا المورّد؛
 * - العرض الواحد لا يُقترح لمنتجين: يأخذه صاحب التوفير الأكبر.
 */
export function suggestMatches(
  rows: OfferRow[],
  target: string,
  products: ReadonlyMap<string, MatchProduct>,
  takenOffers: ReadonlySet<string>,
): MatchSuggestion[] {
  // عروض المورّد الجديد، مفهرسة بأعدادها (المطابقة تشترط الأعداد نفسها)
  const byNumbers = new Map<string, Array<{ row: OfferRow; tokens: NameTokens }>>();
  for (const r of rows) {
    if (r.supplier !== target || r.priceUsd === null || !r.available || !r.offerId) continue;
    if (r.linked.length || takenOffers.has(r.offerId) || isGameKey(r)) continue;
    const tokens = offerTokens(r);
    if (!tokens.numbers.length) continue;
    const key = tokens.numbers.join(' ');
    const list = byNumbers.get(key) ?? [];
    list.push({ row: r, tokens });
    byNumbers.set(key, list);
  }

  // صفوف تكلفتنا الحالية لكل منتج
  const current = new Map<string, OfferRow[]>();
  for (const r of rows) {
    if (!isCostRow(r)) continue;
    for (const sku of r.linked) {
      const p = products.get(sku);
      if (!p || !p.activeSuppliers.has(r.supplier)) continue;
      const list = current.get(sku) ?? [];
      list.push(r);
      current.set(sku, list);
    }
  }

  const all: MatchSuggestion[] = [];
  for (const [sku, cur] of current) {
    const p = products.get(sku)!;
    if (p.linkedToTarget) continue;
    const cheapest = cur.reduce((a, b) => (b.priceUsd! < a.priceUsd! ? b : a));
    const currentCost = cheapest.priceUsd!;
    let best: OfferRow | null = null;
    for (const ours of cur) {
      if (isGameKey(ours)) continue;
      const t = ourTokens(ours);
      for (const cand of byNumbers.get(t.numbers.join(' ')) ?? []) {
        if (cand.row.priceUsd! >= currentCost * MIN_SAVING_FACTOR) continue;
        // شحن مباشر لا يُستبدل برمز ولا العكس: الزبون ينتظر ما اشتراه
        if (ours.delivery && cand.row.delivery && ours.delivery !== cand.row.delivery) continue;
        if (best && best.priceUsd! <= cand.row.priceUsd!) continue;
        if (tokensMatch(t, cand.tokens)) best = cand.row;
      }
    }
    if (!best) continue;
    all.push({
      productId: p.id,
      productSku: p.sku,
      productName: p.nameAr,
      sellPrice: p.sellPrice,
      sellCurrency: p.currency,
      currentSupplier: cheapest.supplier,
      currentCost: round4(currentCost),
      providerSku: best.offerId,
      offerName: best.name,
      newCost: round4(best.priceUsd!),
      savingPercent: Math.round(((currentCost - best.priceUsd!) / currentCost) * 1000) / 10,
    });
  }

  all.sort((a, b) => b.savingPercent - a.savingPercent || a.productSku.localeCompare(b.productSku));
  const used = new Set<string>();
  return all.filter((s) => (used.has(s.providerSku) ? false : (used.add(s.providerSku), true)));
}
