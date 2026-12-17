/**
 * «هل عند المورّد منتجات ليست عندنا؟» (طلب المالك، 17 ديسمبر 2026): إحصاء كتالوج GamesDrop كاملًا
 * لبلد الحساب، قراءة فقط، قبل أي إضافة: كم عرضًا، من أي نوع ومنطقة ومنصة، وكم منها قابل للبيع
 * عندنا (متوفر، مسموح في البلد، بالدولار، لا يحتاج رقم خادم) وليس مربوطًا بعد.
 * دالة صافية؛ القراءة من المورّد في CatalogCensusService.
 */
import type { CatalogOffer } from './adapters/provider-adapter.interface';

export const CENSUS_KEY = 'supplier.catalog_census';
/** عرض الاختبار في GamesDrop لا يُباع أبدًا. */
const TEST_OFFER = '999';

export type CensusOffer = CatalogOffer & { category: string };

/** هل يمكن بيع هذا العرض آليًا عندنا؟ نفس شروط استيراد المسودات. */
export function sellable(o: CatalogOffer): boolean {
  return (
    /^[1-9]\d{0,14}$/.test(o.sku) && o.sku !== TEST_OFFER && !!o.offerName.trim() && o.inStock &&
    o.countryCompatibility === 'allowed' && o.currency === 'USD' && !o.needsServer &&
    Number.isFinite(o.price) && o.price > 0 && o.price <= 10_000
  );
}

const bump = (m: Record<string, number>, k: string | undefined) => {
  const key = (k ?? '').trim() || '—';
  m[key] = (m[key] ?? 0) + 1;
};
const top = (m: Record<string, number>, n: number) =>
  Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n));

export function census(rows: CensusOffer[], linked: ReadonlySet<string>) {
  const seen = new Set<string>();
  const byCategory: Record<string, number> = {};
  const newByCategory: Record<string, number> = {};
  const regions: Record<string, number> = {};
  const platforms: Record<string, number> = {};
  const newProducts: Record<string, number> = {};
  const why: Record<string, number> = {};
  const prices = { under5: 0, under20: 0, under100: 0, over100: 0 };
  let total = 0;
  let canSell = 0;
  let alreadyLinked = 0;
  let notLinked = 0;
  for (const o of rows) {
    if (seen.has(o.sku)) continue;
    seen.add(o.sku);
    total++;
    bump(byCategory, o.category);
    if (!sellable(o)) {
      bump(why, !o.inStock ? 'out_of_stock' : o.countryCompatibility !== 'allowed' ? `country_${o.countryCompatibility ?? 'unknown'}`
        : o.currency !== 'USD' ? 'currency' : o.needsServer ? 'needs_server' : 'other');
      continue;
    }
    canSell++;
    if (linked.has(o.sku)) {
      alreadyLinked++;
      continue;
    }
    notLinked++;
    bump(newByCategory, o.category);
    bump(regions, o.region);
    bump(platforms, o.platform);
    bump(newProducts, o.productName);
    if (o.price < 5) prices.under5++;
    else if (o.price < 20) prices.under20++;
    else if (o.price < 100) prices.under100++;
    else prices.over100++;
  }
  return {
    total,
    canSell,
    alreadyLinked,
    notLinked,
    newProductGroups: Object.keys(newProducts).length,
    byCategory,
    newByCategory,
    notSellable: why,
    newPrices: prices,
    newRegions: top(regions, 30),
    newPlatforms: top(platforms, 30),
    newTopProducts: top(newProducts, 120),
  };
}

export const BRAND_CHECK_KEY = 'supplier.brand_check.v1';

/** العلامات التي طلبها المالك بالاسم (17 ديسمبر 2026): هل هي عند المورّد، ولأي بلد، وبكم؟ */
export const WANTED_BRANDS: ReadonlyArray<[string, RegExp]> = [
  ['Google Play', /google\s*play/i],
  ['Netflix', /netflix/i],
  ['Amazon', /amazon/i],
  ['Shahid', /shahid/i],
  ['Twitch', /twitch/i],
  ['Call of Duty', /call of duty|\bcod\b|cod points/i],
  ['Xbox', /xbox/i],
  ['Office / Word', /\boffice\b|microsoft 365|\bms word\b|\bword 20\d\d\b/i],
  ['Snapchat', /snapchat/i],
];

/**
 * تقرير كل علامة مطلوبة من الكتالوج كاملًا (حتى غير القابل للبيع): العدد حسب التوافق مع بلدنا،
 * والمناطق، وأمثلة بالسعر. قراءة فقط.
 */
export function brandCheck(rows: CensusOffer[], linked: ReadonlySet<string>) {
  const seen = new Set<string>();
  const out: Record<string, {
    total: number; sellable: number; linked: number; compat: Record<string, number>; regions: Record<string, number>;
    products: Record<string, number>; samples: string[]; minPrice: number | null; maxPrice: number | null;
  }> = {};
  for (const [name] of WANTED_BRANDS) {
    out[name] = { total: 0, sellable: 0, linked: 0, compat: {}, regions: {}, products: {}, samples: [], minPrice: null, maxPrice: null };
  }
  for (const o of rows) {
    if (seen.has(o.sku)) continue;
    seen.add(o.sku);
    const text = `${o.productName} ${o.offerName}`;
    for (const [name, re] of WANTED_BRANDS) {
      if (!re.test(text)) continue;
      const b = out[name];
      b.total++;
      bump(b.compat, o.inStock ? o.countryCompatibility : 'out_of_stock');
      bump(b.regions, o.region);
      bump(b.products, o.productName);
      if (linked.has(o.sku)) b.linked++;
      if (sellable(o)) {
        b.sellable++;
        b.minPrice = b.minPrice === null ? o.price : Math.min(b.minPrice, o.price);
        b.maxPrice = b.maxPrice === null ? o.price : Math.max(b.maxPrice, o.price);
        if (b.samples.length < 15) b.samples.push(`${o.sku} | ${o.offerName.slice(0, 70)} | ${o.region ?? '-'} | $${o.price}`);
      }
    }
  }
  for (const b of Object.values(out)) {
    b.regions = top(b.regions, 15);
    b.products = top(b.products, 15);
  }
  return out;
}
