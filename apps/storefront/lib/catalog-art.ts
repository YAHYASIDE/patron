/** الأغلفة المحلية لا تحمل بلد البطاقة أو فئتها، فلا ننسب صورة فئة إلى فئة أخرى. */
const LOCAL: Record<string, string> = {
  'google-play': 'gc-gplay-us', apple: 'gc-apple-us', amazon: 'gc-amazon-us',
  playstation: 'gc-psn-us', 'steam-wallet': 'gc-steam', 'xbox-intl': 'gc-xbox-us',
  'nintendo-intl': 'gc-nintendo-us', 'battle-net': 'gc-battlenet', 'razer-gold': 'gc-razer',
  minecraft: 'gc-minecraft', roblox: 'gc-roblox', fortnite: 'gc-fortnite',
  'pubg-mobile': 'g-pubg-mobile', 'free-fire': 'g-free-fire', 'yalla-ludo': 'g-yalla-ludo',
  netflix: 'gc-netflix-us', spotify: 'gc-spotify-us', twitch: 'gc-twitch-us',
  tiktok: 'g-tiktok', telegram: 'g-telegram', canva: 'g-canva', snapchat: 'g-snapchat',
  'bigo-live': 'g-bigo-live', chatgpt: 'g-chatgpt', claude: 'g-claude',
  disney: 'sub-disney', shahid: 'sub-shahid', anghami: 'sub-anghami',
};

