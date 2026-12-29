import { createHash } from 'crypto';

import { floorPrice, maxCost } from '../../bootstrap/supplier-pack';
import type { CatalogOffer } from './adapters/provider-adapter.interface';

/**
 * استيراد فئات ناقصة من GamesDrop لعلامة يبيعها المتجر أصلًا.
 *
 * «العلامة» هنا هي نفسها التي يجمّع بها المتجر صفحاته (lib/brands.ts في المتجر):
 * اللعبة إن كان للمنتج لعبة، وإلا رمز المنتج دون مقطعه الأخير (GC-APPLE-US-25 → gc-apple-us).
 * لا يُقترح عرض إلا إذا كان من نفس «منتج» GamesDrop الذي يرتبط به منتج من منتجاتنا في هذه
 * العلامة (المرساة)، فلا يدخل المتجر كتالوج المورّد كله، ولا علامات لا نبيعها.
 */

/** أقصى عدد صفحات (50 عرضًا لكل صفحة) يُقرأ لكل علامة، وأقصى عدد مسودات في حفظة واحدة. */
export const BRAND_SEARCH_PAGES = 4;
export const MAX_DRAFTS_PER_SAVE = 50;
/** عرض الاختبار في GamesDrop لا يُباع أبدًا. */
const TEST_OFFER = '999';

export type BrandProduct = {
  sku: string;
  nameAr: string;
  nameEn: string;
  gameSlug: string | null;
  gameNameEn: string | null;
};

/** مفتاح العلامة كما يحسبه المتجر. */
export function brandKeyOf(p: Pick<BrandProduct, 'sku' | 'gameSlug'>): string {
  if (p.gameSlug) return `g-${p.gameSlug}`;
  const parts = p.sku.toLowerCase().split('-');
  return parts.length > 1 ? parts.slice(0, -1).join('-') : parts[0];
}

/** كلمة البحث في GamesDrop: اسم اللعبة، وإلا أول كلمة من الاسم الإنجليزي (Apple، Razer، Binance…). */
export function brandSearchTerm(products: BrandProduct[]): string | null {
  const game = products.find((p) => p.gameNameEn?.trim())?.gameNameEn?.trim();
  if (game) return game;
  const counts = new Map<string, number>();
  for (const p of products) {
    const first = p.nameEn.trim().split(/\s+/)[0]?.replace(/[^\p{L}\p{N}+]/gu, '');
    if (first && first.length >= 2) counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** مفتاح «منتج» GamesDrop الذي تتجمّع تحته فئاته (رقمه إن وُجد، وإلا اسمه). */
const groupOf = (o: CatalogOffer) =>
  o.productId ? `id:${o.productId}` : `name:${o.productName.normalize('NFKC').trim().toLowerCase()}`;

export type DraftOffer = {
  offerId: string;
  title: string;
  cost: number;
  sell: number;
  maxCost: number;
  region: string | null;
  needsPlayerId: boolean;
};

/**
 * من نتائج البحث: المراسي (عروض مرتبطة بمنتجاتنا في هذه العلامة) تحدد منتجات GamesDrop المسموحة،
 * وكل عرض آخر من نفس المنتج، متوفر ومسموح في بلد الحساب وبالدولار، يصبح اقتراح مسودة.
 */
export function draftPlan(
  rows: CatalogOffer[],
  brandOffers: ReadonlySet<string>,
  takenOffers: ReadonlySet<string>,
) {
  const anchors = rows.filter((r) => brandOffers.has(r.sku));
  const groups = new Map<string, boolean>(anchors.map((a) => [groupOf(a), a.needsPlayerId]));
  const seen = new Set<string>();
  const offers: DraftOffer[] = [];
  let excluded = 0;
  let duplicates = 0;
  for (const row of rows) {
    if (!groups.has(groupOf(row)) || brandOffers.has(row.sku)) continue;
    if (takenOffers.has(row.sku) || seen.has(row.sku)) {
      duplicates++;
      continue;
    }
    seen.add(row.sku);
    const price = row.price;
    if (
      !/^[1-9]\d{0,14}$/.test(row.sku) || row.sku === TEST_OFFER || !row.offerName.trim() ||
      !row.inStock || row.countryCompatibility !== 'allowed' || row.currency !== 'USD' ||
      row.needsServer || row.needsPlayerId !== groups.get(groupOf(row)) ||
      !Number.isFinite(price) || price <= 0 || price > 10_000
    ) {
      excluded++;
      continue;
    }
    const sell = floorPrice(price);
    offers.push({
      offerId: row.sku,
      title: row.offerName.trim().slice(0, 120),
      cost: price,
      sell,
      maxCost: maxCost(price, sell),
      region: row.region ?? null,
      needsPlayerId: row.needsPlayerId,
    });
  }
  offers.sort((a, b) => a.cost - b.cost);
  return { anchors: anchors.length, offers: offers.slice(0, MAX_DRAFTS_PER_SAVE), excluded, duplicates };
}

export const draftFingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
