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
  // علامات عالمية لبطاقات الدول الأخرى (طلب المالك: «أضف كل البطاقات عند الدول الأخرى والاشتراكات»)
  { match: 'google play', slug: 'google-play', ar: 'بطاقة جوجل بلاي', en: 'Google Play gift card' },
  { match: 'netflix', slug: 'netflix', ar: 'بطاقة نتفليكس', en: 'Netflix gift card' },
  { match: 'amazon', slug: 'amazon', ar: 'بطاقة أمازون', en: 'Amazon gift card' },
  { match: 'playstation', slug: 'playstation', ar: 'بطاقة بلايستيشن', en: 'PlayStation gift card' },
  { match: 'psn', slug: 'playstation', ar: 'بطاقة بلايستيشن', en: 'PlayStation gift card' },
  { match: 'apple', slug: 'apple', ar: 'بطاقة آبل', en: 'Apple gift card' },
  { match: 'itunes', slug: 'apple', ar: 'بطاقة آبل', en: 'Apple gift card' },
  { match: 'app store', slug: 'apple', ar: 'بطاقة آبل', en: 'Apple gift card' },
  { match: 'spotify', slug: 'spotify', ar: 'بطاقة سبوتيفاي', en: 'Spotify gift card' },
  { match: 'razer gold', slug: 'razer-gold', ar: 'رصيد ريزر جولد', en: 'Razer Gold' },
  { match: 'twitch', slug: 'twitch', ar: 'بطاقة تويتش', en: 'Twitch gift card' },
  { match: 'shahid', slug: 'shahid', ar: 'اشتراك شاهد', en: 'Shahid' },
  { match: 'call of duty', slug: 'call-of-duty', ar: 'كول أوف ديوتي', en: 'Call of Duty' },
  { match: 'snapchat', slug: 'snapchat', ar: 'سناب شات بلس', en: 'Snapchat+' },
  { match: 'discord', slug: 'discord', ar: 'ديسكورد نيترو', en: 'Discord Nitro' },
  { match: 'chatgpt', slug: 'chatgpt', ar: 'اشتراك شات جي بي تي', en: 'ChatGPT' },
  { match: 'claude', slug: 'claude', ar: 'اشتراك Claude', en: 'Claude' },
  { match: 'airbnb', slug: 'airbnb', ar: 'بطاقة إير بي إن بي', en: 'Airbnb gift card' },
  { match: 'ikea', slug: 'ikea', ar: 'بطاقة إيكيا', en: 'IKEA gift card' },
  { match: 'starbucks', slug: 'starbucks', ar: 'بطاقة ستاربكس', en: 'Starbucks gift card' },
  { match: 'ebay', slug: 'ebay', ar: 'بطاقة إي باي', en: 'eBay gift card' },
  { match: 'walmart', slug: 'walmart', ar: 'بطاقة وول مارت', en: 'Walmart gift card' },
  { match: 'target', slug: 'target', ar: 'بطاقة تارجت', en: 'Target gift card' },
  { match: 'sephora', slug: 'sephora', ar: 'بطاقة سيفورا', en: 'Sephora gift card' },
  { match: 'nike', slug: 'nike', ar: 'بطاقة نايكي', en: 'Nike gift card' },
  { match: 'adidas', slug: 'adidas', ar: 'بطاقة أديداس', en: 'adidas gift card' },
  { match: 'h&m', slug: 'hm', ar: 'بطاقة إتش آند إم', en: 'H&M gift card' },
  { match: 'zalando', slug: 'zalando', ar: 'بطاقة زالاندو', en: 'Zalando gift card' },
  { match: 'zara', slug: 'zara', ar: 'بطاقة زارا', en: 'Zara gift card' },
  { match: 'deliveroo', slug: 'deliveroo', ar: 'بطاقة ديليفرو', en: 'Deliveroo gift card' },
  { match: 'careem', slug: 'careem', ar: 'بطاقة كريم', en: 'Careem' },
  { match: 'noon', slug: 'noon', ar: 'بطاقة نون', en: 'noon gift card' },
  { match: 'talabat', slug: 'talabat', ar: 'بطاقة طلبات', en: 'talabat' },
  { match: 'free fire', slug: 'free-fire', ar: 'فري فاير', en: 'Free Fire' },
  { match: 'garena', slug: 'garena', ar: 'رصيد جارينا', en: 'Garena Shells' },
  { match: 'mobile legends', slug: 'mobile-legends', ar: 'موبايل ليجندز', en: 'Mobile Legends' },
  { match: 'valorant', slug: 'valorant', ar: 'فالورانت', en: 'Valorant' },
  { match: 'league of legends', slug: 'league-of-legends', ar: 'ليج أوف ليجندز', en: 'League of Legends' },
  { match: 'riot', slug: 'riot', ar: 'بطاقة رايوت جيمز', en: 'Riot Games' },
  { match: 'fortnite', slug: 'fortnite', ar: 'فورتنايت (في-باكس)', en: 'Fortnite V-Bucks' },
  { match: 'epic games', slug: 'epic-games', ar: 'بطاقة إيبك جيمز', en: 'Epic Games' },
  { match: 'minecraft', slug: 'minecraft', ar: 'ماينكرافت', en: 'Minecraft' },
  { match: 'ea', slug: 'ea', ar: 'بطاقة EA', en: 'EA' },
  { match: 'ea sports fc', slug: 'ea-fc', ar: 'نقاط EA FC', en: 'EA SPORTS FC Points' },
  { match: 'ubisoft', slug: 'ubisoft', ar: 'بطاقة يوبيسوفت', en: 'Ubisoft' },
  { match: 'battle.net', slug: 'battle-net', ar: 'بطاقة باتل.نت', en: 'Battle.net' },
  { match: 'blizzard', slug: 'battle-net', ar: 'بطاقة باتل.نت', en: 'Battle.net' },
  { match: 'tinder', slug: 'tinder', ar: 'اشتراك تيندر', en: 'Tinder' },
  { match: 'youtube', slug: 'youtube', ar: 'يوتيوب بريميوم', en: 'YouTube Premium' },
  { match: 'hulu', slug: 'hulu', ar: 'بطاقة هولو', en: 'Hulu' },
  { match: 'hbo', slug: 'hbo', ar: 'اشتراك HBO', en: 'HBO' },
  { match: 'paramount', slug: 'paramount', ar: 'اشتراك باراماونت+', en: 'Paramount+' },
  { match: 'crunchyroll', slug: 'crunchyroll', ar: 'اشتراك كرانشي رول', en: 'Crunchyroll' },
  { match: 'deezer', slug: 'deezer', ar: 'اشتراك ديزر', en: 'Deezer' },
  { match: 'anghami', slug: 'anghami', ar: 'اشتراك أنغامي', en: 'Anghami' },
  { match: 'disney', slug: 'disney', ar: 'بطاقة ديزني', en: 'Disney' },
  { match: 'starzplay', slug: 'starzplay', ar: 'اشتراك ستارز بلاي', en: 'STARZPLAY' },
  { match: 'genshin impact', slug: 'genshin', ar: 'جينشين إمباكت', en: 'Genshin Impact' },
  { match: 'fiverr', slug: 'fiverr', ar: 'رصيد فايفر', en: 'Fiverr' },
  { match: 'booking.com', slug: 'booking', ar: 'بطاقة بوكينج', en: 'Booking.com' },
  { match: 'aliexpress', slug: 'aliexpress', ar: 'بطاقة علي إكسبرس', en: 'AliExpress' },
  { match: 'temu', slug: 'temu', ar: 'بطاقة تيمو', en: 'Temu' },
  { match: 'patreon', slug: 'patreon', ar: 'رصيد باتريون', en: 'Patreon' },
  { match: 'midjourney', slug: 'midjourney', ar: 'اشتراك ميدجورني', en: 'Midjourney' },
  { match: 'facebook', slug: 'facebook', ar: 'رصيد إعلانات فيسبوك', en: 'Facebook Ads' },
  { match: 'tiktok', slug: 'tiktok', ar: 'رصيد تيك توك', en: 'TikTok' },
  { match: 'google', slug: 'google-play', ar: 'بطاقة جوجل بلاي', en: 'Google Play gift card' },
  { match: 'uber eats', slug: 'uber', ar: 'بطاقة أوبر', en: 'Uber gift card' },
  { match: 'candy crush', slug: 'candy-crush', ar: 'كاندي كراش', en: 'Candy Crush' },
  { match: 'apex legends', slug: 'apex', ar: 'أبيكس ليجندز', en: 'Apex Legends' },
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

