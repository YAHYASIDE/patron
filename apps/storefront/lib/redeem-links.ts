/**
 * «فعّل بلمسة» (طلب المالك، 18 ديسمبر 2026): بعد إظهار كود البطاقة يُنسخ الكود ويُفتح
 * صفحة التفعيل الرسمية للعلامة (أو تطبيقها على الهاتف)، والكود مكتوب فيها حيث تدعم العلامة ذلك.
 *
 * قواعد ثابتة:
 * - روابط https فقط، ونطاقاتها من قائمة سماح مغلقة (ALLOWED_HOSTS). أي رابط خارجها لا يُعرض.
 * - الكود يوضع في الرابط فقط حيث صيغته معروفة (Apple، Google Play، Netflix، مفاتيح Steam)،
 *   ودائمًا عبر encodeURIComponent. غيرها يفتح صفحة التفعيل وحدها ويلصق الزبون الكود.
 * - نص فيه مسافات أو أسطر (رسالة تسليم، لا كود واحد) لا يُعطى زرًّا.
 * - الكود لا يُرسل إلى أي مكان آخر: لا تحليلات ولا سجلات ولا تخزين محلي.
 *
 * الملف نقي (بلا React ولا طلبات) ليُختبر وحده.
 */

/** العلامات التي نعرف صفحة تفعيلها الرسمية. */
export type RedeemBrand =
  | 'apple'
  | 'google-play'
  | 'steam-wallet'
  | 'steam-key'
  | 'playstation'
  | 'xbox'
  | 'nintendo'
  | 'netflix'
  | 'spotify'
  | 'razer-gold'
  | 'roblox'
  | 'amazon';

/** ما نعرفه عن المنتج من الكتالوج العام (لا شيء من الكود). */
export type RedeemSource = {
  sku?: string | null;
  /** رابط لعبة المنتج (game.slug)، مثل `sup-apple`. */
  gameSlug?: string | null;
  /** metadata.cardBrand.key في بطاقات الدول الأخرى، مثل `google-play`. */
  cardBrand?: string | null;
  /** metadata.area.code: رمز دولة (US، AE…) أو منطقة واسعة (GLOBAL، EU…). */
  area?: string | null;
};

export type RedeemLink = {
  brand: RedeemBrand;
  /** اسم المتجر أو التطبيق كما يظهر في الزر (اسم علم لا يُترجم). */
  app: string;
  url: string;
  /** هل الكود مكتوب في الرابط نفسه. */
  prefilled: boolean;
};

/** قائمة السماح المغلقة: لا يُفتح غيرها مهما جاء من الكتالوج. */
export const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'apps.apple.com',
  'play.google.com',
  'store.steampowered.com',
  'store.playstation.com',
  'redeem.microsoft.com',
  'ec.nintendo.com',
  'accounts.nintendo.com',
  'www.netflix.com',
  'www.spotify.com',
  'gold.razer.com',
  'www.roblox.com',
]);

/** متجر أمازون الذي تعمل فيه البطاقة، بدولتها (بطاقة أمازون لا تعمل إلا في متجر بلدها). */
export const AMAZON_TLD: Readonly<Record<string, string>> = {
  US: 'com',
  GB: 'co.uk',
  UK: 'co.uk',
  DE: 'de',
  FR: 'fr',
  IT: 'it',
  ES: 'es',
  NL: 'nl',
  SE: 'se',
  PL: 'pl',
  BE: 'com.be',
  CA: 'ca',
  MX: 'com.mx',
  BR: 'com.br',
  AU: 'com.au',
  JP: 'co.jp',
  IN: 'in',
  SG: 'sg',
  AE: 'ae',
  SA: 'sa',
  EG: 'eg',
  TR: 'com.tr',
};
const AMAZON_HOSTS = new Set(Object.values(AMAZON_TLD).map((tld) => `www.amazon.${tld}`));

const APP_NAME: Record<RedeemBrand, string> = {
  apple: 'App Store',
  'google-play': 'Google Play',
  'steam-wallet': 'Steam',
  'steam-key': 'Steam',
  playstation: 'PlayStation Store',
  xbox: 'Xbox',
  nintendo: 'Nintendo eShop',
  netflix: 'Netflix',
  spotify: 'Spotify',
  'razer-gold': 'Razer Gold',
  roblox: 'Roblox',
  amazon: 'Amazon',
};

/** أول مقاطع رمز المنتج (SKU) لكل علامة، من حزم الكتالوج والاستيراد. */
const SKU_PREFIXES: [string, RedeemBrand][] = [
  ['KEY-STEAM-', 'steam-key'],
  ['KEY-XBOX-', 'xbox'],
  ['GC-APPLE-', 'apple'],
  ['GC-GPLAY-', 'google-play'],
  ['GC-STEAM-', 'steam-wallet'],
  ['GC-PSN-', 'playstation'],
  ['SUB-PSPLUS-', 'playstation'],
  ['GC-XBOX-', 'xbox'],
  ['SUB-GAMEPASS-', 'xbox'],
  ['GC-NINTENDO-', 'nintendo'],
  ['GC-NETFLIX-', 'netflix'],
  ['GC-SPOTIFY-', 'spotify'],
  ['GC-RAZER-', 'razer-gold'],
  ['GC-ROBLOX-', 'roblox'],
  ['GC-AMAZON-', 'amazon'],
];

