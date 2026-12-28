import type { Product } from './types';

/** يعالج كتابة الأسماء الشائعة مع إبقاء عبارة الزبون الأصلية ظاهرة. */
export const foldText = (s: string) => s.normalize('NFKD').toLowerCase()
  .replace(/[\u0300-\u036f\u0640\u064b-\u065f\u0670\u200c-\u200f]/g, '')
  .replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 1632))
  .replace(/\s+/g, ' ').trim();

export function searchText(value: string) {
  return foldText(value)
    .replace(/\b(?:orido|oridoo|oredo|oredoo|oorido|ooridoo|ooredo|ourido|ouridoo)\b|اوريدو+ا?|اريدو/g, 'ooredoo')
    .replace(/اورنج|اورانج|اورونج|\borang\b/g, 'orange')
    .replace(/اتصالات تونس|تونس تي?ليكوم|تي?ليكوم تونس|\btunisia telecom\b/g, 'tunisie telecom')
    .replace(/موريتل|موريتيل|\bmoritel\b/g, 'mauritel').replace(/ماتل|ماتيل|\bmatel\b/g,'mattel')
    .replace(/شنقيتل|شنقيتيل|\bchingitel\b/g, 'chinguitel')
    .replace(/تيك\s*توك|\btik tok\b/g,'tiktok')
    .replace(/ببجي|بابجي|بوبجي|\bpub g\b/g,'pubg')
    .replace(/\b(?:ea sports fc|ea fc|eafc|fifa) mobile\b|فيفا موبايل/g,'fc mobile')
    .replace(/\b(?:(?:ea sports fc|ea fc|fifa) ?26|fc26)\b|فيفا ?26/g,'fc 26')
    .replace(/فري\s*فاير|\bfree fire\b/g,'freefire')
    .replace(/نتفلي?كس|نيتفليكس/g,'netflix').replace(/انغامي/g, 'anghami').replace(/شاهد/g, 'shahid')
    .replace(/جوجل بلاي|غوغل بلاي|قوقل بلاي|\bgoogle play\b/g,'googleplay')
    .replace(/بلاي\s*ستيشن|\bplay station\b/g,'playstation')
    .replace(/جي تي ايه?|جاتا|جتا|قراند|جراند|غراند|\b(?:grand theft auto|gata)\b/g,'gta');
}

export const simpleName = (s: string) => s.normalize('NFKD').toLowerCase()
  .replace(/[\u0300-\u036f\u0640\u064b-\u065f\u0670]/g, '').trim().replace(/\s+/g, ' ');

/** دليل عام للشبكات، مستقل عن الأسعار والعروض. لا يُستخدم أبدًا لبناء معرّف مشغّل أو رابط شراء. */
export const TN_NETWORKS = [
  { en: 'Ooredoo', ar: 'أوريدو', pattern: /\b(?:o{1,2}r[ei]do{1,2}|ourido{1,2})\b|ا?وريدو+ا?|اريدو/ },
  { en: 'Orange', ar: 'أورانج', pattern: /\boran(?:ge?|je)\b|اورانج|اورنج|ارنج|اورونج/ },
  { en: 'Tunisie Telecom', ar: 'اتصالات تونس', pattern: /\b(?:tunisi[ea] telecom|telecom tunisi[ea]|tt tn)\b|اتصالات (?:ال)?تونس(?:ية)?|تونس تي?ليكوم|تي?ليكوم تونس/ },
];

export function tunisianNetworks(search: string) {
  const q = simpleName(search);
  const matched = TN_NETWORKS.filter(({ pattern }) => pattern.test(q));
  const rest = matched.reduce((s, { pattern }) => s.replace(pattern, ' '), q)
    .replace(/\b(?:tn|tunisia|tunis|tunisie|tunisien(?:ne)?|airtime|mobile|phone|credit|recharge|telephone|sim|operator|networks?|top[- ]?up|reseaux?)\b/g, ' ')
    .replace(/(?:ال)?(?:تونس(?:ي[هة]?)?|شبكات|شبكة|رصيد|الهاتف|هاتف|موبايل|جوال|شحن|شريحة|شريحه|دول|باقة|باقات|انترنت)/g, ' ')
    .replace(/\+216|[\s.,\-–،]+/g, '');
  return rest ? [] : matched.length ? matched : TN_NETWORKS;
}

// كلمة «رصيد» وحدها تعني شحن هاتف، ومع اسم متجر أو لعبة نبحث باسم المنتج في جميع الأقسام.
export function catalogQuery(text: string) {
  const rest = text.replace(/(^|\s)(?:ال)?رصيد(?=\s|$)/g, ' ').trim().replace(/\s+/g, ' ');
  if (rest && rest !== text && /\b(?:steam|googleplay|xbox|itunes|apple|playstation|psn|tiktok|pubg|freefire|netflix|amazon|roblox|shahid|anghami|fortnite|spotify|nintendo)\b|ستيم|اكس بوكس|ايتيونز|ابل|امازون|روبلوكس|فورتنايت|سبوتيفاي|نينتندو/.test(searchText(rest))) return rest;
  return text;
}