/**
 * علامة اسم «منتج» المورّد مع ملاحظة الاسم: قسائم Rewarble («Rewarble Spotify») تُستبدل على
 * موقع Rewarble برصيد الخدمة، فتُسمّى باسم الخدمة مع «(قسيمة Rewarble)».
 */
export function brandOf(productName: string): { brand: SupplierBrand | null; note: string } {
  const rewarble = /^rewarble\s+/i.test(productName.trim());
  const rest = productName.trim().replace(/^rewarble\s+/i, '');
  return { brand: supplierBrand(rest), note: rewarble ? ' (قسيمة Rewarble)' : '' };
}

const REGIONS_AR: Record<string, string> = {
  europe: 'أوروبا', eu: 'أوروبا', emea: 'أوروبا والشرق الأوسط وأفريقيا', 'north america': 'أمريكا الشمالية', na: 'أمريكا الشمالية',
  'latin america': 'أمريكا اللاتينية', latam: 'أمريكا اللاتينية', 'south america': 'أمريكا الجنوبية', asia: 'آسيا', 'south east asia': 'جنوب شرق آسيا',
  sea: 'جنوب شرق آسيا', mena: 'الشرق الأوسط وشمال أفريقيا', 'middle east': 'الشرق الأوسط', gcc: 'دول الخليج', africa: 'أفريقيا', oceania: 'أوقيانوسيا',
  row: 'باقي العالم (عدا بعض الدول)', 'rest of world': 'باقي العالم (عدا بعض الدول)', 'other / custom restrictions': 'دول محددة',
  af: 'أفريقيا', turkey: 'تركيا', 'czech republic': 'التشيك', usa: 'الولايات المتحدة', us: 'الولايات المتحدة', uk: 'المملكة المتحدة', uae: 'الإمارات', ksa: 'السعودية',
};
let countriesAr: Map<string, string> | null = null;

