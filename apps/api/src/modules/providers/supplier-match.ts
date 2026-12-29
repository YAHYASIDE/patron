/**
 * «منتجات أرخص عند هذا المورّد» (طلب المالك، 19 ديسمبر 2026): يقارن عروض Bulk Epin أو FazerCards في ملف
 * تصدير أسعار الشراء بمنتجاتنا التي نبيعها اليوم عبر GamesDrop أو Reloadly، ويقترح ربط العرض الأرخص.
 * دوال صافية هنا (قراءة CSV، تقطيع الأسماء، المطابقة، الاقتراحات)؛ القراءة والكتابة في SupplierMatchService.
 * المطابقة محافظة عمدًا: اقتراح ناقص أهون من ربط منتج بعرض لمنطقة أو فئة أخرى.
 */
import { COLUMNS, type ExportRow } from './price-export';
import { bulkEpinFieldsCovered } from './adapters/bulkepin.adapter';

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

/** رموز الدول ISO 3166-1 (حرفان؛ gb تُكتب uk). */
const ISO2 = new Set((
  'ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bl bm bn bo bq br bs bt bv bw by bz ca cc cd cf cg ch ci ck '
  + 'cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg eh er es et fi fj fk fm fo fr ga gd ge gf gg gh gi gl gm gn gp gq gr gs gt '
  + 'gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly '
  + 'ma mc md me mf mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg ph pk pl pm pn '
  + 'pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sj sk sl sm sn so sr ss st sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt '
  + 'tv tw tz ua ug uk um us uy uz va vc ve vg vi vn vu wf ws xk ye yt za zm zw'
).split(' '));

/** مناطق واسعة: تُحذف من مجموعة المنطقة إن وُجدت معها دولة بعينها (وسم المورّد للمجموعة لا هوية المنتج). */
const BROAD = new Set(['eu', 'asia', 'row', 'na', 'latam', 'mena', 'gcc', 'apac', 'emea']);

/**
 * رموز تُعدّ منطقة أينما كُتبت (بحروف صغيرة أيضًا): لا تشبه كلمة إنجليزية ولا اسم منتج. غيرها من رموز ISO
 * لا يُعدّ منطقة إلا بين قوسين أو بحروف كبيرة منفصلة أو من عمود الدولة.
 */
const PLAIN_REGIONS = new Set([
  'uk', 'eu', 'tr', 'sa', 'ae', 'br', 'ph', 'ca', 'au', 'jp', 'pl', 'mx', 'de', 'fr', 'es', 'nl', 'latam', 'mena', 'gcc', 'sg', 'kr', 'asia',
  'ch', 'se', 'dk', 'fi', 'ie', 'pt', 'gr', 'cz', 'hu', 'ro', 'bg', 'sk', 'hr', 'nz', 'za', 'eg', 'dz', 'tn', 'kw', 'qa', 'bh', 'jo', 'lb',
  'iq', 'th', 'vn', 'hk', 'tw', 'cn', 'pk', 'bd', 'ng', 'ke', 'cl', 'ua', 'ru', 'kz', 'il', 'mr', 'ml', 'sn', 'apac', 'emea',
]);
/** رموز ISO هي أيضًا كلمات في أسماء المنتجات (PS Plus، Apple TV، GG، CD Key، AI): لا تُعدّ منطقة إلا بين قوسين. */
const PRODUCT_WORDS = new Set(['ps', 'tv', 'gg', 'cd', 'fm', 'ai', 'pc', 'vip', 'xp']);
/**
 * في اسم منتجنا تكون هذه منطقة فقط بين قوسين أو من عمود الدولة: «Player ID» ليست إندونيسيا.
 * (في اسم العرض تُعدّ منطقة إن كُتبت بحروف كبيرة: منطقة زائدة في العرض تمنع التطابق، وهذا الجانب الآمن.)
 */
const STRICT_OURS = new Set(['in', 'id', 'it', 'no', 'at', 'be', 'na', 'co', 'ma', 'ar', 'om', 'is', 'to', 'so', 'do', 'me', 'am', 'as', 'by', 'go', 'my', 'us', 'mt', 'st', 'pa', 'pe', 'ge', 'la', 'li', 'lt']);

