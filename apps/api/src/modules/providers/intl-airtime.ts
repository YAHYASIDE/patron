/**
 * رصيد الهاتف للدول (قرار المالك، 18 ديسمبر 2026: «لا أريد شيئًا يدويًا. أضف كل أنواع الرصيد، واترك
 * رصيد موريتانيا»): كل مشغّلي Reloadly في كل الدول عدا موريتانيا، رصيدًا وباقات إنترنت وباقات ورموزًا،
 * تُشحن تلقائيًا بعد الدفع. دوال صافية فقط؛ القراءة من Reloadly والكتابة في IntlAirtimeService.
 *
 * - كل فئة منتج: FIXED بقيم محلية ← منتج لكل قيمة؛ FIXED بقيم بعملة الحساب فقط ← منتج لكل قيمة؛
 *   RANGE ← سلّم قيم مستديرة معتادة لعملة البلد (لا كل رقم بين الحدّين).
 * - التكلفة كما يحسبها المحوّل قبل الشراء (القيمة المحلية ÷ سعر الصرف، مقرّبة لأعلى)، والبيع بها + 10%.
 * - قاعدة تغيّر السعر (airtimePriceRule): الغلاء يرفع أسعار البيع بالنسبة نفسها فيبقى الربح كما كان،
 *   والسعر المجمّد (metadata.priceLocked) لا يتغيّر ويتوقف البيع فقط إن بلغت التكلفة سعر البيع،
 *   والرخص تنبيه فقط ولا يُخفَّض سعر آليًا. لا يُخفى منتج بسبب الغلاء أبدًا.
 */
import { ceilCents, ceilTo, floorPrice, listPriceFor, maxCost } from '../../bootstrap/supplier-pack';
import { afterDiscount } from './gamesdrop-activation';
import type { RlOperator } from './reloadly-census';

export const AIRTIME_CATEGORY = {
  slug: 'intl-airtime', nameAr: 'رصيد الهاتف للدول', nameEn: 'International mobile top-up', sortOrder: 8,
};
/** بادئة رموز المنتجات (SKU)؛ ما بعدها `<operatorId>-<القيمة>` أو `<operatorId>-USD<القيمة>`. */
export const AIRTIME_SKU_PREFIX = 'AIR-';
/** بادئة ألعاب الدول (حقل رقم الهاتف بصيغة البلد). */
export const AIRTIME_GAME_PREFIX = 'air-';
/** رصيد موريتانيا يبقى لمنتجاتنا الحالية (TOP-MATTEL-* وغيرها) وللموردين المحليين. */
export const EXCLUDED_COUNTRIES: ReadonlySet<string> = new Set(['MR']);
/** أقل رصيد في حساب Reloadly (بالدولار) ليظهر القسم للزبائن. */
export const MIN_BALANCE_USD = 10;
/** حدود معقولة لتكلفة القطعة بالدولار: لا فئات زهيدة جدًا ولا ضخمة. */
const MIN_COST = 0.1;
const MAX_COST = 200;
/** أقصى عدد قيم لمشغّل واحد (بعض المشغّلين يعرضون عشرات الفئات). */
const MAX_PER_OPERATOR = 40;
/** قيم السلّم بالدولار للمشغّلين ذوي المدى، تُحوَّل إلى عملة البلد ثم تُستدار. */
const LADDER_USD = [1, 2, 5, 10, 20, 50];
/** الأرقام «المستديرة» المعتادة: 1، 2، 2.5، 3، 5 مضروبةً في قوى العشرة. */
const NICE = [1, 2, 2.5, 3, 5];
/** فرق نسبي في التكلفة أصغر من هذا لا يُعدّ غلاءً ولا رخصًا (تذبذب سعر الصرف اليومي). */
export const COST_EPS = 0.005;

export type AirtimeKind = 'airtime' | 'data' | 'bundle' | 'pin';

/** مشغّل كما يعيده Reloadly، مع الحقول التي يحتاجها التخطيط فوق ما يقرؤه الإحصاء. */
export interface AirtimeOperator extends RlOperator {
  supportsLocalAmounts?: boolean;
  localFixedAmountsDescriptions?: Record<string, string> | null;
  fixedAmountsDescriptions?: Record<string, string> | null;
}

export type Named = { ar: string; en: string };