/** «United States» ← «الولايات المتحدة»؛ ما لا يُعرف يبقى كما كتبه المورّد. null لـ «Global». */
export function regionAr(region: string | null | undefined): string | null {
  const r = (region ?? '').trim();
  if (!r || /^(global|glb|worldwide|ww)$/i.test(r)) return null;
  const key = r.toLowerCase();
  if (REGIONS_AR[key]) return REGIONS_AR[key];
  if (!countriesAr) {
    countriesAr = new Map();
    const en = new Intl.DisplayNames('en', { type: 'region' });
    const ar = new Intl.DisplayNames('ar', { type: 'region' });
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (const a of A) for (const b of A) {
      const code = a + b;
      try {
        const name = en.of(code);
        if (name && name !== code) {
          countriesAr.set(name.toLowerCase(), ar.of(code) ?? name);
          countriesAr.set(code.toLowerCase(), ar.of(code) ?? name);
        }
      } catch {
        // رمز غير صالح
      }
    }
  }
  return countriesAr.get(key) ?? r.slice(0, 40);
}

/** منطقة تفعيل المفتاح أو البطاقة كما تُعرض للزبون: رمز ثابت، واسم عربي وإنجليزي، وترتيب. */
export type Area = { code: string; ar: string; en: string; rank: number };