/** مفاتيح العلامات في الكتالوج (cardBrand.key، أو لعبة `sup-<key>`). قسائم Rewarble لا تُفعَّل عند العلامة فلا تُذكر. */
const BRAND_KEYS: Record<string, RedeemBrand> = {
  apple: 'apple',
  'google-play': 'google-play',
  'steam-wallet': 'steam-wallet',
  playstation: 'playstation',
  'xbox-intl': 'xbox',
  'nintendo-intl': 'nintendo',
  netflix: 'netflix',
  spotify: 'spotify',
  'razer-gold': 'razer-gold',
  roblox: 'roblox',
  amazon: 'amazon',
};

/** مناطق واسعة ليست دولة واحدة. */
const WIDE_AREAS = new Set(['EU', 'GLOBAL', 'WW', 'ROW', 'OTHER']);

/** علامة المنتج إن كانت لها صفحة تفعيل معروفة، وإلا null. */
export function redeemBrandOf(src: RedeemSource): RedeemBrand | null {
  const sku = (src.sku ?? '').toUpperCase();
  for (const [prefix, brand] of SKU_PREFIXES) if (sku.startsWith(prefix)) return brand;
  // مفاتيح الألعاب الأخرى (EA، Ubisoft…) تُفعَّل في منصّات ليست في القائمة
  if (sku.startsWith('KEY-')) return null;
  const card = (src.cardBrand ?? '').toLowerCase();
  if (card && BRAND_KEYS[card]) return BRAND_KEYS[card];
  const game = (src.gameSlug ?? '').toLowerCase();
  if (game.startsWith('sup-') && BRAND_KEYS[game.slice(4)]) return BRAND_KEYS[game.slice(4)];
  return null;
}

/** دولة البطاقة (رمز من حرفين) إن كانت مقيّدة بدولة واحدة، وإلا null. */
export function regionOf(src: RedeemSource): string | null {
  const area = (src.area ?? '').trim().toUpperCase();
  if (area) return /^[A-Z]{2}$/.test(area) && !WIDE_AREAS.has(area) ? area : null;
  // GC-APPLE-US-25: المقطع الثالث دولة البطاقة
  const parts = (src.sku ?? '').toUpperCase().split('-');
  if (parts[0] === 'GC' && parts.length > 3 && /^[A-Z]{2}$/.test(parts[2]) && !WIDE_AREAS.has(parts[2])) return parts[2];
  return null;
}

/**
 * كود واحد يصلح لوضعه في رابط: حروف وأرقام وشرطات فقط، بلا مسافات ولا أسطر.
 * رسالة تسليم من عدة أسطر أو «Serial: … PIN: …» ليست كودًا واحدًا.
 */
export function isSingleCode(value: string): boolean {
  const v = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9-]{3,79}$/.test(v);
}

/** الرابط https ونطاقه في قائمة السماح (أو متجر أمازون معروف)، بلا اسم مستخدم ولا منفذ. */
export function isAllowedRedeemUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  return ALLOWED_HOSTS.has(u.hostname) || AMAZON_HOSTS.has(u.hostname);
}

function build(brand: RedeemBrand, code: string, region: string | null): { url: string; prefilled: boolean } | null {
  const c = encodeURIComponent(code);
  switch (brand) {
    case 'apple':
      return { url: `https://apps.apple.com/redeem?code=${c}`, prefilled: true };
    case 'google-play':
      return { url: `https://play.google.com/redeem?code=${c}`, prefilled: true };
    case 'netflix':
      return { url: `https://www.netflix.com/redeem?code=${c}`, prefilled: true };
    case 'steam-key':
      return { url: `https://store.steampowered.com/account/registerkey?key=${c}`, prefilled: true };
    case 'steam-wallet':
      return { url: 'https://store.steampowered.com/account/redeemwalletcode', prefilled: false };
    // صفحة المتجر الرسمية؛ التفعيل من «الصورة الرمزية ← استرداد الرموز»
    case 'playstation':
      return { url: 'https://store.playstation.com/', prefilled: false };
    case 'xbox':
      return { url: 'https://redeem.microsoft.com/', prefilled: false };
    case 'nintendo':
      return { url: 'https://ec.nintendo.com/redeem', prefilled: false };
    case 'spotify':
      return { url: 'https://www.spotify.com/redeem/', prefilled: false };
    case 'razer-gold':
      return { url: 'https://gold.razer.com/', prefilled: false };
    case 'roblox':
      return { url: 'https://www.roblox.com/redeem', prefilled: false };
    case 'amazon': {
      // بلا دولة معروفة لا نعرف أي متجر أمازون يقبلها
      const tld = region ? AMAZON_TLD[region] : undefined;
      return tld ? { url: `https://www.amazon.${tld}/gc/redeem`, prefilled: false } : null;
    }
  }
}

/** رابط التفعيل الرسمي لهذا الكود، أو null (علامة غير معروفة، نص ليس كودًا واحدًا، رابط خارج القائمة). */
export function redeemLink(src: RedeemSource, code: string): RedeemLink | null {
  if (!isSingleCode(code)) return null;
  const brand = redeemBrandOf(src);
  if (!brand) return null;
  const built = build(brand, code.trim(), regionOf(src));
  if (!built || !isAllowedRedeemUrl(built.url)) return null;
  return { brand, app: APP_NAME[brand], ...built };
}