export type AirtimeOffer = {
  sku: string;
  /** رمز المورّد: `<operatorId>:<قيمة محلية>` أو `<operatorId>:usd:<قيمة بالدولار>`. */
  providerSku: string;
  operatorId: number;
  country: string;
  kind: AirtimeKind;
  faceValue: number;
  faceCurrency: string;
  cost: number;
  sell: number;
  maxCost: number;
  nameAr: string;
  nameEn: string;
  description: string;
  /** المنتج يحتاج رقم هاتف (كل الأنواع عدا الرموز). */
  needsPhone: boolean;
  /**
   * قيمة من سلّم المدى (لا فئة ثابتة من Reloadly): السلّم يتغيّر مع سعر الصرف، فلا يُضاف إلا لمشغّل
   * ليست له منتجات بعد، وإلا تكاثرت القيم كل يوم.
   */
  ladder: boolean;
  metadata: Record<string, unknown>;
};

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const nums = (a: unknown): number[] => (Array.isArray(a) ? a.map(num).filter((n): n is number => n !== null && n > 0) : []);
/** يزيل ضجيج الأعداد العشرية (0.1 + 0.2). */
const clean = (n: number) => Number(n.toPrecision(10));
/** التكلفة بالدولار كما يحسبها المحوّل قبل الشراء: لأعلى بأربعة أرقام عشرية. */
export const costOfLocal = (amount: number, rate: number) => Math.ceil((amount / rate) * 10_000) / 10_000;

/** نوع منتجات المشغّل من أعلام Reloadly. */
export function kindOf(op: Pick<AirtimeOperator, 'pin' | 'data' | 'bundle'>): AirtimeKind {
  if (op.pin === true) return 'pin';
  if (op.data === true) return 'data';
  if (op.bundle === true) return 'bundle';
  return 'airtime';
}

/** أقرب رقم مستدير (1، 2، 2.5، 3، 5 × 10^k) بالمقياس اللوغاريتمي. */
export function niceRound(x: number): number {
  if (!(x > 0)) return 0;
  const mag = 10 ** Math.floor(Math.log10(x));
  let best = mag;
  let bestDist = Infinity;
  for (const k of [...NICE, 10]) {
    const v = k * mag;
    const d = Math.abs(Math.log(v / x));
    if (d < bestDist) {
      bestDist = d;
      best = v;
    }
  }
  return clean(best);
}

/**
 * قيم مشغّل بالمدى: قيم مستديرة تعادل 1، 2، 5، 10، 20، 50 دولارًا بعملة البلد، داخل [min, max].
 * rate = وحدات العملة في الدولار (1 للدولار نفسه). إن لم تقع أي قيمة في المدى يُؤخذ الحدّ الأدنى.
 */
export function rangeLadder(min: number | null, max: number | null, rate: number): number[] {
  const lo = min !== null && min > 0 ? min : 0;
  const hi = max !== null && max > 0 ? max : Infinity;
  if (lo > hi || !(rate > 0)) return [];
  const out: number[] = [];
  for (const usd of LADDER_USD) {
    const v = niceRound(usd * rate);
    if (v >= lo && v <= hi && !out.includes(v)) out.push(v);
  }
  if (!out.length && lo > 0) out.push(clean(lo));
  return out.sort((a, b) => a - b);
}

// ─── الأسماء ───

const regionAr = new Intl.DisplayNames(['ar'], { type: 'region' });
const regionEn = new Intl.DisplayNames(['en'], { type: 'region' });
const currencyAr = new Intl.DisplayNames(['ar'], { type: 'currency' });

/** اسم الدولة بالعربية والإنجليزية من رمزها. */
export function countryName(iso: string): Named {
  let ar = iso;
  let en = iso;
  try {
    ar = regionAr.of(iso) ?? iso;
    en = regionEn.of(iso) ?? iso;
  } catch {
    /* رمز غير معروف: يبقى كما هو */
  }
  return { ar, en };
}