/** المناطق الواسعة: العالمي وأوروبا وباقي العالم أولًا (طلب المالك)، ثم المناطق الأخرى، ثم الدول. */
// رموز المناطق الواسعة ليست من حرفين أبدًا: الحرفان رمز دولة (NA ناميبيا، ME الجبل الأسود)
const WIDE_AREAS: Array<[RegExp, Omit<Area, 'rank'>, number]> = [
  [/^(global|glb|worldwide|ww)$/, { code: 'GLOBAL', ar: 'عالمي', en: 'Global' }, 0],
  [/^(europe|eu)$/, { code: 'EU', ar: 'أوروبا', en: 'Europe' }, 1],
  [/^(row|rest of world)$/, { code: 'ROW', ar: 'باقي العالم', en: 'Rest of the world' }, 2],
  [/^(emea)$/, { code: 'EMEA', ar: 'أوروبا والشرق الأوسط وأفريقيا', en: 'EMEA' }, 3],
  [/^(mena)$/, { code: 'MENA', ar: 'الشرق الأوسط وشمال أفريقيا', en: 'MENA' }, 3],
  [/^(middle east)$/, { code: 'MIDEAST', ar: 'الشرق الأوسط', en: 'Middle East' }, 3],
  [/^(gcc)$/, { code: 'GCC', ar: 'دول الخليج', en: 'GCC' }, 3],
  [/^(north america|na)$/, { code: 'NAMERICA', ar: 'أمريكا الشمالية', en: 'North America' }, 3],
  [/^(latin america|latam)$/, { code: 'LATAM', ar: 'أمريكا اللاتينية', en: 'Latin America' }, 3],
  [/^(south america)$/, { code: 'SAM', ar: 'أمريكا الجنوبية', en: 'South America' }, 3],
  [/^(asia)$/, { code: 'ASIA', ar: 'آسيا', en: 'Asia' }, 3],
  [/^(south east asia|sea)$/, { code: 'SEA', ar: 'جنوب شرق آسيا', en: 'South East Asia' }, 3],
  [/^(africa|af)$/, { code: 'AFRICA', ar: 'أفريقيا', en: 'Africa' }, 3],
  [/^(oceania)$/, { code: 'OCEANIA', ar: 'أوقيانوسيا', en: 'Oceania' }, 3],
  [/^(ru\/cis|cis|ru ?& ?cis)$/, { code: 'CIS', ar: 'روسيا ورابطة الدول المستقلة', en: 'Russia & CIS' }, 3],
];
/** أسماء يكتبها المورّد لدول لا يعرفها Intl بالإنجليزية كما هي. */
const COUNTRY_ALIASES: Record<string, string> = {
  usa: 'US', 'united states of america': 'US', uk: 'GB', 'great britain': 'GB', england: 'GB', uae: 'AE', ksa: 'SA',
  turkey: 'TR', 'czech republic': 'CZ', russia: 'RU', 'south korea': 'KR', korea: 'KR', vietnam: 'VN',
  // اختصارات ثلاثية يكتبها المورّد في أسماء العروض («PlayStation Network Card $10 QAT»)
  qat: 'QA', kuw: 'KW',
};
let isoByName: Map<string, string> | null = null;
let isoCodes: Set<string> | null = null;
let namesAr: Intl.DisplayNames | null = null;
let namesEn: Intl.DisplayNames | null = null;

/**
 * «Europe» ← أوروبا (EU)، «Australia» أو «AU» ← أستراليا (AU، يُعرض بعلمها)، فارغ أو «Global» ← عالمي.
 * ما لا يُعرف يبقى باسمه مع رمز من حروفه، في آخر القائمة.
 */
