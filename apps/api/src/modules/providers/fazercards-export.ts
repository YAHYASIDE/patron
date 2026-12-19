/**
 * قسم FazerCards في تصدير أسعار الشراء (قراءة فقط: لا شراء ولا تعديل على المنتجات). يقرأ كل فئات
 * البطاقات والشحن والمفاتيح ثم عروض كل فئة، ويكتب صفوفها فور قراءتها. ملف مستقل حتى يبقى
 * price-export.service.ts كما هو تقريبًا.
 */
import { moneyOf } from '../../bootstrap/supplier-names';
import {
  catalogOffersOf, FAZER_KINDS, FazerCardsAdapter, type FazerCategory, type FazerKind,
} from './adapters/fazercards.adapter';
import type { CatalogOffer, ProviderCredentials } from './adapters/provider-adapter.interface';
import { DELIVERY, SOURCE_LIVE, type ExportRow } from './price-export';

const KIND_LABEL: Record<FazerKind, string> = { gc: 'بطاقات هدايا', tu: 'شحن ألعاب وتطبيقات', gk: 'مفاتيح ألعاب' };

/** حدّ أمان لعدد الفئات المقروءة في تشغيل واحد (لكل نوع). */
export const FAZER_EXPORT_MAX_CATEGORIES = 3000;

/** صف عرض FazerCards في الملف. */
export function fazercardsRow(c: FazerCategory, o: CatalogOffer, at: string, linked: string | undefined): ExportRow {
  const productName = o.productName.trim();
  const offerName = o.offerName.trim();
  const name = productName && offerName && !offerName.toLowerCase().includes(productName.toLowerCase())
    ? `${productName} - ${offerName}`
    : offerName || productName;
  const money = moneyOf(`${offerName} ${productName}`.normalize('NFKC'));
  const price = Number.isFinite(o.price) && o.price > 0 ? Math.round(o.price * 10_000) / 10_000 : null;
  const notes: string[] = [];
  if (o.needsServer) notes.push('يحتاج الخادم أو المنطقة');
  if (price === null) notes.push('لا سعر صالح عند المورّد');
  return {
    supplier: 'FazerCards',
    offerId: o.sku,
    name,
    category: o.platform ? `${KIND_LABEL[c.kind]} (${o.platform})` : KIND_LABEL[c.kind],
    value: money ? `${money[0]} ${money[1]}` : '',
    country: o.region && /^[A-Z]{2}$/.test(o.region) ? o.region : '',
    region: o.region ?? '',
    priceUsd: price,
    feeUsd: null,
    feePercent: null,
    availability: o.inStock ? 'متوفر' : 'غير متوفر',
    delivery: o.needsPlayerId ? DELIVERY.direct : DELIVERY.code,
    source: SOURCE_LIVE,
    pricedAt: at,
    linked: linked ?? '',
    notes: notes.join('؛ '),
  };
}

/**
 * يقرأ كتالوج FazerCards كله ويكتبه صفحةً صفحةً. `gapMs` بين قراءتين حتى يبقى تحت حدّ قراءة الكتالوج
 * عند المورّد (120–300 في الدقيقة حسب الوثائق). `retry` يعيد القراءة عند خطأ مؤقت (429، 5xx، مهلة).
 */
export async function exportFazerCards(
  adapter: FazerCardsAdapter,
  creds: ProviderCredentials,
  emit: (rows: ExportRow[]) => Promise<void>,
  linkedOf: (skus: string[]) => Promise<Map<string, string>>,
  retry: <T>(fn: () => Promise<T>) => Promise<T>,
  gapMs: number,
): Promise<void> {
  const pause = () => (gapMs > 0 ? new Promise((r) => setTimeout(r, gapMs)) : Promise.resolve());
  for (const kind of FAZER_KINDS) {
    const categories = await retry(() => adapter.listCategories(creds, kind, true));
    for (const c of categories.slice(0, FAZER_EXPORT_MAX_CATEGORIES)) {
      await pause();
      const read = await retry(() => adapter.readOffers(creds, kind, c.id));
      const offers = catalogOffersOf(c, read);
      if (!offers.length) continue;
      const at = new Date().toISOString();
      const linked = await linkedOf(offers.map((o) => o.sku));
      await emit(offers.map((o) => fazercardsRow(c, o, at, linked.get(o.sku))));
    }
  }
}