/** أسماء قصيرة مألوفة للعملات في أسماء المنتجات («1000 فرنك»، «220 ليرة»). */
const CURRENCY_SHORT: Record<string, string> = {
  XOF: 'فرنك', XAF: 'فرنك', GNF: 'فرنك', CDF: 'فرنك', RWF: 'فرنك', BIF: 'فرنك', KMF: 'فرنك', DJF: 'فرنك', CHF: 'فرنك',
  EUR: 'يورو', USD: 'دولار', TRY: 'ليرة', LBP: 'ليرة', SYP: 'ليرة', MAD: 'درهم', AED: 'درهم', SAR: 'ريال', QAR: 'ريال',
  OMR: 'ريال', YER: 'ريال', IRR: 'ريال', BRL: 'ريال', EGP: 'جنيه', SDG: 'جنيه', GBP: 'جنيه', DZD: 'دينار', TND: 'دينار',
  LYD: 'دينار', JOD: 'دينار', KWD: 'دينار', BHD: 'دينار', IQD: 'دينار', RSD: 'دينار', INR: 'روبية', PKR: 'روبية',
  LKR: 'روبية', NPR: 'روبية', IDR: 'روبية', NGN: 'نيرة', GHS: 'سيدي', KES: 'شلن', UGX: 'شلن', TZS: 'شلن', SOS: 'شلن',
  ETB: 'بر', ZAR: 'راند', MXN: 'بيزو', COP: 'بيزو', PHP: 'بيزو', ARS: 'بيزو', CLP: 'بيزو', DOP: 'بيزو', CUP: 'بيزو',
  BDT: 'تاكا', RUB: 'روبل', UAH: 'هريفنيا', PLN: 'زلوتي', RON: 'ليو', CNY: 'يوان', MYR: 'رينغيت', THB: 'بات',
  VND: 'دونغ', HTG: 'غورد', GMD: 'دالاسي', MGA: 'أرياري', AFN: 'أفغاني', CAD: 'دولار', AUD: 'دولار', LRD: 'دولار',
  JMD: 'دولار', TTD: 'دولار', GYD: 'دولار', XCD: 'دولار', SLE: 'ليون', SLL: 'ليون', ZMW: 'كواشا', MWK: 'كواشا',
  MZN: 'متكال', AOA: 'كوانزا', BWP: 'بولا', NAD: 'دولار', HNL: 'لمبيرا', GTQ: 'كتزال', NIO: 'كوردوبا', PEN: 'سول',
  BOB: 'بوليفيانو', PYG: 'غواراني', UYU: 'بيزو', CRC: 'كولون', PAB: 'بالبوا', VES: 'بوليفار', HUF: 'فورنت', CZK: 'كرونة',
  SEK: 'كرونة', NOK: 'كرونة', DKK: 'كرونة', ALL: 'ليك', MKD: 'دينار', BAM: 'مارك', GEL: 'لاري', AMD: 'درام',
  AZN: 'مانات', KZT: 'تينغ', UZS: 'سوم', KGS: 'سوم', TJS: 'سوموني', MMK: 'كيات', KHR: 'رييل', LAK: 'كيب', MNT: 'توغروغ',
};

/** اسم العملة القصير بالعربية، ثم اسمها الكامل من Intl، ثم رمزها. */
export function currencyName(code: string): string {
  if (CURRENCY_SHORT[code]) return CURRENCY_SHORT[code];
  try {
    return currencyAr.of(code) ?? code;
  } catch {
    return code;
  }
}

/** القيمة كما تُكتب في الاسم: بلا أصفار زائدة، وبمنزلتين عشريتين على الأكثر. */
export const amountText = (n: number) => String(Number(n.toFixed(2)));

