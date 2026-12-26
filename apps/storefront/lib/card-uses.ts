import { catalog, type CardBrand } from './api';
import { getLang } from './i18n';

/**
 * ترتيب «بطاقات الدول الأخرى» وأقسام استخدامها (طلب المالك: الأهم والأكثر استخدامًا في الأعلى،
 * وزر جانبي بالأقسام: ألعاب، اشتراكات، ترفيه، عمل، تواصل اجتماعي…).
 * العلامات بمفاتيحها في الكتالوج (metadata.cardBrand.key). علامة جديدة لا تُذكر هنا تأتي بعد
 * المرتَّبة بعدد بطاقاتها، وتظهر في قسم «أخرى» حتى تُضاف إلى قسمها.
 * النصوص عربية، وتُترجم بـ t() عند العرض (lib/i18n/dict/catalog.ts).
 */

/** قسم البطاقات في الكتالوج. */
export const CARDS_CATEGORY = 'intl-cards';

/** العلامات الأولى بترتيب المالك (الأشهر أولًا)؛ يُعاد ترتيبها بتحريك سطر. */
export const TOP_CARD_BRANDS = [
  'google-play',
  'apple',
  'playstation',
  'steam-wallet',
  'xbox-intl',
  'netflix',
  'amazon',
  'razer-gold',
  'roblox',
  'fortnite',
  'pubg-mobile',
  'garena',
  'tiktok',
  'chatgpt-rewarble',
  'nintendo-intl',
  'mobile-legends',
  'discord-rewarble',
  'twitch',
  'ea',
  'battle-net',
  'minecraft',
  'disney',
  'uber',
  'airbnb',
];

export type CardUseId = 'games' | 'subscriptions' | 'entertainment' | 'work' | 'social' | 'shopping' | 'travel' | 'wallets' | 'other';

export type CardUse = {
  id: CardUseId;
  label: string;
  /** اسم أقصر لرقاقة القسم (مقاس واحد لكل الرقاقات)؛ الاسم الكامل في القائمة والعناوين. */
  short?: string;
  /** سطر قصير تحت الاسم في القائمة الجانبية. */
  hint: string;
  /** رمز تعبيري صغير بجانب الاسم. */
  emoji: string;
  /** علامات القسم (قد تكون العلامة في أكثر من قسم). */
  keys: string[];
  /** القسم المقابل في المتجر المحلي (/products?s=…، من lib/sections.ts)، إن وُجد. */
  section?: string;
};

/** الأقسام بترتيب الأهمية (التواصل الاجتماعي قريب من الأعلى بطلب المالك)؛ القسم الفارغ لا يُعرض. */
export const CARD_USES: CardUse[] = [
  {
    id: 'games',
    label: 'ألعاب',
    hint: 'بلايستيشن، ستيم، إكس بوكس، روبلوكس…',
    emoji: '🎮',
    keys: [
      'playstation',
      'steam-wallet',
      'xbox-intl',
      'roblox',
      'fortnite',
      'pubg-mobile',
      'garena',
      'razer-gold',
      'nintendo-intl',
      'mobile-legends',
      'ea',
      'battle-net',
      'minecraft',
      'roblox-rewarble',
      'candy-crush',
      'xsolla',
      'ludo-star',
    ],
    section: 'game-cards',
  },
  {
    id: 'subscriptions',
    label: 'اشتراكات ومتاجر التطبيقات',
    short: 'اشتراكات وتطبيقات',
    hint: 'جوجل بلاي، آبل، نتفليكس…',
    emoji: '📱',
    keys: ['google-play', 'apple', 'netflix', 'chatgpt-rewarble', 'discord-rewarble', 'disney', 'hulu', 'paramount'],
    section: 'cards',
  },
  {
    id: 'social',
    label: 'تواصل اجتماعي',
    hint: 'تيك توك، ديسكورد، فيسبوك…',
    emoji: '💬',
    keys: ['tiktok', 'discord-rewarble', 'facebook-rewarble', 'twitch'],
    section: 'social',
  },
  {
    id: 'entertainment',
    label: 'ترفيه: أفلام وموسيقى',
    short: 'ترفيه',
    hint: 'نتفليكس، ديزني، تويتش…',
    emoji: '🎬',
    keys: ['netflix', 'disney', 'hulu', 'paramount', 'twitch', 'rakuten-kobo'],
    section: 'entertainment',
  },
  {
    id: 'shopping',
    label: 'تسوّق',
    hint: 'أمازون، نون، إيكيا، نايكي…',
    emoji: '🛍️',
    keys: [
      'amazon',
      'noon',
      'ikea',
      'nike',
      'adidas',
      'zalando',
      'sephora',
      'walmart',
      'hm',
      'zara',
      'target',
      'best-buy',
      'temu-rewarble',
      'ebay-rewarble',
      'ebay',
    ],
    section: 'cards',
  },
  {
    id: 'work',
    label: 'عمل وذكاء اصطناعي',
    hint: 'شات جي بي تي، إعلانات فيسبوك…',
    emoji: '💼',
    keys: ['chatgpt-rewarble', 'facebook-rewarble'],
    section: 'ai',
  },
  {
    id: 'travel',
    label: 'سفر وتوصيل وطعام',
    short: 'سفر وتوصيل',
    hint: 'أوبر، إير بي إن بي، طلبات…',
    emoji: '✈️',
    keys: ['uber', 'airbnb', 'talabat', 'deliveroo', 'starbucks', 'hotels-com', 'lastminute'],
  },
  {
    id: 'wallets',
    label: 'محافظ ومدفوعات',
    hint: 'ريزر جولد، أمريكان إكسبريس…',
    emoji: '💳',
    keys: ['razer-gold', 'amex'],
    section: 'cards',
  },
  // ما لم يُصنَّف بعد (علامة جديدة من المورّد)، فلا تختفي عن الزبون
  { id: 'other', label: 'أخرى', hint: 'بطاقات لم تُصنَّف بعد', emoji: '🎁', keys: [] },
];

