/**
 * أسماء عربية وصور لمنتجات المورّد المضافة (طلب المالك، 17 ديسمبر 2026: «ترجم أسماء المنتجات
 * الجديدة إلى العربية وأضف لها صورًا»). GamesDrop يعطي أسماء إنجليزية طويلة مثل
 * «Steam Wallet AED 100 Gift Card - Steam - Global»؛ هنا تصبح «رصيد ستيم 100 درهم إماراتي»،
 * بنمط المتجر نفسه («بطاقة روبلوكس 50$»، «ببجي موبايل 660 شدة»).
 *
 * `slug` اسم لعبة العلامة في المتجر (sup-<slug>)، وصورتها في المتجر
 * apps/storefront/public/art/sup-<slug>.svg و art/brand/g-sup-<slug>.svg
 * (يولّدها apps/storefront/scripts/generate-supplier-art.mjs من هذه القائمة).
 */

export type SupplierBrand = { match: string; slug: string; ar: string; en: string };

/** `match`: بداية اسم «منتج» المورّد بأحرف صغيرة. الأطول يُجرَّب أولًا. */
export const SUPPLIER_BRANDS: SupplierBrand[] = [
  { match: 'steam wallet', slug: 'steam-wallet', ar: 'رصيد ستيم بعملات دولية', en: 'Steam Wallet (international)' },
  { match: 'roblox', slug: 'roblox', ar: 'بطاقة روبلوكس', en: 'Roblox gift card' },
  { match: 'best buy', slug: 'best-buy', ar: 'بطاقة بست باي', en: 'Best Buy gift card' },
  { match: 'kopazar', slug: 'kopazar', ar: 'رصيد كوبازار', en: 'Kopazar balance' },
  { match: 'itemsatis', slug: 'itemsatis', ar: 'رصيد آيتم ساتيش', en: 'itemsatis balance' },
  { match: 'itempazar', slug: 'itempazar', ar: 'رصيد آيتم بازار', en: 'itempazar balance' },
  { match: 'champboxes', slug: 'champboxes', ar: 'رصيد تشامب بوكسز', en: 'Champboxes balance' },
  { match: 'ggheaven', slug: 'ggheaven', ar: 'رصيد جي جي هيفن', en: 'GGHeaven balance' },
  { match: 'naizop', slug: 'naizop', ar: 'رصيد نايزوب', en: 'Naizop balance' },
  { match: 'moonpanel', slug: 'moonpanel', ar: 'رصيد مون بانل', en: 'MoonPanel balance' },
  { match: 'leyendas urbanas', slug: 'leyendas-urbanas', ar: 'ليينداس أورباناس', en: 'Leyendas Urbanas' },
  { match: 'hipopotamya', slug: 'hipopotamya', ar: 'رصيد هيبوبوتاميا', en: 'HipopoTamya balance' },
  { match: 'mygamex', slug: 'mygamex', ar: 'رصيد ماي جيم إكس', en: 'MyGameX balance' },
  { match: 'kabasakal', slug: 'kabasakal', ar: 'رصيد كاباساكال', en: 'Kabasakal balance' },
  { match: 'itemci', slug: 'itemci', ar: 'رصيد آيتمجي', en: 'Itemci balance' },
  { match: 'graor', slug: 'graor', ar: 'رصيد جراور', en: 'Graor balance' },
  { match: 'imo', slug: 'imo', ar: 'رصيد إيمو', en: 'imo credit' },
  { match: 'wizard time', slug: 'wizard-time', ar: 'لعبة ويزارد تايم (ستيم)', en: 'Wizard time! (Steam key)' },
  { match: 'earnweb', slug: 'earnweb', ar: 'رصيد إيرن ويب', en: 'Earnweb balance' },
  { match: 'own3d', slug: 'own3d', ar: 'رصيد OWN3D', en: 'OWN3D.tv balance' },
  { match: 'eloboss', slug: 'eloboss', ar: 'رصيد إيلوبوس', en: 'Eloboss balance' },
  { match: 'tango', slug: 'tango', ar: 'رصيد تانجو', en: 'Tango credit' },
  { match: 'zephal', slug: 'zephal', ar: 'رصيد زيفال', en: 'Zephal Serverside balance' },
  { match: 'epinko', slug: 'epinko', ar: 'رصيد إي بين كو', en: 'epinKO balance' },
  { match: 'ozchest', slug: 'ozchest', ar: 'رصيد أوزتشيست', en: 'Ozchest balance' },
  { match: 'gamecard', slug: 'gamecard', ar: 'رصيد جيم كارد', en: 'GameCard balance' },
  { match: 'turkepinstore', slug: 'turkepinstore', ar: 'رصيد تورك إي بين', en: 'Turkepinstore balance' },
  { match: 'xkeys', slug: 'xkeys', ar: 'رصيد إكس كيز', en: 'XKeys balance' },
  { match: 'hasty-boost', slug: 'hasty-boost', ar: 'رصيد هاستي بوست', en: 'Hasty-boost balance' },
  { match: 'goskins', slug: 'goskins', ar: 'رصيد جو سكينز', en: 'GoSkins balance' },
  { match: 'esimania', slug: 'esimania', ar: 'رصيد إي سيمانيا', en: 'eSIMania balance' },
  { match: 'oyunsoft', slug: 'oyunsoft', ar: 'رصيد أويون سوفت', en: 'Oyunsoft balance' },
  { match: 'hesap.com.tr', slug: 'hesap', ar: 'رصيد هيساب', en: 'Hesap.com.tr balance' },
  { match: 'deal', slug: 'deal', ar: 'رصيد ديل', en: 'DEAL balance' },
  { match: 'rakuten', slug: 'rakuten-kobo', ar: 'بطاقة راكوتين كوبو', en: 'Rakuten Kobo gift card' },
  { match: 'fifa rivals', slug: 'fifa-rivals', ar: 'فيفا رايفلز', en: 'FIFA Rivals' },
  { match: 'delta force', slug: 'delta-force', ar: 'دلتا فورس', en: 'Delta Force' },
  { match: 'nintendo', slug: 'nintendo-intl', ar: 'بطاقة نينتندو إي شوب بعملات دولية', en: 'Nintendo eShop (international)' },
  { match: 'yalla ludo', slug: 'yalla-ludo-gold', ar: 'بطاقة يلا لودو الذهبية', en: 'Yalla Ludo GOLD card' },
  { match: 'ozon', slug: 'ozon', ar: 'بطاقة أوزون', en: 'Ozon gift card' },
  { match: 'yoho', slug: 'yoho', ar: 'يوهو', en: 'YoHo' },
  { match: 'rixty', slug: 'rixty', ar: 'بطاقة ريكستي', en: 'Rixty card' },
  { match: 'xbox', slug: 'xbox-intl', ar: 'بطاقة إكس بوكس بعملات دولية', en: 'Xbox card (international)' },
  { match: 'likee', slug: 'likee', ar: 'لايكي', en: 'Likee' },
  { match: 'liveme', slug: 'liveme', ar: 'لايف مي', en: 'LiveMe' },
  { match: 'lastminute', slug: 'lastminute', ar: 'بطاقة لاست مينت', en: 'Lastminute.com gift card' },
  { match: 'uber', slug: 'uber', ar: 'بطاقة أوبر', en: 'Uber gift card' },
  { match: 'ludo star', slug: 'ludo-star', ar: 'لودو ستار', en: 'Ludo Star' },
  { match: 'hotels.com', slug: 'hotels-com', ar: 'بطاقة هوتيلز.كوم', en: 'Hotels.com gift card' },
  { match: 'american express', slug: 'amex', ar: 'بطاقة أمريكان إكسبريس', en: 'American Express gift card' },
  { match: 'xsolla', slug: 'xsolla', ar: 'إكسولا جولد', en: 'Xsolla Gold' },
  { match: 'pubg mobile', slug: 'pubg-mobile', ar: 'ببجي موبايل', en: 'PUBG Mobile' },
];

