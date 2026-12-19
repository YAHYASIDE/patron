/**
 * مفاتيح الألعاب من GamesDrop (طلب المالك، 17 ديسمبر 2026: «أضف مفاتيح ستيم أيضًا» ثم «أضف أكثر
 * ما يمكن»، وقبِل المناطق الأخرى لأن الزبائن يفعّلون بـ VPN): ستيم وإكس بوكس وEA ويوبيسوفت. كل عرض
 * منتج مستقل في قسم pc-keys، برمز KEY-<المنصة>-<رقم العرض>، يُشترى تلقائيًا بعد الدفع.
 * دوال صافية؛ القراءة والكتابة في BulkCatalogService.
 */
import type { Area } from '../../bootstrap/supplier-names';
import { areaOf, countryWord, regionAr } from '../../bootstrap/supplier-names';
import { floorPrice, maxCost } from '../../bootstrap/supplier-pack';
import type { CensusOffer } from './catalog-census';
import { followDecision, PRICE_EPS, type FollowContext, type FollowDecision, type FollowProduct } from './price-follow';
import { EXCLUDED } from './catalog-import';

export const KEYS_CATEGORY = { slug: 'pc-keys', nameAr: 'مفاتيح الألعاب', nameEn: 'Game keys', sortOrder: 6 };
export const KEY_SKU_PREFIX = 'KEY-';
/** ما يُضاف في اليوم الواحد: المتجر والنسخ الاحتياطية تكبر تدريجيًا. */
export const KEYS_PER_DAY = 3000;
/** حدّ سعر مفتاح واحد عند المورّد (دولار). */
const MAX_KEY_PRICE = 300;

/** محتوى البالغين لا يُباع (كقسائم مواقع البالغين). */
const ADULT = /\b(hentai|nsfw|porn\S*|sex\S*|erotic\S*|nude\S*|xxx|lewd|waifu|ecchi|adult)\b/i;
/** ليست مفاتيح ألعاب: رصيد وبطاقات واشتراكات (تُضاف مع البطاقات). */
const NOT_A_GAME = /wallet|gift\s*card|prepaid|top\s*up|\bpoints\b|game\s*pass|live\s*gold|subscription|membership|currency/i;

type Platform = { code: string; ar: string; en: string; where: string; is: (o: CensusOffer) => boolean; strip: RegExp };

/** المنصات بترتيب الفحص؛ «strip» يحذف اسم المنصة وما بعده من اسم العرض. */
export const PLATFORMS: Platform[] = [
  { code: 'XBOX', ar: 'إكس بوكس', en: 'Xbox', where: 'على إكس بوكس', is: (o) => o.platform === 'Xbox' || /\bxbox\b/i.test(o.offerName), strip: /\s*[-–|]?\s*\bxbox\b.*$/i },
  { code: 'EA', ar: 'EA', en: 'EA app', where: 'على تطبيق EA للحاسوب', is: (o) => o.platform === 'EA App' || /\b(origin|ea app)\b/i.test(o.offerName), strip: /\s*[-–|]?\s*\b(origin|ea app)\b.*$/i },
  { code: 'UBI', ar: 'يوبيسوفت', en: 'Ubisoft Connect', where: 'على يوبيسوفت كونكت للحاسوب', is: (o) => o.platform === 'Ubisoft' || /\b(uplay|ubisoft connect)\b/i.test(o.offerName), strip: /\s*[-–|]?\s*\b(uplay|ubisoft connect)\b.*$/i },
  { code: 'STEAM', ar: 'ستيم', en: 'Steam', where: 'على ستيم للحاسوب', is: (o) => o.platform === 'Steam' || /\bsteam\b/i.test(o.offerName), strip: /\s*[-–|]?\s*\b(steam\s*(cd\s*)?key|steam\s*gift|steam\s*account|steam)\b.*$/i },
];

export function platformOf(o: CensusOffer): Platform | null {
  return PLATFORMS.find((p) => p.is(o)) ?? null;
}

