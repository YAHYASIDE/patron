/**
 * الفحص اليومي لأسعار المورّد (طلب المالك، 17 ديسمبر 2026): «إن زاد سعر المورّد يوضع تنبيه،
 * ولا تُزاد أسعارنا، وإن اقترب من هامش الربح يتوقف بيع المنتج تلقائيًا ويُجمَّد».
 * هنا القرار وحده (دالة صافية)؛ التنفيذ في PriceWatchService.
 */
import type { OfferNow } from './gamesdrop-activation';
import { maxCost } from '../../bootstrap/supplier-pack';

export const PRICE_WATCH_KEY = 'supplier.price_watch';

export type PriceWatchSettings = {
  enabled: boolean;
  /** أقل ربح مقبول بالمئة من سعر المورّد؛ تحته يُجمَّد المنتج. */
  minMarginPercent: number;
};
export const DEFAULT_PRICE_WATCH: PriceWatchSettings = { enabled: true, minMarginPercent: 5 };

export type WatchInput = {
  /** آخر سعر مورّد عرفناه (costPrice). */
  lastCost: number | null;
  /** أقصى ما يدفعه الشراء التلقائي (providerCost). */
  maxCost: number;
  /** أقل ما يدفعه الزبون بالدولار بعد الخصم، في كل عملات البيع. */
  lowestSellUsd: number;
  productCurrency: string;
  minMarginPercent: number;
};

export type WatchDecision =
  | { action: 'skip'; reason: 'not_found' | 'out_of_stock' | 'blocked' | 'error' | 'currency' }
  | {
    action: 'ok' | 'raise_limit' | 'freeze';
    price: number;
    rose: boolean;
    marginPercent: number;
    /** أقصى تكلفة جديدة عند raise_limit. */
    newMaxCost?: number;
  };

/** نصف سنت: فروق التقريب ليست غلاءً. */
const EPS = 0.005;

export function watchDecision(input: WatchInput, offer: OfferNow): WatchDecision {
  if (!offer.ok) return { action: 'skip', reason: offer.reason };
  if (offer.currency !== 'USD' || input.productCurrency !== 'USD') return { action: 'skip', reason: 'currency' };
  const price = offer.price;
  const rose = input.lastCost !== null && price > input.lastCost + EPS;
  const marginPercent = Math.round(((input.lowestSellUsd - price) / price) * 10_000) / 100;
  // ربح أقل من الحد (أو خسارة): يتوقف البيع، ولا يُرفع السعر
  if (marginPercent < input.minMarginPercent) return { action: 'freeze', price, rose, marginPercent };
  // الربح ما زال كافيًا لكن الشراء التلقائي سيرفض هذا السعر: يُرفع حدّ الشراء وحده، لا سعر البيع
  if (price > input.maxCost) {
    return { action: 'raise_limit', price, rose, marginPercent, newMaxCost: maxCost(price, input.lowestSellUsd) };
  }
  return { action: 'ok', price, rose, marginPercent };
}

export function readSettings(value: unknown): PriceWatchSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<PriceWatchSettings>;
  const m = Number(v.minMarginPercent);
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : DEFAULT_PRICE_WATCH.enabled,
    minMarginPercent: Number.isFinite(m) && m >= 0 && m <= 100 ? m : DEFAULT_PRICE_WATCH.minMarginPercent,
  };
}
