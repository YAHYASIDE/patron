/**
 * مفاتيح ألعاب ستيم من GamesDrop (طلب المالك، 17 ديسمبر 2026: «أضف مفاتيح ستيم أيضًا»، وقبِل
 * المناطق الأخرى لأن الزبائن يفعّلون بـ VPN). كل عرض منتج مستقل في قسم pc-keys، برمز
 * KEY-STEAM-<رقم العرض>، يُشترى تلقائيًا بعد الدفع. دوال صافية؛ القراءة والكتابة في SteamKeysService.
 */
import { floorPrice, maxCost } from '../../bootstrap/supplier-pack';
import type { CensusOffer } from './catalog-census';
import { EXCLUDED } from './catalog-import';

export const KEYS_KEY = 'supplier.steam_keys';
export const KEYS_CATEGORY = { slug: 'pc-keys', nameAr: 'مفاتيح ألعاب ستيم', nameEn: 'Steam game keys', sortOrder: 6 };
export const KEY_SKU_PREFIX = 'KEY-STEAM-';
/** ما يُضاف في اليوم الواحد: المتجر والنسخ الاحتياطية تكبر تدريجيًا. */
export const KEYS_PER_DAY = 3000;
/** حدّ سعر مفتاح واحد عند المورّد (دولار). */
const MAX_KEY_PRICE = 300;

/** محتوى البالغين لا يُباع (كقسائم مواقع البالغين). */
const ADULT = /\b(hentai|nsfw|porn\S*|sex\S*|erotic\S*|nude\S*|xxx|lewd|waifu|ecchi|adult)\b/i;

/** هل هذا العرض مفتاح لعبة ستيم يُباع آليًا؟ التوافق مع بلدنا لا يُشترط (قرار المالك). */
export function isSteamKey(o: CensusOffer): boolean {
  const text = `${o.productName} ${o.offerName}`;
  return (
    o.category === 'other' && (o.platform === 'Steam' || /\bsteam\b/i.test(o.offerName)) &&
    !/wallet|gift\s*card|top\s*up|\bpoints\b/i.test(text) &&
    /^[1-9]\d{0,14}$/.test(o.sku) && o.sku !== '999' && !!o.offerName.trim() && o.inStock &&
    o.currency === 'USD' && !o.needsServer && !o.needsPlayerId &&
    Number.isFinite(o.price) && o.price > 0 && o.price <= MAX_KEY_PRICE &&
    !EXCLUDED.test(text) && !ADULT.test(text)
  );
}

/** «Cyberpunk 2077 Steam CD Key GLB» ← «Cyberpunk 2077». */
export function keyTitle(offerName: string): string {
  return offerName
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .replace(/\s*[-–|]?\s*\b(steam\s*(cd\s*)?key|cd\s*key|steam\s*gift|steam\s*account|steam)\b.*$/i, '')
    .replace(/\s*\((?:pc|global|glb|row|ww|worldwide)\)\s*$/i, '')
    .replace(/\s+\b(glb|global|row|ww|worldwide)\b\s*$/i, '')
    .replace(/[\s\-–|:]+$/, '')
    .trim()
    .slice(0, 150) || offerName.trim().slice(0, 150);
}

const GLOBAL = /^(global|glb|worldwide|ww)$/i;

/** المنطقة كما يكتبها المورّد، أو null لما يعمل في كل مكان. */
export function keyRegion(region: string | undefined): string | null {
  const r = (region ?? '').trim();
  return !r || GLOBAL.test(r) ? null : r.slice(0, 40);
}

const REGION_AR: Record<string, string> = {
  RoW: 'باقي العالم (عدا بعض الدول)', EU: 'أوروبا', Europe: 'أوروبا', 'North America': 'أمريكا الشمالية', US: 'الولايات المتحدة',
  'United States': 'الولايات المتحدة', UK: 'المملكة المتحدة', 'United Kingdom': 'المملكة المتحدة', Asia: 'آسيا', LATAM: 'أمريكا اللاتينية',
  'Latin America': 'أمريكا اللاتينية', MENA: 'الشرق الأوسط وشمال أفريقيا', Turkey: 'تركيا', 'Other / custom restrictions': 'دول محددة',
};

export function keyNames(o: Pick<CensusOffer, 'offerName' | 'region'>) {
  const title = keyTitle(o.offerName);
  const region = keyRegion(o.region);
  const regionAr = region ? REGION_AR[region] ?? region : null;
  return {
    nameAr: `مفتاح ستيم: ${title}${region ? ` (${regionAr})` : ''}`.slice(0, 200),
    nameEn: `${title} — Steam key${region ? ` (${region})` : ''}`.slice(0, 200),
    description:
      `مفتاح تفعيل اللعبة على ستيم للحاسوب، يصلك رمزه بعد تأكيد الدفع. ` +
      (region
        ? `المنطقة: ${regionAr}. إن لم يكن بلدك منها فقد تحتاج VPN عند التفعيل.`
        : 'يعمل في كل المناطق.') +
      ` الاسم عند المورّد: ${o.offerName.trim().slice(0, 150)}`,
  };
}

export type KeyOffer = { offerId: string; cost: number; sell: number; maxCost: number; nameAr: string; nameEn: string; description: string; region: string | null };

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
    if (!isSteamKey(r)) continue;
    total++;
    if (taken.has(r.sku)) continue;
    const k = `${keyTitle(r.offerName).toLowerCase()}|${keyRegion(r.region) ?? ''}`;
    const cur = best.get(k);
    if (!cur || r.price < cur.price) best.set(k, r);
  }
  const ordered = [...best.values()].sort((a, b) => b.price - a.price || a.offerName.localeCompare(b.offerName));
  const picked: KeyOffer[] = ordered.slice(0, Math.max(0, max)).map((r) => {
    const sell = floorPrice(r.price);
    return { offerId: r.sku, cost: r.price, sell, maxCost: maxCost(r.price, sell), region: keyRegion(r.region), ...keyNames(r) };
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