/** هل هذا العرض مفتاح لعبة يُباع آليًا؟ التوافق مع بلدنا لا يُشترط (قرار المالك). */
export function isGameKey(o: CensusOffer): boolean {
  const text = `${o.productName} ${o.offerName}`;
  return (
    o.category === 'other' && !!platformOf(o) && !NOT_A_GAME.test(text) &&
    /^[1-9]\d{0,14}$/.test(o.sku) && o.sku !== '999' && !!o.offerName.trim() && o.inStock &&
    o.currency === 'USD' && !o.needsServer && !o.needsPlayerId &&
    Number.isFinite(o.price) && o.price > 0 && o.price <= MAX_KEY_PRICE &&
    !EXCLUDED.test(text) && !ADULT.test(text)
  );
}

/** رموز مناطق يكتبها المورّد قبل اسم المنصة («… Gold Edition AR XBOX One CD Key»). */
const REGION_TAIL = /\s+(AR|EU|US|UK|TR|IN|BR|MX|CA|AU|DE|JP|KR|RU|PL|CN|ROW|RoW|LATAM|ASIA|GLOBAL|Global|GLB)$/;

/** «Cyberpunk 2077 Steam CD Key GLB» ← «Cyberpunk 2077». */
export function keyTitle(offerName: string, platform: Pick<Platform, 'strip'> = PLATFORMS[PLATFORMS.length - 1]): string {
  const name = offerName.normalize('NFKC').replace(/\s+/g, ' ').trim();
  return name
    .replace(platform.strip, '')
    .replace(/\s*[-–|]?\s*\bcd\s*key\b.*$/i, '')
    .replace(/\s*\((?:pc|global|glb|row|ww|worldwide)\)\s*$/i, '')
    .replace(REGION_TAIL, '')
    .replace(/\s+\b(pc|glb|global|row|ww|worldwide)\b\s*$/i, '')
    .replace(/[\s\-–|:/]+$/, '')
    .trim()
    .slice(0, 150) || name.slice(0, 150);
}

const GLOBAL = /^(global|glb|worldwide|ww)$/i;

/** المنطقة كما يكتبها المورّد، أو null لما يعمل في كل مكان. */
export function keyRegion(region: string | undefined): string | null {
  const r = (region ?? '').trim();
  return !r || GLOBAL.test(r) ? null : r.slice(0, 40);
}

/**
 * دولة المفتاح من اسم العرض حين لا يذكرها حقل المنطقة: «Mafia: The Omertà Collection CA XBOX One CD Key»
 * منطقته «Other» وهو لكندا. الرمز يكتبه المورّد قبل اسم المنصة مباشرة (و«PC» أحيانًا بينهما)؛
 * غير ذلك لا يُعتمد («MY HERO ACADEMIA» ليست ماليزيا).
 */
export function keyCountry(o: Pick<CensusOffer, 'offerName' | 'region'>, platform: Pick<Platform, 'strip'> | null): Area | null {
  if (!platform || areaOf(keyRegion(o.region)).rank === 5) return null;
  const head = o.offerName.normalize('NFKC').replace(/\s+/g, ' ').trim()
    .replace(platform.strip, '')
    .replace(/\s*[-–|]?\s*\bcd\s*key\b.*$/i, '')
    .replace(/\s+\(?PC\)?$/i, '')
    .trim();
  const c = countryWord(head.slice(head.lastIndexOf(' ') + 1));
  return c && c !== 'wide' ? c : null;
}

/** منطقة المفتاح كما تُعرض وتُجمع (metadata.area): دولة الاسم تغلب المنطقة الواسعة. */
export function keyArea(o: CensusOffer): Area {
  return keyCountry(o, platformOf(o)) ?? areaOf(keyRegion(o.region));
}

