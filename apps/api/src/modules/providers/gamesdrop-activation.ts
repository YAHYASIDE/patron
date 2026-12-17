import { createHash } from 'crypto';

/**
 * «تفعيل كل المتوفّر من GamesDrop» (طلب المالك، 17 ديسمبر 2026): كل منتج مربوط بعرض
 * متوفّر الآن، بسعر لا يتجاوز أقصى تكلفة حدّدها الربط ولا يقل عن سعر بيعنا، يُظهر للزبائن
 * ويُشترى من المورّد تلقائيًا بعد تأكيد الدفع. ما عدا ذلك يبقى كما هو، مع سببه.
 */

export type ActivationStatus =
  | 'already' // مفعّل ومعروض من قبل
  | 'ready' // يُفعَّل عند التأكيد
  | 'price_rose' // سعر المورّد الآن فوق أقصى تكلفة للربط
  | 'below_cost' // سعر بيعنا (بعد الخصم) لا يغطي سعر المورّد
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
  if (offer.price > input.maxCost) return 'price_rose';
  if (input.lowestSellUsd <= offer.price) return 'below_cost';
  return 'ready';
}

/** سعر البيع بعد الخصم. */
export const afterDiscount = (price: number, discountPercent: number | null | undefined) =>
  discountPercent && discountPercent > 0 ? price * (1 - discountPercent / 100) : price;

export const activationFingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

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