/** أسماء عربية لأشهر علامات الاتصال؛ غيرها يبقى باسمه اللاتيني. */
const OPERATOR_AR: Array<[RegExp, string]> = [
  [/^orange\b/i, 'أورانج'], [/^vodafone\b/i, 'فودافون'], [/^mtn\b/i, 'إم تي إن'], [/^airtel\b/i, 'إيرتل'],
  [/^moov\b/i, 'موف'], [/^turkcell\b/i, 'تركسل'], [/^turk\s*telekom\b/i, 'ترك تيليكوم'],
  [/^etisalat\b|^e&/i, 'اتصالات'], [/^ooredoo\b/i, 'أوريدو'], [/^zain\b/i, 'زين'], [/^stc\b/i, 'إس تي سي'],
  [/^mobily\b/i, 'موبايلي'], [/^du\b/i, 'دو'], [/^djezzy\b/i, 'جازي'], [/^mobilis\b/i, 'موبيليس'], [/^inwi\b/i, 'إنوي'],
  [/^maroc\s*telecom\b|^iam\b/i, 'اتصالات المغرب'], [/^tunisie\s*telecom\b/i, 'اتصالات تونس'], [/^we\b/i, 'وي'],
  [/^asiacell\b/i, 'آسياسيل'], [/^korek\b/i, 'كورك'], [/^umniah\b/i, 'أمنية'], [/^touch\b/i, 'تاتش'], [/^alfa\b/i, 'ألفا'],
  [/^lebara\b/i, 'ليبارا'], [/^lycamobile\b|^lyca\b/i, 'لايكاموبايل'], [/^free\b/i, 'فري'], [/^sfr\b/i, 'إس إف آر'],
  [/^bouygues\b/i, 'بويغ'], [/^vodacom\b/i, 'فوداكوم'], [/^safaricom\b/i, 'سفاريكوم'], [/^glo\b/i, 'غلو'],
  [/^9mobile\b/i, '9 موبايل'], [/^tigo\b/i, 'تيغو'], [/^claro\b/i, 'كلارو'], [/^movistar\b/i, 'موفيستار'],
  [/^digicel\b/i, 'ديجيسل'], [/^telcel\b/i, 'تلسل'], [/^jio\b/i, 'جيو'], [/^expresso\b/i, 'إكسبريسو'],
  [/^free\s*senegal\b/i, 'فري'], [/^africell\b/i, 'أفريسيل'], [/^libyana\b/i, 'ليبيانا'], [/^almadar\b/i, 'المدار'],
  [/^sudani\b/i, 'سوداني'], [/^syriatel\b/i, 'سيرياتل'], [/^jawwal\b/i, 'جوال'], [/^yemen\s*mobile\b/i, 'يمن موبايل'],
  [/^ufone\b/i, 'يوفون'], [/^jazz\b/i, 'جاز'], [/^telenor\b/i, 'تيلينور'], [/^grameenphone\b/i, 'جرامين فون'],
  [/^robi\b/i, 'روبي'], [/^banglalink\b/i, 'بنغلالينك'], [/^t-?mobile\b/i, 'تي موبايل'], [/^at&t\b/i, 'إيه تي آند تي'],
  [/^verizon\b/i, 'فيرايزون'], [/^tim\b/i, 'تيم'], [/^wind\b/i, 'ويند'], [/^o2\b/i, 'أو 2'], [/^ee\b/i, 'إي إي'],
  [/^three\b|^3\b/i, 'ثري'], [/^salam\b/i, 'سلام'],
];

/** كلمات النوع في آخر اسم Reloadly («Turkcell Turkey Data»، «Lebara France PIN»). */
const KIND_WORDS = /\b(data|bundles?|pin|pins|airtime|internet|top\s*-?up|topup|recharge|prepaid|mobile\s+data|e-?pin)\b/gi;

/**
 * اسم المشغّل دون اسم الدولة وكلمات النوع: «Orange Senegal Data» ← «Orange». إن لم يبقَ شيء يبقى الاسم كما هو.
 */
export function operatorBase(name: string, ...countries: Array<string | null | undefined>): string {
  const raw = name.trim().replace(/\s+/g, ' ');
  let stripped = raw;
  // اسم الدولة كما يكتبه Reloadly («Turkey») وكما يكتبه Intl («Türkiye»)
  for (const c of countries) {
    if (!c?.trim()) continue;
    const esc = c.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    stripped = stripped.replace(new RegExp(`(^|\\s)${esc}(?=\\s|$)`, 'gi'), ' ');
  }
  stripped = stripped
    .replace(KIND_WORDS, ' ')
    .replace(/[()]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s*[-–|/]\s*$/g, '')
    .trim();
  return stripped.length >= 2 ? stripped : raw;
}

/** اسم المشغّل بالعربية: العلامة المعروفة بالعربية وما بعدها كما هو. */
export function operatorAr(base: string): string {
  for (const [re, ar] of OPERATOR_AR) {
    const m = re.exec(base);
    if (m) {
      const rest = base.slice(m[0].length).trim();
      return rest ? `${ar} ${rest}` : ar;
    }
  }
  return base;
}

const KIND_LABEL: Record<AirtimeKind, Named & { rank: number }> = {
  airtime: { ar: 'رصيد', en: 'top-up', rank: 1 },
  data: { ar: 'باقة إنترنت', en: 'data bundle', rank: 2 },
  bundle: { ar: 'باقة', en: 'bundle', rank: 3 },
  pin: { ar: 'بطاقة', en: 'PIN', rank: 4 },
};