/** country: دولة الاسم (افتراضيًا من اسم العرض)؛ null يعطي الاسم بالمنطقة وحدها كما كان. */
export function keyNames(
  o: Pick<CensusOffer, 'offerName' | 'region'>, platform: Platform = PLATFORMS[PLATFORMS.length - 1],
  country: Area | null = keyCountry(o, platform),
) {
  const title = keyTitle(o.offerName, platform);
  const region = keyRegion(o.region);
  const where = country ? country.ar : regionAr(region);
  const label = country ? country.en : region;
  return {
    nameAr: `مفتاح ${platform.ar}: ${title}${label ? ` (${where})` : ''}`.slice(0, 200),
    nameEn: `${title} — ${platform.en} key${label ? ` (${label})` : ''}`.slice(0, 200),
    description:
      `مفتاح تفعيل اللعبة ${platform.where}، يصلك رمزه بعد تأكيد الدفع. ` +
      (label ? `المنطقة: ${where}. إن لم يكن بلدك منها فقد تحتاج VPN عند التفعيل.` : 'يعمل في كل المناطق.') +
      ` الاسم عند المورّد: ${o.offerName.trim().slice(0, 150)}`,
  };
}

export type KeyOffer = {
  offerId: string; sku: string; cost: number; sell: number; maxCost: number; nameAr: string; nameEn: string; description: string; region: string | null; area: Area;
  game: { key: string; ar: string; en: string };
};

/** عناوين ليست لعبة بعينها: مفاتيح عشوائية وصناديق مفاجآت («€100 (full game)»). */
const RANDOM = /^[€$£]\s?\d|\brandom\b|\bmystery\b|\bsurprise\b|\(full game\)/i;
/** لعبة لها عرض واحد فقط عند المورّد وسعرها فوق هذا: غالبًا سعر بائع مبالغ فيه لا يشتريه أحد. */
const LONE_MAX = 25;
/** عرض أغلى من ثلاثة أضعاف أرخص عرض للعبة نفسها: مبالغ فيه. */
const OUTLIER = 3;
const EDITION = /\b(deluxe|gold|ultimate|standard|complete|definitive|premium|digital|special|collector'?s?|edition|bundle|goty|game of the year|season pass|ru\/cis|cis|ru|eu|us|uk|na|row|ar|tr|latam)\b/g;

/** اسم اللعبة دون الطبعة والمنطقة: «Elden Ring Deluxe Edition EU» ← «elden ring». */
export function baseTitle(offerName: string, platform?: Pick<Platform, 'strip'>): string {
  return keyTitle(offerName, platform).toLowerCase().replace(EDITION, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * اللعبة التي تُجمع تحتها مفاتيحها في صفحة المفاتيح (طلب المالك: «اجمعها بنفس طريقة البطاقات»):
 * كل المنصات والمناطق والطبعات تحت اسم اللعبة. يُحفظ في metadata.cardBrand كعلامات البطاقات.
 */
export function keyGame(o: Pick<CensusOffer, 'offerName' | 'platform'> & Partial<CensusOffer>): { key: string; ar: string; en: string } {
  const platform = platformOf(o as CensusOffer) ?? undefined;
  const base = baseTitle(o.offerName, platform);
  const key = base.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'game';
  const shown = keyTitle(o.offerName, platform).replace(new RegExp(EDITION.source, 'gi'), ' ')
    .replace(/\s*[([]\s*[)\]]/g, ' ').replace(/[\s:\-–|/]+$/g, '').replace(/\s+/g, ' ').trim() || keyTitle(o.offerName, platform);
  return { key, ar: shown.slice(0, 120), en: shown.slice(0, 120) };
}

export type KeyStats = Map<string, { count: number; min: number }>;

/** شهرة كل لعبة عند المورّد: عدد عروضها (منصات ومناطق وطبعات) وأرخص سعر لها. */
export function keysStats(rows: CensusOffer[]): KeyStats {
  const stats: KeyStats = new Map();
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.sku) || !isGameKey(r)) continue;
    seen.add(r.sku);
    const base = baseTitle(r.offerName, platformOf(r)!);
    const s = stats.get(base);
    if (s) { s.count++; s.min = Math.min(s.min, r.price); } else stats.set(base, { count: 1, min: r.price });
  }
  return stats;
}