const BY_LENGTH = [...SUPPLIER_BRANDS].sort((a, b) => b.match.length - a.match.length);

/** علامة اسم المورّد («Steam Wallet - PHP GLB» ← رصيد ستيم)، أو null إن لم تكن في القائمة. */
export function supplierBrand(name: string): SupplierBrand | null {
  const n = name.normalize('NFKC').trim().toLowerCase();
  return BY_LENGTH.find((b) => n === b.match || n.startsWith(b.match + ' ') || n.startsWith(b.match + '.') ||
    n.startsWith(b.match + '-') || n.startsWith(b.match + '!') || (b.match.length > 4 && n.startsWith(b.match))) ?? null;
}

/** رمز العملة → اسمها بالعربية. الدولار يُكتب «$» بعد الرقم كما في المتجر. */
const CURRENCY_AR: Record<string, string> = {
  EUR: 'يورو', GBP: 'جنيه إسترليني', AED: 'درهم إماراتي', SAR: 'ريال سعودي', TRY: 'ليرة تركية', CHF: 'فرنك سويسري',
  HKD: 'دولار هونغ كونغ', CAD: 'دولار كندي', AUD: 'دولار أسترالي', NZD: 'دولار نيوزيلندي', SEK: 'كرونة سويدية',
  NOK: 'كرونة نرويجية', DKK: 'كرونة دنماركية', PLN: 'زلوتي بولندي', PHP: 'بيزو فلبيني', TWD: 'دولار تايواني',
  CNY: 'يوان صيني', CRC: 'كولون كوستاريكي', RUB: 'روبل روسي', MXN: 'بيزو مكسيكي', BRL: 'ريال برازيلي', INR: 'روبية هندية',
  JPY: 'ين ياباني', KRW: 'وون كوري', IDR: 'روبية إندونيسية', MYR: 'رينغيت ماليزي', THB: 'بات تايلاندي', ZAR: 'راند جنوب أفريقي',
  KWD: 'دينار كويتي', QAR: 'ريال قطري', BHD: 'دينار بحريني', OMR: 'ريال عماني', EGP: 'جنيه مصري', UAH: 'هريفنيا', KZT: 'تينغي كازاخستاني',
  CLP: 'بيزو تشيلي', COP: 'بيزو كولومبي', PEN: 'سول بيروفي', ARS: 'بيزو أرجنتيني', SGD: 'دولار سنغافوري', VND: 'دونغ فيتنامي', UYU: 'بيزو أوروغواي',
};
/** رموز تُكتب قبل الرقم. الأطول أولًا (HK$ قبل $). */
const SYMBOLS: Array<[string, string]> = [['MEX$', 'MXN'], ['HK$', 'HKD'], ['C$', 'CAD'], ['A$', 'AUD'], ['NZ$', 'NZD'], ['R$', 'BRL'], ['$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['₺', 'TRY'], ['¥', 'CNY'], ['₽', 'RUB']];

const UNITS_AR: Record<string, string> = {
  uc: 'شدة', coins: 'عملة', coin: 'عملة', gems: 'جوهرة', gem: 'جوهرة', diamonds: 'ماسة', diamond: 'ماسة',
  hearts: 'قلب', vikens: 'فيكنز', gold: 'ذهب', points: 'نقطة', credits: 'رصيد',
};

/** عبارات محددة في أسماء الشحن المباشر. */
const PHRASES_AR: Array<[RegExp, string]> = [
  [/^monthly( card)?$/i, 'البطاقة الشهرية'],
  [/^weekly( card)?$/i, 'البطاقة الأسبوعية'],
  [/^season pass upgrade$/i, 'ترقية تذكرة الموسم'],
  [/^aurora supplies\s*-\s*advanced$/i, 'إمدادات أورورا المتقدمة'],
  [/^aurora supplies$/i, 'إمدادات أورورا'],
  [/^ahsarah bazaar$/i, 'سوق أهسارة'],
];

const fmt = (raw: string) => {
  // «11 000» و«1,000» ← 11000 و1000؛ «3.7K» ← 3,700
  const s = raw.replace(/[\s,]/g, '');
  const k = /^(\d+(?:\.\d+)?)k$/i.exec(s);
  if (k) return String(Math.round(Number(k[1]) * 1000));
  return s;
};

/** يهرّب كل محارف التعبير النمطي الخاصة (والشرطة المائلة العكسية) في نص ثابت. */
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** ما يبقى من اسم العرض بعد حذف العلامة والزوائد («Gift Card - Other - Global»…). */
export function offerCore(offerName: string, brandMatch: string | null): string {
  let s = offerName.normalize('NFKC').replace(/\s+/g, ' ').trim();
  // «PUBG Mobile / 660 + 325 UC (PUBG Mobile (Global))» و«— 720 UC (GLOBAL)»
  s = s.replace(/\s*\((?:[^()]*\([^()]*\))*[^()]*\)\s*$/g, (m) => (/global|glb|row|activation/i.test(m) ? '' : m));
  s = s.replace(/\s+-\s+[^-]+\s+-\s+(global|row|glb)\s*$/i, '');
  s = s.replace(/\bsteam cd\b/gi, ' ');
  s = s.replace(/\b(gift card|prepaid card|prepaid|activation code|game ecard|ecard|balance|key|card|global|glb|row|prepaids|live)\b/gi, ' ');
  if (brandMatch) {
    const re = new RegExp('^' + escapeRe(brandMatch) + '\\S*', 'i');
    s = s.replace(re, '');
  }
  s = s.replace(/^[\s/—–-]+|[\s/—–-]+$/g, '').replace(/\s+/g, ' ').trim();
  return s;
}

/** «AED 100» / «100 TRY» / «$12.5» / «HK$100» / «₺1,000» → [المبلغ، رمز العملة]. */
export function moneyOf(core: string): [string, string] | null {
  for (const [sym, code] of SYMBOLS) {
    const esc = escapeRe(sym);
    const before = new RegExp(`(?:^|\\s)${esc}\\s?(\\d[\\d,]*(?:\\.\\d+)?)`).exec(core);
    if (before) return [fmt(before[1]), code];
    const after = new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s?${esc}(?:\\s|$)`).exec(core);
    if (after && sym.length === 1) return [fmt(after[1]), code];
  }
  const codeFirst = /\b([A-Z]{3})\s?(\d[\d\s,]*(?:\.\d+)?)\b/.exec(core);
  if (codeFirst && (CURRENCY_AR[codeFirst[1]] || codeFirst[1] === 'USD')) return [fmt(codeFirst[2]), codeFirst[1]];
  const codeAfter = /(\d[\d\s,]*(?:\.\d+)?)\s?([A-Z]{3})\b/.exec(core);
  if (codeAfter && (CURRENCY_AR[codeAfter[2]] || codeAfter[2] === 'USD')) return [fmt(codeAfter[1]), codeAfter[2]];
  return null;
}

const moneyAr = ([amount, code]: [string, string]) => (code === 'USD' ? `${amount}$` : `${amount} ${CURRENCY_AR[code]}`);
const moneyEn = ([amount, code]: [string, string]) => (code === 'USD' ? `$${amount}` : `${amount} ${code}`);

/** الاسمان الجديدان لعرض واحد: «<العلامة> <الفئة>». */
export function supplierNames(brand: SupplierBrand | null, brandFallback: string, offerName: string) {
  const core = offerCore(offerName, brand?.match ?? null);
  const ar = brand?.ar ?? brandFallback;
  const en = brand?.en ?? brandFallback;
  // «120 Coins ($1)»: الوحدة أولى من المبلغ، فلا يتشابه اسمان
  const unit = /^(\d[\d.,]*k?)(?:\s*\+\s*(\d[\d.,]*k?))?\s+([a-z]+)\b/i.exec(core);
  const money = moneyOf(core);
  let partAr: string;
  let partEn: string;
  if (unit && UNITS_AR[unit[3].toLowerCase()]) {
    const amount = unit[2] ? `${fmt(unit[1])} + ${fmt(unit[2])}` : fmt(unit[1]);
    partAr = `${amount} ${UNITS_AR[unit[3].toLowerCase()]}`;
    partEn = `${amount} ${unit[3]}`;
  } else if (money) {
    partAr = moneyAr(money);
    partEn = moneyEn(money);
  } else {
    const phrase = PHRASES_AR.find(([re]) => re.test(core));
    if (phrase) {
      partAr = phrase[1];
      partEn = core;
    } else {
      partAr = core;
      partEn = core;
    }
  }
  return {
    nameAr: `${ar} ${partAr}`.replace(/\s+/g, ' ').trim().slice(0, 200),
    nameEn: `${en} ${partEn}`.replace(/\s+/g, ' ').trim().slice(0, 200),
  };
}