export function phoneIntent(text: string) {
  if (catalogQuery(text) !== text) return false;
  return /رصيد|شحن (?:ال)?هاتف|هاتف|جوال|شريح[هة]|شبك[هة]|شبكات|تونس|اوريدو|اتصالات|\b(?:tn|tunis|tunisie|tunisia|ooredoo|orange|mattel|mauritel|chinguitel|moov|airtime|sim|recharge|phone credit|mobile top[ -]?up)\b|\+216/.test(searchText(text));
}

export function productTarget(p: Product) {
  if (p.category?.slug !== 'intl-airtime') return '/products/' + encodeURIComponent(p.sku);
  const country = (p.metadata?.cardBrand as {key?: string} | null)?.key;
  const op = (p.metadata?.area as {code?: string} | null)?.code;
  if (!country || !/^[a-z]{2}$/.test(country)) return '/airtime';
  return '/airtime?c=' + country + (op && /^OP\d{1,9}$/.test(op) ? '&op=' + op : '');
}

export function phoneShortcuts(search: string) {
  const q = searchText(search);
  if (!q || !phoneIntent(q)) return [];
  const out: { title: string; href: string }[] = [];
  const all = /تونس|\btunisi[ae]\b|(?:^|\s)(?:tn|\+216|tunis)(?:\s|$)/.test(q);
  const one = ['Ooredoo', 'Orange', 'Tunisie Telecom'].find(op => q.includes(op.toLowerCase()));
  const targeted = (one || all) && tunisianNetworks(search).length > 0;
  if (targeted) {
    for (const title of one ? [one] : ['Ooredoo', 'Orange', 'Tunisie Telecom']) {
      const target = title === 'Tunisie Telecom' ? title : title + ' Tunisia';
      out.push({ title: target, href: '/airtime?q=' + encodeURIComponent(target) });
    }
  }
  out.push({ title: '', href: '/airtime' + (one || all || !tunisianNetworks(search).length ? '?q=' + encodeURIComponent(search.slice(0,60)) : '') });
  return out;
}

/** أسماء الدول المتداخلة مثل Mali وSomalia لا تطابق بعضها في الدليل المحلي. */
export function airtimeCountryKey(input: string) {
  const name = simpleName(input);
  if (/^(?:مالي|مالى|mali|ml)$/.test(name)) return 'ml';
  if (/^(?:تونس|tunisia|tunisie|tunis|tn|\+216)$/.test(name)) return 'tn';
  if (/^(?:موريتانيا|موريتانيه|مورتانيا|mauritania|mauritanie|mr)$/.test(name)) return 'mr';
  if (/^(?:السنغال|سنغال|senegal|sn)$/.test(name)) return 'sn';
  if (/^(?:الجزائر|جزائر|algeria|algerie|dz)$/.test(name)) return 'dz';
  if (/^(?:الصومال|صومال|somalia|somalie|so)$/.test(name)) return 'so';
  return '';
}

/** اقتراحات معروفة لا تعتمد على نتائج عشوائية من أسماء متداخلة. */
const SEARCH_NAMES: Array<{ title: string; names: string[]; payment?: boolean }> = [
  { title: 'Grand Theft Auto (GTA)', names: ['gta', 'gata', 'grand theft auto', 'grand theft', 'جاتا', 'جتا', 'قراند', 'جراند', 'غراند', 'جي تي اي'] },
  { title: 'Mastercard', names: ['mastercard', 'master card', 'ماستركارد', 'ماستر كارد', 'ماستر', 'carte mastercard'], payment: true },
  { title: 'Visa', names: ['visa', 'فيزا', 'فيزه', 'فيزا كارد', 'carte visa'], payment: true },
  { title: 'American Express', names: ['american express', 'amex', 'امريكان اكسبريس', 'امريكان اكسبرس'], payment: true },
  { title: 'Claude', names: ['claude', 'claud', 'كلود', 'كلاود'] },
  { title: 'ChatGPT', names: ['chatgpt', 'chat gpt', 'شات جي بي تي', 'شات جيبيتي', 'شات جي بيتي'] },
  { title: 'Netflix', names: ['netflix', 'نتفلكس', 'نتفليكس'] },
  { title: 'Spotify', names: ['spotify', 'spotfy', 'سبوتيفاي', 'سبوتيفي'] },
  { title: 'Snapchat', names: ['snapchat', 'سناب شات', 'سنابشات', 'سناب'] },
  { title: 'Telegram', names: ['telegram', 'تلغرام', 'تليجرام', 'تيليجرام', 'تلجرام'] },
  { title: 'Roblox', names: ['roblox', 'روبلوكس', 'robux', 'روبوكس'] },
  { title: 'Fortnite', names: ['fortnite', 'فورتنايت', 'فورت نايت'] },
  { title: 'Minecraft', names: ['minecraft', 'ماين كرافت', 'ماينكرافت'] },
  { title: 'YouTube', names: ['youtube', 'يوتيوب', 'يوتوب'] },
  { title: 'Canva', names: ['canva', 'كانفا', 'كانڤا'] },
  { title: 'Amazon', names: ['amazon', 'امازون'] },
  { title: 'Apple', names: ['apple', 'itunes', 'ابل', 'ايتونز'] },
  { title: 'Nintendo', names: ['nintendo', 'نينتندو'] },
  { title: 'Disney', names: ['disney', 'ديزني'] },
  { title: 'PUBG', names: ['pubg', 'ببجي', 'بابجي'] },
  { title: 'Free Fire', names: ['freefire', 'free fire', 'فري فاير'] },
  { title: 'TikTok', names: ['tiktok', 'تيك توك', 'تيكتوك'] },
  { title: 'Ooredoo', names: ['ooredoo', 'orido', 'اوريدو'] },
  { title: 'Shahid', names: ['shahid', 'شاهد'] },
  { title: 'Anghami', names: ['anghami', 'انغامي'] },
];