/** هل يستحق العرض الظهور؟ لا مفاتيح عشوائية، ولا لعبة مجهولة بسعر مرتفع، ولا سعر شاذ. */
export function keyFits(o: CensusOffer, stats: KeyStats): boolean {
  const platform = platformOf(o);
  if (!platform || RANDOM.test(keyTitle(o.offerName, platform))) return false;
  const s = stats.get(baseTitle(o.offerName, platform));
  if (!s) return false;
  return (s.count >= 2 || o.price <= LONE_MAX) && o.price <= s.min * OUTLIER;
}

/**
 * المفاتيح التي تُضاف الآن: غير المضافة من قبل (ولو حُذفت)، الألعاب الأشهر أولًا (أكثرها عروضًا عند
 * المورّد) ثم الأغلى، وعرض واحد لكل لعبة ومنطقة (الأرخص). المجهول الغالي والعشوائي لا يُضاف.
 */
export function keysPlan(rows: CensusOffer[], taken: ReadonlySet<string>, max: number) {
  const stats = keysStats(rows);
  const best = new Map<string, CensusOffer>();
  const seen = new Set<string>();
  let total = 0;
  for (const r of rows) {
    if (seen.has(r.sku)) continue;
    seen.add(r.sku);
    if (!isGameKey(r) || !keyFits(r, stats)) continue;
    total++;
    if (taken.has(r.sku)) continue;
    const platform = platformOf(r)!;
    // دولة الاسم جزء من المنطقة: «… CA XBOX» و«… US XBOX» بمنطقة «Other» مفتاحان لا واحد
    const k = `${platform.code}|${keyTitle(r.offerName, platform).toLowerCase()}|${keyRegion(r.region) ?? ''}|${keyCountry(r, platform)?.code ?? ''}`;
    const cur = best.get(k);
    if (!cur || r.price < cur.price) best.set(k, r);
  }
  const fame = (r: CensusOffer) => stats.get(baseTitle(r.offerName, platformOf(r)!))?.count ?? 0;
  const ordered = [...best.values()].sort((a, b) => fame(b) - fame(a) || b.price - a.price || a.offerName.localeCompare(b.offerName));
  const picked: KeyOffer[] = ordered.slice(0, Math.max(0, max)).map((r) => {
    const sell = floorPrice(r.price);
    const platform = platformOf(r)!;
    return {
      offerId: r.sku, sku: `${KEY_SKU_PREFIX}${platform.code}-${r.sku}`, cost: r.price, sell, maxCost: maxCost(r.price, sell),
      region: keyRegion(r.region), area: keyArea(r), ...keyNames(r, platform), game: keyGame(r),
    };
  });
  return { offers: picked, total, remaining: ordered.length - picked.length };
}

/**
 * مفاتيح أُضيفت قبل فحص الجودة ولا تستحق الظهور (مجهولة غالية، عشوائية، سعر شاذ): تُخفى ولا تُحذف،
 * ولا يعيدها فحص الأسعار. ما أخفاه المالك بنفسه لا يُلمس.
 */
export function keysPrune(rows: CensusOffer[], links: KeyLink[]): string[] {
  const stats = keysStats(rows);
  const now = new Map<string, CensusOffer>();
  for (const r of rows) if (!now.has(r.sku)) now.set(r.sku, r);
  return links.filter((l) => {
    const o = now.get(l.providerSku);
    return (l.isActive || l.pausedByUs) && !!o && isGameKey(o) && !keyFits(o, stats);
  }).map((l) => l.productId);
}

/**
 * pausedByUs: أوقفه فحص سابق (نفاد metadata.keyPaused، أو تجميد السعر metadata.lockedStop، أو القاعدة
 * القديمة autoFrozen)، فيعيده؛ ما أخفاه المالك بنفسه يبقى مخفيًا ولا تُلمس أسعاره.
 * price: أسعار المنتج وتجميده لقاعدة متابعة سعر المورّد (price-follow.ts).
 */
export type KeyLink = {
  productId: string; providerSku: string; maxCost: number; isActive: boolean; pausedByUs: boolean;
  price: FollowProduct;
};

