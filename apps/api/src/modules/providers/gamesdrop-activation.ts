/**
 * «تفعيل كل المتوفّر من GamesDrop» (طلب المالك، 17 ديسمبر 2026): كل منتج مربوط بعرض
 * متوفّر الآن، بسعر لا يتجاوز أقصى تكلفة حدّدها الربط ولا يقل عن سعر بيعنا، يُظهر للزبائن
 * ويُشترى من المورّد تلقائيًا بعد تأكيد الدفع. ما عدا ذلك يبقى كما هو، مع سببه.
 */

import { ceilTo, floorPrice, listPriceFor, maxCost } from '../../bootstrap/supplier-pack';

export type ActivationStatus =
  | 'already' // مفعّل ومعروض من قبل
  | 'ready' // يُفعَّل عند التأكيد
  | 'raise' // سعر المورّد فوق أقصى تكلفة أو فوق سعر بيعنا: يُرفع سعر البيع ثم يُفعَّل (طلب المالك)
  | 'locked' // سعر البيع مجمّد بيد المالك وسعر المورّد فوق ما يسمح به: لا يُرفع السعر، يقرّر المالك
  | 'price_rose' // قفز سعر المورّد قفزة كبيرة جدًا: لا يُرفع تلقائيًا، يراجعه المالك
  | 'below_cost' // (قديم) سعر بيعنا لا يغطي سعر المورّد
  | 'not_found' // العرض لم يعد موجودًا
  | 'out_of_stock' // غير متوفّر الآن
  | 'blocked' // لا يُفعَّل في بلد الحساب
  | 'currency' // عملة المورّد أو المنتج ليست الدولار: لا مقارنة موثوقة
  | 'error'; // لم يُجب المورّد عن هذا العرض

export type ActivationInput = {
  linkActive: boolean;
  productActive: boolean;
  autoDelivery: boolean;
  /** أقصى ما ندفعه للمورّد (providerCost). */
  maxCost: number;
  /** أقل ما يدفعه الزبون بالدولار بعد الخصم، في كل عملات البيع. */
  lowestSellUsd: number | null;
  productCurrency: string;
};

export type OfferNow =
  | { ok: true; price: number; currency: string }
  | { ok: false; reason: 'not_found' | 'out_of_stock' | 'blocked' | 'error' };

export function activationStatus(input: ActivationInput, offer: OfferNow | null): ActivationStatus {
  if (input.linkActive && input.autoDelivery && input.productActive) return 'already';
  if (!offer) return 'error';
  if (!offer.ok) return offer.reason;
  if (offer.currency !== 'USD' || input.productCurrency !== 'USD' || input.lowestSellUsd === null) return 'currency';
  if (offer.price <= input.maxCost && input.lowestSellUsd > offer.price) return 'ready';
  // قفزة أكبر من ثلاثة أضعاف سعر بيعنا تعني غالبًا عرضًا تغيّر، لا غلاءً: يراجعه المالك
  if (offer.price > input.lowestSellUsd * MAX_JUMP) return 'price_rose';
  return 'raise';
}

/** أكبر نسبة بين سعر المورّد الجديد وسعر بيعنا يُرفع عندها السعر تلقائيًا. */
export const MAX_JUMP = 3;

/**
 * الأسعار الجديدة لمنتج صار سعر مورّده `cost` (طلب المالك، 17 ديسمبر 2026: «زد سعر البيع»):
 * سعر البيع يُرفع ليبقى ربح 10% بعد الخصم، ولا يُخفَّض أبدًا؛ وكل سعر ثابت بعملة أخرى يُرفع
 * إلى الحد نفسه بسعر الصرف الحالي مقرّبًا لأعلى بخطوة العملة؛ وأقصى تكلفة = التكلفة + 3%.
 */
export function raisedPrices(
  cost: number,
  product: { sellPrice: number; discountPercent: number | null; fixed: Array<{ id: string; currencyCode: string; sellPrice: number }> },
  rates: ReadonlyMap<string, number>,
  steps: ReadonlyMap<string, number>,
) {
  const sellPrice = Math.max(product.sellPrice, listPriceFor(cost, product.discountPercent));
  const d = product.discountPercent && product.discountPercent > 0 ? product.discountPercent : 0;
  const fixed: Array<{ id: string; currencyCode: string; from: number; to: number }> = [];
  for (const f of product.fixed) {
    const rate = rates.get(f.currencyCode);
    // الثابت بالدولار أيضًا: المتجر يفضّله عند البيع
    if (!rate) continue;
    const min = ceilTo((floorPrice(cost) * rate) / (1 - d / 100), steps.get(f.currencyCode) ?? 0.01);
    if (f.sellPrice < min) fixed.push({ id: f.id, currencyCode: f.currencyCode, from: f.sellPrice, to: min });
  }
  return { sellPrice, fixed, maxCost: maxCost(cost, sellPrice) };
}

/** سعر البيع بعد الخصم. */
export const afterDiscount = (price: number, discountPercent: number | null | undefined) =>
  discountPercent && discountPercent > 0 ? price * (1 - discountPercent / 100) : price;

/** يشغّل `fn` على العناصر بعدد محدود في الوقت نفسه، محافظًا على ترتيبها. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