/** أسماء الدول والمناطق بالإنجليزية ← رمزها (الأطول أولًا: «south africa» قبل «africa»). */
const COUNTRY_NAMES: ReadonlyArray<[string, string]> = ([
  ['united states of america', 'us'], ['united states', 'us'], ['usa', 'us'], ['america', 'us'],
  ['united kingdom', 'uk'], ['great britain', 'uk'], ['britain', 'uk'], ['england', 'uk'], ['gb', 'uk'],
  ['european union', 'eu'], ['europe', 'eu'], ['european', 'eu'], ['north america', 'na'], ['latin america', 'latam'],
  ['middle east', 'mena'], ['rest of the world', 'row'], ['rest of world', 'row'], ['asia pacific', 'apac'],
  ['saudi arabia', 'sa'], ['ksa', 'sa'], ['saudi', 'sa'], ['united arab emirates', 'ae'], ['uae', 'ae'], ['emirates', 'ae'],
  ['turkey', 'tr'], ['turkiye', 'tr'], ['brazil', 'br'], ['brasil', 'br'], ['india', 'in'], ['indonesia', 'id'], ['malaysia', 'my'],
  ['philippines', 'ph'], ['singapore', 'sg'], ['canada', 'ca'], ['australia', 'au'], ['japan', 'jp'], ['poland', 'pl'],
  ['mexico', 'mx'], ['germany', 'de'], ['france', 'fr'], ['italy', 'it'], ['spain', 'es'], ['netherlands', 'nl'], ['holland', 'nl'],
  ['south korea', 'kr'], ['korea', 'kr'], ['egypt', 'eg'], ['kuwait', 'kw'], ['lebanon', 'lb'], ['pakistan', 'pk'],
  ['bangladesh', 'bd'], ['vietnam', 'vn'], ['viet nam', 'vn'], ['thailand', 'th'], ['qatar', 'qa'], ['bahrain', 'bh'], ['oman', 'om'],
  ['jordan', 'jo'], ['iraq', 'iq'], ['iran', 'ir'], ['syria', 'sy'], ['yemen', 'ye'], ['palestine', 'ps'], ['israel', 'il'],
  ['morocco', 'ma'], ['algeria', 'dz'], ['tunisia', 'tn'], ['libya', 'ly'], ['sudan', 'sd'], ['mauritania', 'mr'], ['senegal', 'sn'],
  ['mali', 'ml'], ['nigeria', 'ng'], ['kenya', 'ke'], ['ghana', 'gh'], ['south africa', 'za'], ['ethiopia', 'et'], ['tanzania', 'tz'],
  ['uganda', 'ug'], ['cameroon', 'cm'], ['ivory coast', 'ci'], ['cote d ivoire', 'ci'], ['china', 'cn'], ['hong kong', 'hk'],
  ['taiwan', 'tw'], ['macau', 'mo'], ['nepal', 'np'], ['sri lanka', 'lk'], ['myanmar', 'mm'], ['cambodia', 'kh'], ['laos', 'la'],
  ['mongolia', 'mn'], ['kazakhstan', 'kz'], ['uzbekistan', 'uz'], ['afghanistan', 'af'], ['russia', 'ru'], ['ukraine', 'ua'],
  ['belarus', 'by'], ['romania', 'ro'], ['bulgaria', 'bg'], ['hungary', 'hu'], ['czech republic', 'cz'], ['czechia', 'cz'],
  ['slovakia', 'sk'], ['slovenia', 'si'], ['croatia', 'hr'], ['serbia', 'rs'], ['greece', 'gr'], ['cyprus', 'cy'], ['malta', 'mt'],
  ['portugal', 'pt'], ['ireland', 'ie'], ['belgium', 'be'], ['luxembourg', 'lu'], ['austria', 'at'], ['switzerland', 'ch'],
  ['denmark', 'dk'], ['norway', 'no'], ['sweden', 'se'], ['finland', 'fi'], ['iceland', 'is'], ['estonia', 'ee'], ['latvia', 'lv'],
  ['lithuania', 'lt'], ['new zealand', 'nz'], ['argentina', 'ar'], ['chile', 'cl'], ['colombia', 'co'], ['peru', 'pe'],
  ['venezuela', 've'], ['ecuador', 'ec'], ['bolivia', 'bo'], ['paraguay', 'py'], ['uruguay', 'uy'], ['guatemala', 'gt'],
  ['honduras', 'hn'], ['nicaragua', 'ni'], ['costa rica', 'cr'], ['panama', 'pa'], ['el salvador', 'sv'], ['dominican republic', 'do'],
  ['puerto rico', 'pr'], ['jamaica', 'jm'], ['haiti', 'ht'], ['cuba', 'cu'],
] as Array<[string, string]>).sort((a, b) => b[0].length - a[0].length);

const NAME_RES: ReadonlyArray<[RegExp, string]> = COUNTRY_NAMES.map(([name, code]) => [new RegExp(`\\b${name}\\b`, 'g'), code]);

/** صيغ مختلفة للاسم نفسه (قبل التقطيع). */
const SYNONYMS: ReadonlyArray<[RegExp, string]> = [
  [/\bplay ?station network\b|\bpsn\b|\bplay station\b/g, 'playstation'],
  [/\bxbox live\b/g, 'xbox'],
];