/** وصف الفئة من Reloadly («10GB 30 Days») بمفتاح القيمة كما يكتبه (220 أو 220.00). */
function describe(map: Record<string, string> | null | undefined, amount: number): string | null {
  if (!map || typeof map !== 'object') return null;
  for (const [k, v] of Object.entries(map)) {
    if (num(k) !== null && Math.abs(Number(k) - amount) < 1e-9 && typeof v === 'string' && v.trim()) {
      return v.trim().replace(/\s+/g, ' ').slice(0, 80);
    }
  }
  return null;
}

/** الاسمان والوصف لمنتج واحد. */
export function airtimeNames(
  kind: AirtimeKind, op: { ar: string; en: string }, country: Named, amount: number, currency: string, note: string | null,
) {
  const money = currency === 'USD' ? `${amountText(amount)}$` : `${amountText(amount)} ${currencyName(currency)}`;
  const moneyEn = currency === 'USD' ? `$${amountText(amount)}` : `${amountText(amount)} ${currency}`;
  const extra = note ? ` (${note})` : '';
  const label = KIND_LABEL[kind];
  const nameAr = kind === 'pin'
    ? `بطاقة ${op.ar} ${country.ar} ${money} (رمز)${extra}`
    : `${label.ar} ${op.ar} ${country.ar} ${money}${extra}`;
  const nameEn = kind === 'pin'
    ? `${op.en} ${country.en} ${moneyEn} PIN${extra}`
    : `${op.en} ${country.en} ${moneyEn} ${label.en}${extra}`;
  const description = kind === 'pin'
    ? `بطاقة شحن ${op.ar} في ${country.ar}: يصلك الرمز بعد تأكيد الدفع وتستعمله على خط من هذه الشبكة.`
    : `${label.ar} يُشحن تلقائيًا إلى الرقم الذي تكتبه بعد تأكيد الدفع. الشبكة: ${op.ar} (${country.ar}). ` +
      'تأكّد أن الرقم تابع لهذه الشبكة وفي هذه الدولة؛ الشحن لا يُسترجع بعد وصوله.';
  return { nameAr: nameAr.slice(0, 200), nameEn: nameEn.slice(0, 200), description };
}

// ─── رقم الهاتف ───

/** مفاتيح اتصال لدول نعرفها، إن لم يرسلها Reloadly. */
const CALLING: Record<string, string[]> = {
  SN: ['221'], ML: ['223'], MA: ['212'], DZ: ['213'], TN: ['216'], EG: ['20'], SA: ['966'], AE: ['971'], TR: ['90'],
  FR: ['33'], ES: ['34'], GB: ['44'], US: ['1'], NG: ['234'], GH: ['233'], CI: ['225'], CM: ['237'], IN: ['91'], PK: ['92'],
};

/**
 * صيغة رقم الهاتف للبلد: «+<المفتاح><الرقم>» أو «00<المفتاح><الرقم>» أو الرقم المحلي وحده (6 إلى 12 رقمًا).
 * بلا مفتاح معروف: أي رقم من 6 إلى 15 رقمًا مع «+» اختيارية.
 */