function searchNameQuery(s: string) {
  return foldText(s).replace(/^(?:بطاق[هت]|بطاقات|اشتراك|لعبه|شراء|carte|card|abonnement|jeu)\s+/, '');
}

/** تعديل حرف واحد، بما فيه تبديل حرفين متجاورين؛ لا يصحح كلمة قصيرة أو أرقامًا. */
function nearWord(a: string, b: string) {
  if (a.length < 4 || b.length < 4 || /\d|\s/.test(a + b) || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const differences = [...a].map((c, i) => c === b[i] ? -1 : i).filter(i => i >= 0);
    return differences.length === 1 || (differences.length === 2 && differences[1] === differences[0] + 1 && a[differences[0]] === b[differences[1]] && a[differences[1]] === b[differences[0]]);
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.slice(i) === long.slice(i + 1);
}

export function searchCompletions(value: string) {
  const q = searchNameQuery(value);
  if (q.length < 2) return [];
  const exact = SEARCH_NAMES.filter(item => item.names.some(n => foldText(n) === q));
  const prefix = SEARCH_NAMES.filter(item => !exact.includes(item) && item.names.some(n => foldText(n).startsWith(q)));
  const fuzzy = !exact.length && !prefix.length ? SEARCH_NAMES.filter(item => item.names.some(n => nearWord(q, foldText(n)))) : [];
  return [...exact, ...prefix, ...fuzzy].slice(0, 4).map(item => ({
    title: item.title,
    href: item.payment ? '/payment-cards?q=' + encodeURIComponent(item.title) : '/products?q=' + encodeURIComponent(item.names[0]),
  }));
}

/** البحث في كل المنتجات يرسل الاسم المصحح فقط إذا كان الاسم معروفًا بلا التباس. */
export function smartCatalogQuery(value: string) {
  const q = searchNameQuery(value);
  const exact = SEARCH_NAMES.filter(item => item.names.some(n => foldText(n) === q));
  if (exact.length === 1) return exact[0].names[0];
  const prefix = SEARCH_NAMES.some(item => item.names.some(n => foldText(n).startsWith(q)));
  const fuzzy = q.length >= 4 && !prefix ? SEARCH_NAMES.filter(item => item.names.some(n => nearWord(q, foldText(n)))) : [];
  return fuzzy.length === 1 ? fuzzy[0].names[0] : catalogQuery(value);
}

/** الكلمات في بداية الاسم أولًا، لا مطابقة عارضة داخل اسم آخر. */
export function searchRank(name: string, query: string) {
  const text = searchText(name);
  const q = searchText(smartCatalogQuery(query));
  if (!q) return 0;
  if (text === q) return 100;
  if (text.startsWith(q)) return 85;
  const words = text.split(/[^\p{L}\p{N}]+/u);
  if (words.includes(q)) return 75;
  if (words.some(w => w.startsWith(q))) return 65;
  if (text.includes(q)) return 15;
  return 0;
}

/** الدفع العالمي المعروض للمعاينة له صفحة خاصة، لا يُعامل كمنتج جاهز للبيع. */
export function paymentSearchTarget(value: string): string | undefined {
  const q = searchNameQuery(value);
  const exact = SEARCH_NAMES.find(item => item.payment && item.names.some(n => foldText(n) === q));
  return exact ? '/payment-cards?q=' + encodeURIComponent(exact.title) : undefined;
}