/**
 * كلمات لا تميّز منتجًا من آخر (طريقة التسليم أو نوع البطاقة). كلمات المنصة (mobile، ios، android، pc، xbox،
 * playstation، switch، steam، trial) ليست هنا: تميّز منتجًا من آخر.
 */
const FILLER = new Set([
  'auto', 'direct', 'topup', 'top', 'up', 'the', 'id', 'via', 'player', 'game', 'gift', 'card', 'code', 'pin', 'wallet',
  'voucher', 'digital', 'key', 'account', 'redeem', 'recharge', 'and', 'of', 'for', 'in', 'with', 'bonus', 'x', 'other', 'prepaid',
  ...STRICT_OURS,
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
  for (const [re, to] of SYNONYMS) s = s.replace(re, ` ${to} `);
  return s;
}

/** يستخرج أسماء الدول والمناطق (Egypt ← eg) من نص موحّد، ويعيد النص دونها. */
function takeCountryNames(s: string, regions: Set<string>): string {
  let out = s.replace(/[^a-z0-9 ]+/g, ' ');
  for (const [re, code] of NAME_RES) {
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

const regionCode = (t: string) => (t === 'gb' ? 'uk' : t);
const isRegionCode = (t: string) => ISO2.has(t) || PLAIN_REGIONS.has(t) || t === 'gb';

/** مفرد الكلمة بلا s الجمع (coins ← coin، months ← month)، على الجانبين بالقاعدة نفسها. */
const singular = (w: string) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/** منطقة واسعة مع دولة بعينها لا تُحسب (Amazon ASIA … TR = تركيا). */
export function normalizeRegions(regions: Set<string>): Set<string> {
  const specific = [...regions].filter((r) => !BROAD.has(r));
  return specific.length ? new Set(specific) : regions;
}

/**
 * يقطّع نصًا: الأعداد، العملات، المناطق، والكلمات الباقية دون الحشو والكلمات ذات الحرف الواحد.
 * `extraRegions`: رموز من عمود الدولة (تُعدّ منطقة دائمًا). `side`: «ours» لمنتجنا (رموز ملتبسة أقل تُعدّ منطقة)،
 * «offer» للعرض الجديد (كل رمز كبير يُعدّ منطقة، فيضيق التطابق).
 */
export function nameTokens(text: string, extraRegions: Iterable<string> = [], side: 'ours' | 'offer' = 'offer'): NameTokens {
  const { upper, parens } = marked(text);
  const numbers = new Set<string>();
  const currencies = new Set<string>();
  const regions = new Set<string>();
  const words = new Set<string>();
  const clean = takeCountryNames(normalizeName(text), regions);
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
    if (isRegionCode(t)) {
      const asWritten = parens.has(t)
        || (PLAIN_REGIONS.has(t) && !PRODUCT_WORDS.has(t))
        || (upper.has(t) && !PRODUCT_WORDS.has(t) && !(side === 'ours' && STRICT_OURS.has(t)));
      if (asWritten) {
        regions.add(regionCode(t));
        continue;
      }
    }
    const w = singular(t);
    if (FILLER.has(w) || FILLER.has(t) || w.length < 2) continue;
    words.add(w);
  }
  for (const r of extraRegions) regions.add(regionCode(r));
  return { numbers: [...numbers].sort(), currencies, regions: normalizeRegions(regions), words };
}

/** رموز منطقة من عمود (رمز ISO أو اسم دولة)؛ النص العربي و«Other» يُتركان. */
export function columnRegions(...cols: string[]): string[] {
  const out = new Set<string>();
  for (const c of cols) {
    const s = takeCountryNames(normalizeName(c), out);
    for (const t of s.split(/\s+/)) if (t && isRegionCode(t)) out.add(regionCode(t));
  }
  return [...out];
}

/**
 * GamesDrop يلحق باسم العرض «- <المنصة> - <المنطقة>» (المنصة نفسها في عمود الفئة بين قوسين): وسم المورّد لا
 * جزء من اسم المنتج، فيُحذف (الدولة تأتي من عمودها).
 */
function withoutSupplierSuffix(r: OfferRow): string {
  const platform = /\(([^()]+)\)\s*$/.exec(r.category)?.[1]?.trim();
  if (!platform) return r.name;
  const esc = platform.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return r.name.replace(new RegExp(`\\s+-\\s+${esc}\\s+-\\s+[^-]*$`, 'i'), '');
}

/**
 * تقطيع منتجنا: اسم عرض المورّد الحالي + عمود القيمة + عمود الدولة. عمود «المنطقة» يُستعمل فقط إن لم يذكر
 * الاسم ولا الدولة منطقة (هو غالبًا وسم مجموعة: Europe، Asia).
 */
export function ourTokens(r: OfferRow): NameTokens {
  const t = nameTokens(`${withoutSupplierSuffix(r)} ${r.value}`, columnRegions(r.country), 'ours');
  if (t.regions.size === 0) for (const c of columnRegions(r.region)) t.regions.add(c);
  return { ...t, regions: normalizeRegions(t.regions) };
}

/** تقطيع العرض الجديد: اسمه + عمود الدولة. */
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

/** عملة البلد المحلية، لمنتج ذكر منطقته ولم يذكر عملته. */
const REGION_CURRENCY: Record<string, string> = {
  us: 'usd', uk: 'gbp', gb: 'gbp', tr: 'try', sa: 'sar', ae: 'aed', br: 'brl', pl: 'pln', in: 'inr', id: 'idr', my: 'myr',
  ph: 'php', ca: 'cad', au: 'aud', jp: 'jpy', mx: 'mxn', za: 'zar', eg: 'egp', kw: 'kwd', qa: 'qar', om: 'omr', bh: 'bhd',
  sg: 'sgd', th: 'thb', kr: 'krw', hk: 'hkd', nz: 'nzd', ch: 'chf', se: 'sek', no: 'nok', dk: 'dkk', cz: 'czk', hu: 'huf',
  ro: 'ron', il: 'ils', cl: 'clp', co: 'cop', pe: 'pen', ar: 'ars', ua: 'uah', ru: 'rub', kz: 'kzt', ng: 'ngn', pk: 'pkr',
  eu: 'eur', de: 'eur', fr: 'eur', it: 'eur', es: 'eur', nl: 'eur', be: 'eur', at: 'eur', ie: 'eur', pt: 'eur', fi: 'eur', gr: 'eur',
};
function impliedCurrencies(regions: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const r of regions) {
    const c = REGION_CURRENCY[r];
    if (!c) return new Set();
    out.add(c);
  }
  return out;
}

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

/**
 * هل العرض الجديد هو منتجنا نفسه؟
 * - الأعداد نفسها (ولا بد من عدد)، وعملة العرض إن ذُكرت هي عملة منتجنا؛
 * - الكلمات المميِّزة نفسها تمامًا (لا Warzone ولا iOS ولا Trial زائدة، ولا Lite ولا Family ناقصة)؛
 * - المنطقة نفسها تمامًا: منتج إقليمي لا يطابق عرضًا بلا منطقة، ومنتج بلا منطقة لا يطابق عرضًا إقليميًا.
 */
export function tokensMatch(ours: NameTokens, offer: NameTokens): boolean {
  if (!ours.numbers.length || ours.numbers.join(' ') !== offer.numbers.join(' ')) return false;
  // عملة العرض يجب أن تكون عملة منتجنا نفسها (Amazon 10 لا يطابق Amazon 10 GBP). منتجنا بلا عملة مكتوبة
  // تُستنتج عملته من منطقته (منتج أمريكي = دولار)؛ بلا عملة ولا منطقة لا يطابق عرضًا بعملة
  const ourCurrencies = ours.currencies.size ? ours.currencies : impliedCurrencies(ours.regions);
  if (offer.currencies.size && !sameSet(ourCurrencies, offer.currencies)) return false;
  if (!sameSet(ours.regions, offer.regions)) return false;
  // الكلمات المميِّزة نفسها تمامًا في الاتجاهين: لا Warzone زائدة في العرض، ولا Lite/Family/Ultimate ناقصة منه
  return sameSet(ours.words, offer.words);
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
  /** مفاتيح حقول اللعبة التي يملؤها الزبون (player_id، zone_id…). */
  inputKeys?: string[];
}

/**
 * حقول المستلم التي يطلبها عرض شحن، من ملاحظات الملف: Bulk Epin «حقول المستلم: a، b»، وFazerCards «يحتاج الخادم
 * أو المنطقة» (حقل خادم).
 */
export function requiredFieldsOf(notes: string): string[] {
  const out: string[] = [];
  const m = /حقول المستلم:\s*([^؛]+)/.exec(notes);
  if (m) out.push(...m[1].split(/[،,]/).map((f) => f.trim()).filter(Boolean));
  if (notes.includes('يحتاج الخادم أو المنطقة')) out.push('server');
  return out;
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
        // عرض شحن يطلب حقلًا لا يملؤه زبوننا (رقم خادم مثلًا) سيُرفض عند الشراء: لا يُقترح
        const fields = requiredFieldsOf(cand.row.notes);
        if (fields.length && !bulkEpinFieldsCovered(fields, p.inputKeys ?? [])) continue;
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