const LOGOS = new Set(Object.values(LOCAL));
const GAMES: [RegExp, number][] = [
  [/^(?:grand theft auto|gta) (?:v|5) enhanced\b/, 3240220],
  [/^(?:grand theft auto|gta) (?:v|5)\b/, 271590],
  [/^forza horizon 5\b/, 1551360], [/^cyberpunk 2077\b/, 1091500],
  [/^elden ring\b/, 1245620], [/^(?:the )?witcher 3\b/, 292030],
  [/^stardew valley\b/, 413150], [/^hollow knight(?! silksong)\b/, 367520],
  [/^monster hunter world\b/, 582010], [/^destiny 2\b/, 1085660],
];
const MOBILE = /(?:^| )(?:ooredoo|orido|oredoo|ooredo|tunisie telecom|tunisia telecom|mattel|mauritel|chinguitel|malitel|moov|orange tunisia|orange tunisie|airtime|sim|esim)(?: |$)|(?:اتصالات تونس|اوريدو|اريدو|موريتل|شنقيتل|ماتل|رصيد هاتف|رصيد الهاتف|شريحة)/;
const GENERIC = /\/art\/(?:intl-card|pc-key|brand\/intl-(?:airtime|cards))\.svg(?:[?#]|$)/i;
const clean = (value: string) => value.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f\u064b-\u065f\u0670\u0640]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim();

export function catalogSource(src?: string | null): string | null {
  const value = typeof src === 'string' ? src.trim() : null;
  if (!value || value.includes('\\') || Array.from(value).some((char) => char.charCodeAt(0) < 32) || GENERIC.test(value)) return null;
  if (/^\/(?!\/)/.test(value)) return value;
  if (!/^https:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : value;
  } catch { return null; }
}

export type ArtItem = { title: string; subtitle?: string | null; kind?: string | null; brandKey?: string | null };

/** لا نستخدم نصوص العملاء لإنشاء عناوين مواقع أو معرّفات غير موثوقة. */
export function coverFor({ title, subtitle, kind, brandKey }: ArtItem) {
  const key = brandKey ?? '';
  const name = clean(subtitle || title);
  const words = clean([title, subtitle, key].join(' '));
  const sim = kind === 'airtime' || kind === 'intl-airtime' || kind === 'mobile-topup' || MOBILE.test(words);
  // مصادر صور الشبكات المحفوظة محليًا بصيغة WebP
  // https://upload.wikimedia.org/wikipedia/commons/a/a8/Ooredoo_logo.svg
  // https://upload.wikimedia.org/wikipedia/commons/c/c8/Orange_logo.svg
  // https://images.seeklogo.com/logo-png/67/1/tunisie-telecom-logo-png_seeklogo-676115.png
  if (sim) {
    let logo: string | null = null;
    if (/\b(?:orido|ooredoo|oredoo|ooredo)\b|اوريدو|اريدو/.test(words)) logo = '/images/ooredoo.webp';
    else if (/\borange\b|اورانج|اورنج/.test(words)) logo = '/images/orange.webp';
    else if (/\btunisi(?:e|a) telecom\b|اتصالات تونس/.test(words)) logo = '/images/tunisie-telecom.webp';
    return { art: 1, logo };
  }
  if (/starlink|star net|ستارلينك|ستار لينك|ستار نت/.test(words)) return { art: 7, logo: null };
  const game = GAMES.find(([pattern]) => pattern.test(name));
  if (game) return { art: 0, logo: 'https://cdn.akamai.steamstatic.com/steam/apps/' + game[1] + '/header.jpg' };
  const gameKey = kind === 'keys' || kind === 'pc-keys';
  const alias = name.replace(/ (?:gift card|top up|voucher)\b.*$/, '').replace(/ /g, '-');
  const localKey = LOGOS.has(key) ? key : Object.prototype.hasOwnProperty.call(LOCAL, key) ? LOCAL[key]
    : Object.prototype.hasOwnProperty.call(LOCAL, alias) ? LOCAL[alias] : '';
  const logo = !gameKey && localKey ? '/art/brand/' + localKey + '.svg' : null;
  // ترتيب لوحة الرسم من اليسار إلى اليمين في كل اللغات.
  if (gameKey || kind === 'games' || /\b(?:game|games|xbox|psn|steam|pubg|roblox|battle|minecraft|garena|playstation|valorant|riot|nintendo|fortnite|racing|warcraft)\b|شدات|ببجي|العاب|بلايستيشن/.test(words)) return { art: 0, logo };
  if (/\b(?:spotify|anghami|music|deezer|tidal|soundcloud|itunes|tiktok)\b|موسيقى|تيك توك|انغامي/.test(words)) return { art: 5, logo };
  if (kind === 'digital-wallets' || /\b(?:visa|mastercard|master card|amex|american express|paypal|rewarble|wallet|prepaid|paysafe|cash)\b|فيزا|ماستر كارد|محفظة/.test(words)) return { art: 3, logo };
  if (/\b(?:amazon|shopping|shop|ikea|ebay|sephora|zalando|walmart|adidas|nike|uber|food|zara|noon|doordash|starbucks)\b|امازون|تسوق|شوب/.test(words)) return { art: 6, logo };
  if (kind === 'subscriptions' || /\b(?:shahid|netflix|youtube|hulu|stream|streaming|video|tv|paramount|osn|disney|twitch|crunchyroll)\b|شاهد|نتفلكس|يوتيوب/.test(words)) return { art: 4, logo };
  return { art: 2, logo };
}

/** مفاتيح العلامات التي يوفّر المتجر صورًا محلية لها، دون تخمين أي مسار من مدخلات البحث. */
const SUPPLIER_ART = new Set([
  'adidas', 'airbnb', 'aliexpress', 'amazon', 'amex', 'anghami', 'apex',
  'apple', 'battle-net', 'best-buy', 'booking', 'call-of-duty', 'candy-crush', 'careem',
  'champboxes', 'chatgpt', 'claude', 'crunchyroll', 'deal', 'deezer', 'deliveroo',
  'delta-force', 'discord', 'disney', 'ea-fc', 'ea', 'earnweb', 'ebay',
  'eloboss', 'epic-games', 'epinko', 'esimania', 'facebook', 'fifa-rivals', 'fiverr',
  'fortnite', 'free-fire', 'gamecard', 'garena', 'genshin', 'ggheaven', 'google-play',
  'goskins', 'graor', 'hasty-boost', 'hbo', 'hesap', 'hipopotamya', 'hm',
  'hotels-com', 'hulu', 'ikea', 'imo', 'itemci', 'itempazar', 'itemsatis',
  'kabasakal', 'kopazar', 'lastminute', 'league-of-legends', 'leyendas-urbanas', 'likee', 'liveme',
  'ludo-star', 'midjourney', 'minecraft', 'mobile-legends', 'moonpanel', 'mygamex', 'naizop',
  'netflix', 'nike', 'nintendo-intl', 'noon', 'own3d', 'oyunsoft', 'ozchest',
  'ozon', 'paramount', 'patreon', 'playstation', 'pubg-mobile', 'rakuten-kobo', 'razer-gold',
  'riot', 'rixty', 'roblox', 'sephora', 'shahid', 'snapchat', 'spotify',
  'starbucks', 'starzplay', 'steam-wallet', 'talabat', 'tango', 'target', 'temu',
  'tiktok', 'tinder', 'turkepinstore', 'twitch', 'uber', 'ubisoft', 'valorant',
  'walmart', 'wizard-time', 'xbox-intl', 'xkeys', 'xsolla', 'yalla-ludo-gold', 'yoho',
  'youtube', 'zalando', 'zara', 'zephal',
]);

/** ترتيب العلامات يطابق لوحة 12 × 12. مسارات المصادر وبيان النسب في public/images/patron-logos.txt. */
const BADGES = new Map([
  'aircanada:F01428', 'airtel:E40000', 'albertheijn:04ACE6', 'alipay:1677FF', 'allegro:FF5A00',
  'appstore:0D96F6', 'appgallery:FF0000', 'applepay:000000', 'appletv:000000', 'aral:0063CB',
  'argos:DA291C', 'asda:68A51C', 'atandt:009FDB', 'audible:F8991C', 'audiomack:FFA200',
  'autozone:D52B1E', 'avast:FF7800', 'bata:DD282E', 'bigbasket:A5CD39', 'bilibili:00A1D6',
  'bookmyshow:C4242B', 'boots:05054B', 'burgerking:D62300', 'carrefour:004E9F', 'cashapp:00C244',
  'castorama:0078D7', 'coursera:0056D2', 'cultura:1D2C54', 'dazn:F8F8F5', 'deepl:0F2B46',
  'deutschetelekom:E20074', 'dmm:000000', 'doordash:FF3008', 'dropbox:0061FF', 'duolingo:58CC02',
  'etsy:F16521', 'evernote:00A82D', 'expedia:191E3B', 'expressvpn:DA3940', 'fandango:FF7300',
  'fnac:E1A925', 'foodpanda:D70F64', 'g2a:F05F00', 'glovo:F2CC38', 'gogdotcom:86328A',
  'gojek:00AA13', 'googleads:4285F4', 'googlegemini:8E75B2', 'googlepay:4285F4', 'grab:00B14F',
  'groupon:53A318', 'hbomax:000000', 'hellofresh:99CC33', 'iberia:D7192D', 'icloud:3693F3',
  'ifood:EA1D2C', 'instacart:43B02A', 'instagram:FF0069', 'itunes:FB5BC5', 'jio:0A2885',
  'justeat:FF8000', 'kakaotalk:FFCD00', 'kaufland:E10915', 'kfc:F40027', 'kucoin:01BC8D',
  'leroymerlin:78BE20', 'lidl:0050AA', 'lyft:FF00BF', 'macys:E21A2C', 'malwarebytes:0D3ECC',
  'mastercard:EB001B', 'mcafee:C01818', 'mcdonalds:FBC817', 'mediamarkt:DF0000', 'mercadopago:00B1EA',
  'monoprix:FB1911', 'morrisons:007531', 'movistar:019DF4', 'nba:253B73', 'nexon:000000',
  'nextbike:0046D7', 'nhl:000000', 'nordvpn:4687FF', 'norton:FFE01A', 'notion:000000',
  'nvidia:76B900', 'o2:0050FF', 'orange:FF7900', 'otto:D4021D', 'payoneer:FF4800',
  'paypal:002991', 'paysafe:5A28FF', 'paytm:20336B', 'penny:CD1414', 'perplexity:1FB8CD',
  'phonepe:5F259F', 'protonmail:6D4AFF', 'puma:242B2F', 'qiwi:FF8C00', 'qq:1EBAFC',
  'rakuten:BF0000', 'reddit:FF4500', 'reebok:E41D1B', 'revolut:191C1F', 'rewe:CC071E',
  'rockstargames:FCAF17', 'rossmann:C3002D', 'rtl:FA002E', 'samsclub:0067A0', 'samsungpay:1428A0',
  'shell:FFD500', 'shopee:EE4D2D', 'signal:3B45FD', 'skillshare:00FF84', 'soundcloud:FF5500',
  'southwestairlines:304CB2', 'stubhub:003168', 'supercell:FFFFFF', 'surfshark:1EBFBF', 'swiggy:FC8019',
  'tacobell:38096C', 'telenor:00C8FF', 'tesco:00539F', 'ticketmaster:026CDF', 'tidal:000000',
  'ubereats:06C167', 'udemy:A435F0', 'underarmour:1D1D1D', 'uniqlo:FF0000', 'venmo:008CFF',
  'verizon:CD040B', 'viber:7360F2', 'vimeo:1AB7EA', 'visa:1A1F71', 'vodafone:E60000',
  'webmoney:036CB5', 'wechat:07C160', 'westernunion:FFDD00', 'whatsapp:25D366', 'wise:9FE870',
  'youtubemusic:FF0000', 'youtubetv:FF0000', 'zomato:E23744', 'zoom:0B5CFF',
].map((entry, index) => {
  const [slug, tint] = entry.split(':');
  return [slug, { tint: '#' + tint, index }] as const;
}));

const KEY_EQUIVALENTS: Record<string, string> = {
  'uber-eats': 'ubereats', 'dmm-com': 'dmm', 'sams-club': 'samsclub',
  'mcdonald-s': 'mcdonalds', 'at-t': 'atandt', 'macy-s': 'macys',
  'sam-s-club': 'samsclub', 'gog-com': 'gogdotcom', 'gog': 'gogdotcom', 'paysafecard': 'paysafe',
  'nba-store': 'nba', 'nhl-shop': 'nhl', 'h-m': 'hm',
  'master-card': 'mastercard', 'american-express': 'amex',
};

/** المطابقة تكون بمفتاح العلامة أو باسمها الكامل، دون مطابقة كلمة داخل عنوان لعبة غير مرتبطة. */
export function localArtwork({ title, subtitle, kind, brandKey }: ArtItem) {
  if (kind === 'keys' || kind === 'pc-keys') return {};
  const name = clean(subtitle || title).replace(/^rewarble /, '').replace(/ (?:gift card|top up|voucher|rewarble voucher)\b.*$/, '').replace(/ /g, '-');
  const key = (brandKey || '').replace(/^g-sup-/, '').replace(/-rewarble$/, '');
  const candidate = !key || /^(?:gd-|g-|gc-|topup-)/.test(key) ? name : key;
  const canonical = Object.prototype.hasOwnProperty.call(KEY_EQUIVALENTS, candidate) ? KEY_EQUIVALENTS[candidate] : candidate;
  const mobile = kind === 'intl-airtime' || kind === 'airtime' || kind === 'mobile-topup';
  if (mobile) {
    const operator = clean(subtitle || title).match(/^(airtel|deutsche telekom|movistar|o2|orange|telenor|verizon|vodafone|jio|mauritel|mattel|chinguitel)\b/)?.[1];
    if (!operator) return {};
    if (['mauritel', 'mattel', 'chinguitel'].includes(operator)) return { image: '/art/brand/g-' + operator + '.svg' };
    return { badge: BADGES.get(operator.replace(/ /g, '')) };
  }
  if (SUPPLIER_ART.has(canonical)) return { image: '/art/brand/g-sup-' + canonical + '.svg' };
  return { badge: BADGES.get(canonical.replace(/-/g, '')) };
}