const USE_RE = /^[a-z]{2,20}$/;

/** قسم الاستخدام من العنوان (?use=)، إن كان معروفًا. */
export function cardUseOf(raw: string | null | undefined): CardUse | undefined {
  return raw && USE_RE.test(raw) ? CARD_USES.find((u) => u.id === raw) : undefined;
}

/** رابط صفحة البطاقات بقسم (أو بكلها)، مع البحث المكتوب إن وُجد. */
export function cardsHref(use: CardUseId | null, q?: string): string {
  const qs = new URLSearchParams();
  if (use) qs.set('use', use);
  if (q) qs.set('q', q);
  return qs.toString() ? `/cards?${qs}` : '/cards';
}

const LISTED = new Set(CARD_USES.flatMap((u) => u.keys));

/** هل العلامة في هذا القسم؟ «أخرى» = كل ما لم يُذكر في أي قسم. */
export function inCardUse(use: CardUse, key: string): boolean {
  return use.id === 'other' ? !LISTED.has(key) : use.keys.includes(key);
}

/** العلامات بالترتيب: علامات المالك بترتيبه، ثم الباقي بعدد بطاقاته (الأكثر أولًا). */
export function rankCardBrands(brands: CardBrand[]): CardBrand[] {
  const at = (k: string) => {
    const i = TOP_CARD_BRANDS.indexOf(k);
    return i === -1 ? TOP_CARD_BRANDS.length : i;
  };
  return brands.slice().sort((a, b) => at(a.key) - at(b.key) || b.count - a.count || a.key.localeCompare(b.key));
}

/** الأقسام التي فيها علامات فعلًا، مع عددها. */
export function cardUsesWith(brands: CardBrand[]): Array<{ use: CardUse; count: number }> {
  return CARD_USES.map((use) => ({ use, count: brands.filter((b) => inCardUse(use, b.key)).length })).filter(
    (x) => x.count > 0,
  );
}

/** حدّ الخادم لكل صفحة. */
const MAX_LIMIT = 100;
/** بقاء القائمة المحمَّلة في الذاكرة. */
const TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; promise: Promise<CardBrand[]> }>();

/**
 * كل علامات القسم (بضع عشرات) في طلب أو اثنين، مرتبة، ومحفوظة بضع دقائق لكل لغة:
 * الترتيب والتصفية بالأقسام يحتاجان القائمة كاملة لا صفحة منها.
 */
export function loadCardBrands(category = CARDS_CATEGORY, search?: string): Promise<CardBrand[]> {
  const key = `${getLang()}:${category}:${search ?? ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const promise = (async () => {
    const all: CardBrand[] = [];
    for (let page = 1; page <= 10; page++) {
      const r = await catalog.cardBrands({ category, search, page, limit: MAX_LIMIT });
      all.push(...r.data);
      if (page >= r.meta.pages) break;
    }
    return rankCardBrands(all);
  })();
  cache.set(key, { at: Date.now(), promise });
  // فشل الطلب لا يبقى في الذاكرة: المحاولة التالية تطلب من جديد
  promise.catch(() => cache.delete(key));
  return promise;
}

/**
 * كل العلامات مجمَّعة بالأقسام بترتيبها (الواجهة وصفحة البطاقات بلا قسم مختار): العلامة في كل
 * قسم تنتمي إليه، بترتيب القائمة المعطاة (المرتّبة بـ rankCardBrands)، والقسم الفارغ لا يُعرض.
 */
export function groupCardBrands(brands: CardBrand[]): Array<{ use: CardUse; brands: CardBrand[] }> {
  return CARD_USES.map((use) => ({ use, brands: brands.filter((b) => inCardUse(use, b.key)) })).filter(
    (g) => g.brands.length > 0,
  );
}