export function phoneRegex(codes: string[]): string {
  const cc = [...new Set(codes.map((c) => c.replace(/\D/g, '')).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!cc.length) return '^\\+?[0-9]{6,15}$';
  return `^((\\+|00)(${cc.join('|')}))?[0-9]{6,12}$`;
}

/** مفاتيح اتصال البلد: من Reloadly إن أرسلها، وإلا من الجدول الصغير. */
export function callingCodes(iso: string, fromReloadly?: string[] | null): string[] {
  const got = (fromReloadly ?? []).map((c) => String(c).replace(/\D/g, '')).filter(Boolean);
  return got.length ? got : CALLING[iso] ?? [];
}

/** حقل رقم الهاتف في لعبة الدولة (inputSchema). */
export function phoneSchema(country: Named, codes: string[]) {
  const sample = codes[0] ? `+${codes[0]}` : '+';
  return [{
    key: 'phone', labelAr: 'رقم الهاتف المراد شحنه', labelEn: 'Phone number to top up', type: 'tel', required: true,
    regex: phoneRegex(codes), sensitive: false,
    helpAr: `اكتب الرقم مع مفتاح الدولة (${sample}…)، أرقامًا فقط بلا مسافات، لخط في ${country.ar}.`,
    helpFr: `Numéro avec l'indicatif du pays (${sample}…), chiffres uniquement.`,
    helpEn: `Number with the country code (${sample}…), digits only.`,
  }];
}

// ─── التخطيط ───

/** رمز المنتج من رمز المورّد. */
export function airtimeSku(operatorId: number, amount: number, usd: boolean): string {
  return `${AIRTIME_SKU_PREFIX}${operatorId}-${usd ? 'USD' : ''}${amountText(amount)}`;
}

/**
 * كل منتجات مشغّل واحد (قد تكون صفرًا): القيم، والتكلفة، وسعر البيع، والأسماء. لا شيء لموريتانيا ولا لمشغّل
 * بلا دولة أو سعر صرف. `at` يُكتب في metadata.
 */
export function planOperator(op: AirtimeOperator, at: string): AirtimeOffer[] {
  const operatorId = num(op.operatorId ?? op.id);
  const iso = (op.country?.isoName ?? '').toUpperCase();
  if (!operatorId || operatorId <= 0 || !/^[A-Z]{2}$/.test(iso) || EXCLUDED_COUNTRIES.has(iso)) return [];
  const rate = num(op.fx?.rate);
  const localCur = (op.destinationCurrencyCode ?? op.fx?.currencyCode ?? '').toUpperCase();
  const sender = (op.senderCurrencyCode ?? 'USD').toUpperCase();
  // التكلفة والأسعار بالدولار: حساب بعملة أخرى لا يُخطَّط له
  if (sender !== 'USD') return [];
  const localOk = op.supportsLocalAmounts !== false && rate !== null && rate > 0 && /^[A-Z]{3}$/.test(localCur);
  const type = (op.denominationType ?? '').toUpperCase();

  let amounts: number[] = [];
  let usd = false;
  if (type === 'FIXED') {
    const local = nums(op.localFixedAmounts);
    if (localOk && local.length) amounts = local;
    else {
      amounts = nums(op.fixedAmounts);
      usd = true;
    }
  } else if (type === 'RANGE') {
    if (localOk && (num(op.localMinAmount) !== null || num(op.localMaxAmount) !== null)) {
      amounts = rangeLadder(num(op.localMinAmount), num(op.localMaxAmount), rate!);
    } else {
      amounts = rangeLadder(num(op.minAmount), num(op.maxAmount), 1);
      usd = true;
    }
  }
  amounts = [...new Set(amounts.map(clean))].sort((a, b) => a - b);

  const kind = kindOf(op);
  const country = countryName(iso);
  const base = operatorBase(op.name ?? `Operator ${operatorId}`, country.en, op.country?.name);
  const opNames = { ar: operatorAr(base), en: base };
  const label = KIND_LABEL[kind];
  // المشغّل داخل صفحة الدولة: «أورانج» أو «أورانج — باقة إنترنت»
  const area = {
    code: `OP${operatorId}`,
    ar: kind === 'airtime' ? opNames.ar : `${opNames.ar} — ${label.ar}`,
    en: kind === 'airtime' ? opNames.en : `${opNames.en} — ${label.en}`,
    rank: label.rank,
  };
  const out: AirtimeOffer[] = [];
  for (const amount of amounts) {
    const cost = usd ? clean(amount) : costOfLocal(amount, rate!);
    if (cost < MIN_COST || cost > MAX_COST) continue;
    const sell = floorPrice(cost);
    const faceCurrency = usd ? 'USD' : localCur;
    const note = describe(usd ? op.fixedAmountsDescriptions : op.localFixedAmountsDescriptions, amount);
    const names = airtimeNames(kind, opNames, country, amount, faceCurrency, note);
    out.push({
      sku: airtimeSku(operatorId, amount, usd),
      providerSku: usd ? `${operatorId}:usd:${amountText(amount)}` : `${operatorId}:${amountText(amount)}`,
      operatorId, country: iso, kind, faceValue: amount, faceCurrency, cost, sell, maxCost: maxCost(cost, sell),
      ...names,
      needsPhone: kind !== 'pin',
      ladder: type === 'RANGE',
      metadata: {
        reloadlyAirtime: { operatorId, at },
        country: iso, operatorId, operator: op.name ?? null, kind, faceValue: amount, faceCurrency,
        // يجمّع المتجر بالدولة ثم المشغّل (نقاط card-brands وareas نفسها)
        cardBrand: { key: iso.toLowerCase(), ar: country.ar, en: country.en },
        area,
      },
    });
    if (out.length >= MAX_PER_OPERATOR) break;
  }
  return out;
}

/**
 * تكلفة رمز مورّد الآن من بيانات المشغّل، أو null إن لم يعد المشغّل يعرض هذه القيمة (فئة ثابتة حُذفت،
 * أو قيمة خرجت من المدى، أو لا سعر صرف).
 */
export function currentCost(op: AirtimeOperator, providerSku: string): number | null {
  const m = /^(\d+):(usd:)?(\d+(?:\.\d+)?)$/.exec(providerSku);
  if (!m) return null;
  const amount = Number(m[3]);
  const fixed = (op.denominationType ?? '').toUpperCase() === 'FIXED';
  const has = (list: unknown) => nums(list).some((a) => Math.abs(a - amount) < 1e-9);
  const within = (min: unknown, max: unknown) => {
    const lo = num(min);
    const hi = num(max);
    return (lo === null || amount >= lo) && (hi === null || amount <= hi);
  };
  if (m[2]) {
    if ((op.senderCurrencyCode ?? 'USD').toUpperCase() !== 'USD') return null;
    return (fixed ? has(op.fixedAmounts) : within(op.minAmount, op.maxAmount)) ? clean(amount) : null;
  }
  const rate = num(op.fx?.rate);
  if (!rate || rate <= 0 || op.supportsLocalAmounts === false) return null;
  const ok = fixed ? has(op.localFixedAmounts) : within(op.localMinAmount, op.localMaxAmount);
  return ok ? costOfLocal(amount, rate) : null;
}

// ─── قاعدة تغيّر السعر ───

export type FixedPrice = { id: string; currencyCode: string; sellPrice: number };

export type PriceRuleInput = {
  /** سعر البيع الأساسي بالدولار قبل الخصم. */
  sellPrice: number;
  discountPercent: number | null;
  /** أسعار ثابتة بعملات أخرى (قبل الخصم) وضعها المالك. */
  fixed: FixedPrice[];
  /** آخر تكلفة عرفناها (costPrice). */
  lastCost: number;
  /** التكلفة الآن. */
  cost: number;
  providerCost: number;
  locked: boolean;
  /** متوقف لأن التكلفة بلغت السعر المجمّد (metadata.airtimeStopped). */
  stopped: boolean;
};

export type PriceRuleContext = { rates: ReadonlyMap<string, number>; steps: ReadonlyMap<string, number> };

export type PriceRuleResult = {
  action: 'none' | 'raise' | 'drop' | 'locked_rose' | 'stop' | 'resume';
  sellPrice: number;
  fixed: Array<{ id: string; currencyCode: string; from: number; to: number }>;
  costPrice: number;
  providerCost: number;
  /** يعود المنتج للبيع (كان متوقفًا بالتجميد). */
  reactivate: boolean;
  /** يتوقف المنتج عن البيع (السعر مجمّد والتكلفة بلغته). */
  deactivate: boolean;
};

/** أقل ما يدفعه الزبون بالدولار بعد الخصم في كل عملات البيع. */
export function lowestSellUsd(p: Pick<PriceRuleInput, 'sellPrice' | 'discountPercent' | 'fixed'>, rates: ReadonlyMap<string, number>) {
  const sells = [afterDiscount(p.sellPrice, p.discountPercent)];
  for (const f of p.fixed) {
    const r = rates.get(f.currencyCode);
    if (r && r > 0) sells.push(afterDiscount(f.sellPrice, p.discountPercent) / r);
  }
  return Math.round(Math.min(...sells) * 100) / 100;
}

/**
 * قاعدة المالك لتغيّر تكلفة منتج من منتجات رصيد الدول:
 * - غير مجمّد والتكلفة ارتفعت: كل أسعار البيع (الدولار وكل سعر ثابت) تُضرب في نسبة الغلاء مقرّبةً لأعلى،
 *   فتبقى نسبة الربح كما كانت، وبحدّ أدنى ربح 10%؛ وتُرفع أقصى تكلفة للشراء. لا يُخفى المنتج.
 * - مجمّد: لا يتغيّر سعر البيع؛ إن بلغت التكلفة أقل سعر بيع يتوقف البيع، ويعود حين تنزل تحته.
 * - التكلفة نزلت: تنبيه فقط، لا يُخفَّض أي سعر.
 */
export function airtimePriceRule(p: PriceRuleInput, ctx: PriceRuleContext): PriceRuleResult {
  const base: PriceRuleResult = {
    action: 'none', sellPrice: p.sellPrice, fixed: [], costPrice: p.lastCost, providerCost: p.providerCost, reactivate: false, deactivate: false,
  };
  const rose = p.cost > p.lastCost * (1 + COST_EPS) + 1e-9;
  const dropped = p.cost < p.lastCost * (1 - COST_EPS) - 1e-9;

  if (p.locked) {
    const lowest = lowestSellUsd(p, ctx.rates);
    const ceiling = Math.max(0, Math.round((lowest - 0.01) * 100) / 100);
    const providerCost = Math.max(p.providerCost, Math.min(ceilCents(p.cost * 1.03), ceiling));
    if (p.cost >= lowest) return { ...base, action: p.stopped ? 'none' : 'stop', costPrice: p.cost, deactivate: !p.stopped };
    if (p.stopped) return { ...base, action: 'resume', costPrice: p.cost, providerCost, reactivate: true };
    if (rose) return { ...base, action: 'locked_rose', costPrice: p.cost, providerCost };
    return { ...base, action: dropped ? 'drop' : 'none', costPrice: dropped ? p.cost : p.lastCost };
  }

  // غير مجمّد: إيقاف قديم بالتجميد يُرفع (المالك فكّ التجميد)، والسعر يتبع القاعدة العادية
  const reactivate = p.stopped;
  if (rose) {
    const factor = p.lastCost > 0 ? p.cost / p.lastCost : 1;
    const sellPrice = Math.max(p.sellPrice, ceilCents(p.sellPrice * factor), listPriceFor(p.cost, p.discountPercent));
    const fixed = p.fixed.flatMap((f) => {
      const step = ctx.steps.get(f.currencyCode) ?? 0.01;
      const to = Math.max(f.sellPrice, Number(ceilTo(f.sellPrice * factor, step > 0 ? step : 0.01).toFixed(4)));
      return to > f.sellPrice ? [{ id: f.id, currencyCode: f.currencyCode, from: f.sellPrice, to }] : [];
    });
    const after = afterDiscount(sellPrice, p.discountPercent);
    return {
      action: 'raise', sellPrice, fixed, costPrice: p.cost, providerCost: Math.max(p.providerCost, maxCost(p.cost, after)), reactivate, deactivate: false,
    };
  }
  // سعر مرتفع قليلًا فوق أقصى تكلفة (دون عتبة الغلاء): تُرفع أقصى تكلفة فقط إن بقيت تحت سعر البيع
  if (p.cost > p.providerCost) {
    const after = afterDiscount(p.sellPrice, p.discountPercent);
    const providerCost = Math.max(p.providerCost, maxCost(p.cost, after));
    return { ...base, providerCost, reactivate };
  }
  if (dropped) return { ...base, action: 'drop', costPrice: p.cost, reactivate };
  return { ...base, reactivate };
}

// ─── بوابة الظهور ───

export type GateState = { open: true } | { open: false; reason: 'no_provider' | 'unhealthy' | 'low_balance' } | { open: null };

/**
 * هل يظهر القسم للزبائن؟ فقط إن كان حساب Reloadly مفعّلًا وسليمًا ورصيده بالدولار 10 على الأقل.
 * رصيد لم يُقرأ (خطأ شبكة) لا يغيّر شيئًا: open = null.
 */
export function airtimeGate(
  provider: { isActive: boolean; isHealthy: boolean } | null,
  balance: { balance: number; currency: string } | null,
): GateState {
  if (!provider || !provider.isActive) return { open: false, reason: 'no_provider' };
  if (!provider.isHealthy) return { open: false, reason: 'unhealthy' };
  if (!balance) return { open: null };
  if (balance.currency.toUpperCase() !== 'USD' || !(balance.balance >= MIN_BALANCE_USD)) return { open: false, reason: 'low_balance' };
  return { open: true };
}
