/**
 * مفاتيح الألعاب من GamesDrop (طلب المالك، 17 ديسمبر 2026: «أضف مفاتيح ستيم أيضًا» ثم «أضف أكثر
 * ما يمكن»، وقبِل المناطق الأخرى لأن الزبائن يفعّلون بـ VPN): ستيم وإكس بوكس وEA ويوبيسوفت. كل عرض
 * منتج مستقل في قسم pc-keys، برمز KEY-<المنصة>-<رقم العرض>، يُشترى تلقائيًا بعد الدفع.
 * دوال صافية؛ القراءة والكتابة في BulkCatalogService.
 */
import { regionAr } from '../../bootstrap/supplier-names';
import { floorPrice, maxCost } from '../../bootstrap/supplier-pack';
import type { CensusOffer } from './catalog-census';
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

export function keyNames(o: Pick<CensusOffer, 'offerName' | 'region'>, platform: Platform = PLATFORMS[PLATFORMS.length - 1]) {
  const title = keyTitle(o.offerName, platform);
  const region = keyRegion(o.region);
  const where = regionAr(region);
  return {
    nameAr: `مفتاح ${platform.ar}: ${title}${region ? ` (${where})` : ''}`.slice(0, 200),
    nameEn: `${title} — ${platform.en} key${region ? ` (${region})` : ''}`.slice(0, 200),
    description:
      `مفتاح تفعيل اللعبة ${platform.where}، يصلك رمزه بعد تأكيد الدفع. ` +
      (region ? `المنطقة: ${where}. إن لم يكن بلدك منها فقد تحتاج VPN عند التفعيل.` : 'يعمل في كل المناطق.') +
      ` الاسم عند المورّد: ${o.offerName.trim().slice(0, 150)}`,
  };
}

export type KeyOffer = { offerId: string; sku: string; cost: number; sell: number; maxCost: number; nameAr: string; nameEn: string; description: string; region: string | null };

/**
 * المفاتيح التي تُضاف الآن: غير المضافة من قبل (ولو حُذفت)، الأغلى أولًا (الألعاب المعروفة
 * غالبًا)، وعرض واحد لكل لعبة ومنطقة (الأرخص).
 */
export function keysPlan(rows: CensusOffer[], taken: ReadonlySet<string>, max: number) {
  const best = new Map<string, CensusOffer>();
  const seen = new Set<string>();
  let total = 0;
  for (const r of rows) {
    if (seen.has(r.sku)) continue;
    seen.add(r.sku);
    if (!isGameKey(r)) continue;
    total++;
    if (taken.has(r.sku)) continue;
    const platform = platformOf(r)!;
    const k = `${platform.code}|${keyTitle(r.offerName, platform).toLowerCase()}|${keyRegion(r.region) ?? ''}`;
    const cur = best.get(k);
    if (!cur || r.price < cur.price) best.set(k, r);
  }
  const ordered = [...best.values()].sort((a, b) => b.price - a.price || a.offerName.localeCompare(b.offerName));
  const picked: KeyOffer[] = ordered.slice(0, Math.max(0, max)).map((r) => {
    const sell = floorPrice(r.price);
    const platform = platformOf(r)!;
    return {
      offerId: r.sku, sku: `${KEY_SKU_PREFIX}${platform.code}-${r.sku}`, cost: r.price, sell, maxCost: maxCost(r.price, sell),
      region: keyRegion(r.region), ...keyNames(r, platform),
    };
  });
  return { offers: picked, total, remaining: ordered.length - picked.length };
}

/** pausedByUs: أوقفه هذا الفحص (metadata.keyPaused)، فيعيده؛ ما أخفاه المالك يبقى مخفيًا. */
export type KeyLink = { productId: string; providerSku: string; maxCost: number; isActive: boolean; pausedByUs: boolean };

/**
 * فحص أسعار المفاتيح المضافة من الكتالوج نفسه (بدل سؤال المورّد عن آلاف العروض واحدًا واحدًا):
 * يُوقف ما اختفى أو نفد أو صار سعره فوق أقصى تكلفة، ويعيد ما رجع ضمن الحد.
 */
export function keysPriceCheck(rows: CensusOffer[], links: KeyLink[]) {
  const now = new Map<string, CensusOffer>();
  for (const r of rows) if (!now.has(r.sku)) now.set(r.sku, r);
  const pause: string[] = [];
  const resume: string[] = [];
  const costs: Array<{ productId: string; cost: number }> = [];
  for (const l of links) {
    const o = now.get(l.providerSku);
    const fine = !!o && o.inStock && o.currency === 'USD' && o.price > 0 && o.price <= l.maxCost;
    if (o && fine) costs.push({ productId: l.productId, cost: o.price });
    if (l.isActive && !fine) pause.push(l.productId);
    if (!l.isActive && l.pausedByUs && fine) resume.push(l.productId);
  }
  return { pause, resume, costs };
}