export type KeysPriceCheck = {
  /** نفد أو اختفى عند المورّد: يتوقف (keyPaused)، ويعود وحده حين يرجع. */
  pause: string[];
  /**
   * يتوقف بقرار السعر: سعره مجمّد وبلغت التكلفة سعر البيع (kind locked ← metadata.lockedStop)، أو قفز سعر
   * المورّد أكثر من BIG_JUMP ضعفًا فلا يُرفع آليًا (kind jump ← metadata.priceJumpStop، ينتظر المالك).
   */
  stop: Array<{ productId: string; cost: number; sellUsd: number; kind: 'locked' | 'jump'; lastCost: number | null }>;
  /** يعود للبيع: رجع للمورّد، أو نزلت التكلفة تحت السعر المجمّد، أو أخفته القاعدة القديمة بسبب السعر. */
  resume: string[];
  /** غير مجمّد وارتفع سعر المورّد: يُرفع سعر البيع بالنسبة نفسها. */
  raise: Array<{ productId: string; sellPrice: number; fixed: FollowDecision['fixed']; from: number; cost: number; lastCost: number | null }>;
  /** آخر سعر مورّد (costPrice) حين تغيّر. */
  costs: Array<{ productId: string; cost: number }>;
  /** أقصى تكلفة جديدة للشراء التلقائي (تُرفع ولا تُخفض). */
  limits: Array<{ productId: string; providerCost: number }>;
  dropped: number;
  /** مجمّد وربحه تحت الحد الأدنى: تحذير فقط. */
  thin: number;
};

/**
 * فحص أسعار المنتجات المضافة في الأقسام الكبيرة من الكتالوج نفسه (بدل سؤال المورّد عن آلاف العروض
 * واحدًا واحدًا)، بقاعدة المالك (18 ديسمبر 2026): ما نفد أو اختفى يتوقف ويعود حين يرجع؛ ارتفاع السعر
 * يرفع سعر البيع ولا يوقف المنتج، إلا إن جمّد المالك سعره وبلغت التكلفة ذلك السعر.
 */
export function keysPriceCheck(rows: CensusOffer[], links: KeyLink[], ctx: FollowContext): KeysPriceCheck {
  const now = new Map<string, CensusOffer>();
  for (const r of rows) if (!now.has(r.sku)) now.set(r.sku, r);
  const out: KeysPriceCheck = { pause: [], stop: [], resume: [], raise: [], costs: [], limits: [], dropped: 0, thin: 0 };
  for (const l of links) {
    const o = now.get(l.providerSku);
    const available = !!o && o.inStock && o.currency === 'USD' && o.price > 0;
    if (!available) {
      if (l.isActive) out.pause.push(l.productId);
      continue;
    }
    // أخفاه المالك بنفسه: لا يُلمس
    if (!l.isActive && !l.pausedByUs) continue;
    // منتج أوقفه فحص سابق (نفاد أو القاعدة القديمة) يعامل غير المجمّد منه كإيقاف قديم: يعود بسعر يحفظ الربح
    const d = followDecision({ ...l.price, oldFreeze: l.price.oldFreeze || (!l.isActive && !l.price.locked) }, o.price, ctx);
    if (d.action === 'stop' || d.action === 'jump_stop') {
      const kind = d.action === 'stop' ? 'locked' as const : 'jump' as const;
      if (l.isActive || kind === 'jump' || !l.price.lockedStop) {
        out.stop.push({ productId: l.productId, cost: d.cost, sellUsd: d.sellUsdBefore, kind, lastCost: l.price.lastCost });
      }
    } else if (!l.isActive) out.resume.push(l.productId);
    if (d.action === 'raise') {
      out.raise.push({ productId: l.productId, sellPrice: d.sellPrice, fixed: d.fixed, from: l.price.sellPrice, cost: d.cost, lastCost: l.price.lastCost });
    }
    if (l.price.lastCost === null || Math.abs(d.cost - l.price.lastCost) > PRICE_EPS) out.costs.push({ productId: l.productId, cost: d.cost });
    if (d.newProviderCost !== null) out.limits.push({ productId: l.productId, providerCost: d.newProviderCost });
    if (d.dropped) out.dropped++;
    if (d.action === 'thin') out.thin++;
  }
  return out;
}