export function areaOf(region: string | null | undefined): Area {
  const raw = (region ?? '').trim();
  const key = raw.toLowerCase();
  if (!raw) return { ...WIDE_AREAS[0][1], rank: 0 };
  for (const [re, area, rank] of WIDE_AREAS) if (re.test(key)) return { ...area, rank };
  if (key === 'other / custom restrictions') return { code: 'OTHER', ar: 'دول محددة', en: 'Specific countries', rank: 9 };
  if (!isoByName || !isoCodes || !namesAr || !namesEn) {
    isoByName = new Map();
    isoCodes = new Set();
    // الاسم العربي المختصر: «هونغ كونغ» لا «هونغ كونغ الصينية (منطقة إدارية خاصة)» داخل قوسي اسم المنتج
    namesAr = new Intl.DisplayNames('ar', { type: 'region', style: 'short' });
    namesEn = new Intl.DisplayNames('en', { type: 'region' });
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (const a of A) for (const b of A) {
      const code = a + b;
      try {
        const name = namesEn.of(code);
        if (name && name !== code) {
          isoByName.set(name.toLowerCase(), code);
          isoCodes.add(code);
        }
      } catch {
        // رمز غير صالح
      }
    }
  }
  const upper = key.toUpperCase();
  const iso = COUNTRY_ALIASES[key] ?? isoByName.get(key) ?? (/^[a-z]{2}$/.test(key) && isoCodes.has(upper) ? upper : null);
  if (iso) return { code: iso, ar: namesAr.of(iso) ?? raw, en: namesEn.of(iso) ?? raw, rank: 5 };
  const code = raw.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toUpperCase().slice(0, 30) || 'OTHER';
  return { code, ar: regionAr(raw) ?? raw, en: raw.slice(0, 40), rank: 8 };
}

/**
 * رموز من حرفين يعرفها Intl لكنها ليست دولًا تُباع لها البطاقات، أو تصادف كلمات في أسماء العروض:
 * «EA Play» ليست سبتة ومليلية، و«Rakuten TV» ليست توفالو، و«VC Pack» ليست سانت فنسنت، و«Grand Theft Auto VI» ليست جزر فيرجن.
 */
const NOT_COUNTRY = new Set(['AC', 'AI', 'CP', 'DG', 'EA', 'EZ', 'IC', 'QO', 'TA', 'TV', 'UN', 'VC', 'VI', 'XA', 'XB', 'ZZ']);

/**
 * كلمة من اسم العرض كرمز دولة: «HN» ← هندوراس، «UK» أو «UAE» ← رمزها المعياري. null لما ليس دولة
 * (USD، PC…)، و«wide» لمنطقة واسعة صريحة (EU، NA، ROW…).
 */
export function countryWord(word: string): Area | 'wide' | null {
  if (!/^[A-Z]{2,3}$/.test(word)) return null;
  const a = areaOf(word);
  if (a.rank < 5) return 'wide';
  return a.rank === 5 && !NOT_COUNTRY.has(a.code) ? a : null;
}

/**
 * الدولة التي يكتبها المورّد في اسم البطاقة بينما حقل المنطقة واسع («Other» أو «Europe» أو «Africa»):
 * «Steam Wallet USD 2 Gift Card HN - Steam - Other» ← هندوراس. يُفحص العنوان (قبل « - العلامة - المنطقة»)
 * من آخره: أول رمز دولة يُعتمد، ومنطقة واسعة صريحة («Gift Card EU») توقف البحث.
 */
export function countryInName(offerName: string): Area | null {
  const words = offerName.split(' - ')[0].trim().split(/\s+/);
  for (let i = words.length - 1; i >= 0; i--) {
    // «10 GB» سعة بيانات لا المملكة المتحدة
    if (words[i] === 'GB' && /^\d+([.,]\d+)?$/.test(words[i - 1] ?? '')) continue;
    const c = countryWord(words[i]);
    if (c === 'wide') return null;
    if (c) return c;
  }
  return null;
}
