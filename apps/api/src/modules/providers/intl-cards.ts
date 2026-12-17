/**
 * بطاقات الدول الأخرى (طلب المالك، 17 ديسمبر 2026: «أضف كل البطاقات عند الدول الأخرى والاشتراكات»،
 * والزبائن يفعّلون بحساب من دولة البطاقة أو بـ VPN). بطاقات GamesDrop التي لا يقبلها لموريتانيا
 * (محظورة أو غير مؤكدة) تُضاف في قسم intl-cards بالبحث (آلاف البطاقات لا تُحمَّل في صفحة المتجر
 * الرئيسية). الاسم بالعربية مع الدولة، والوصف يقول بأي حساب تعمل. دوال صافية.
 */
import { brandOf, regionAr, supplierNames } from '../../bootstrap/supplier-names';
import { floorPrice, maxCost } from '../../bootstrap/supplier-pack';
import type { CensusOffer } from './catalog-census';
import { cleanName, EXCLUDED } from './catalog-import';

export const INTL_CATEGORY = { slug: 'intl-cards', nameAr: 'بطاقات الدول الأخرى', nameEn: 'Cards from other countries', sortOrder: 7 };
/** ما يُضاف في اليوم الواحد. */
export const INTL_PER_DAY = 5000;
const MAX_CARD_PRICE = 1000;
const ADULT = /\b(hentai|nsfw|porn\S*|sex\S*|erotic\S*|xxx|dating|adult)\b/i;

/** بطاقة (رمز يُسلَّم) لا يقبلها المورّد لموريتانيا؛ المقبولة يضيفها الاستيراد العادي. */
export function isIntlCard(o: CensusOffer): boolean {
  const text = `${o.productName} ${o.offerName}`;
  return (
    o.category === 'Gift Cards' && o.countryCompatibility !== 'allowed' &&
    /^[1-9]\d{0,14}$/.test(o.sku) && o.sku !== '999' && !!o.offerName.trim() && o.inStock &&
    o.currency === 'USD' && !o.needsServer && !o.needsPlayerId &&
    Number.isFinite(o.price) && o.price > 0 && o.price <= MAX_CARD_PRICE &&
    !EXCLUDED.test(text) && !ADULT.test(text)
  );
}

/** الاسمان والوصف: «بطاقة جوجل بلاي 10$ (الولايات المتحدة)». */
export function intlNames(o: Pick<CensusOffer, 'productName' | 'offerName' | 'region'>) {
  const label = cleanName(o.productName) || o.offerName.trim();
  const { brand, note } = brandOf(label);
  const names = supplierNames(brand, label, o.offerName);
  const ar = regionAr(o.region);
  const en = (o.region ?? '').trim();
  const where = ar ? ` (${ar})` : '';
  return {
    brandSlug: brand?.slug ?? null,
    nameAr: `${names.nameAr}${note}${where}`.slice(0, 200),
    nameEn: `${names.nameEn}${note ? ' (Rewarble voucher)' : ''}${ar ? ` (${en})` : ''}`.slice(0, 200),
    description:
      (ar
        ? `بطاقة من ${ar}: تعمل بحساب من هذه الدولة. إن كان حسابك من بلد آخر فقد تحتاج حسابًا جديدًا أو VPN عند التفعيل حسب الخدمة. `
        : 'تحقّق من منطقة حسابك قبل الشراء: بعض الخدمات لا تقبل هذه البطاقة في كل الدول. ') +
      (note ? 'تُستبدل على موقع Rewarble برصيد الخدمة. ' : '') +
      `يصلك الرمز بعد تأكيد الدفع. الاسم عند المورّد: ${o.offerName.trim().slice(0, 150)}`,
  };
}

export type IntlOffer = {
  offerId: string; cost: number; sell: number; maxCost: number; nameAr: string; nameEn: string; description: string;
  brandSlug: string | null; region: string | null;
};

/**
 * البطاقات التي تُضاف الآن: غير المضافة من قبل (ولو حُذفت)؛ العلامات المعروفة أولًا (جوجل بلاي،
 * نتفليكس، بلايستيشن…)، ثم الأرخص.
 */
export function intlPlan(rows: CensusOffer[], taken: ReadonlySet<string>, max: number) {
  const seen = new Set<string>();
  const fresh: IntlOffer[] = [];
  let total = 0;
  for (const r of rows) {
    if (seen.has(r.sku)) continue;
    seen.add(r.sku);
    if (!isIntlCard(r)) continue;
    total++;
    if (taken.has(r.sku)) continue;
    const n = intlNames(r);
    const sell = floorPrice(r.price);
    fresh.push({ offerId: r.sku, cost: r.price, sell, maxCost: maxCost(r.price, sell), ...n, region: (r.region ?? '').trim() || null });
  }
  fresh.sort((a, b) => Number(!!b.brandSlug) - Number(!!a.brandSlug) || a.cost - b.cost || a.offerId.localeCompare(b.offerId));
  const offers = fresh.slice(0, Math.max(0, max));
  return { offers, total, remaining: fresh.length - offers.length };
}
