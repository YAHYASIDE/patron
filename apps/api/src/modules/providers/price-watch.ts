/**
 * الفحص اليومي لأسعار المورّد. القاعدة الحالية (المالك، 18 ديسمبر 2026) في price-follow.ts:
 * ارتفاع السعر يرفع سعر البيع ليحفظ الربح، ولا يُخفى منتج بسبب السعر إلا إن جمّد المالك سعر بيعه
 * وبلغت التكلفة ذلك السعر. هنا الإعدادات وقرار العرض الواحد (دالة صافية)؛ التنفيذ في PriceWatchService.
 */
import type { OfferNow } from './gamesdrop-activation';
import { followDecision, type FollowContext, type FollowDecision, type FollowProduct } from './price-follow';

export const PRICE_WATCH_KEY = 'supplier.price_watch';

export type PriceWatchSettings = {
  enabled: boolean;
  /** أقل ربح مقبول بالمئة من سعر المورّد: تحته يُرفع السعر إلى 10% على الأقل، أو يُحذَّر المالك إن جمّد سعره. */
  minMarginPercent: number;
};
export const DEFAULT_PRICE_WATCH: PriceWatchSettings = { enabled: true, minMarginPercent: 5 };

export type WatchDecision =
  | { action: 'skip'; reason: 'not_found' | 'out_of_stock' | 'blocked' | 'error' | 'currency' }
  | FollowDecision;

/** عرض غير متوفّر أو بعملة غير الدولار يُترك (لا يُقارن)؛ غير ذلك قرار القاعدة. */
export function watchDecision(product: FollowProduct & { currency: string }, offer: OfferNow, ctx: FollowContext): WatchDecision {
  if (!offer.ok) return { action: 'skip', reason: offer.reason };
  if (offer.currency !== 'USD' || product.currency !== 'USD') return { action: 'skip', reason: 'currency' };
  return followDecision(product, offer.price, ctx);
}

export function readSettings(value: unknown): PriceWatchSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<PriceWatchSettings>;
  const m = Number(v.minMarginPercent);
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : DEFAULT_PRICE_WATCH.enabled,
    minMarginPercent: Number.isFinite(m) && m >= 0 && m <= 100 ? m : DEFAULT_PRICE_WATCH.minMarginPercent,
  };
}
