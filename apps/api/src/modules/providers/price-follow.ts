/**
 * قاعدة المالك لتغيّر سعر المورّد (18 ديسمبر 2026):
 * «أي شيء ارتفع سعره يُزاد سعر البيع عندنا، واضح، حتى أعدّل أنا الأسعار بالأوقية. ومن هناك يكون زر
 * "تجميد سعر البيع" متاحًا، وعندما أضغطه يتجمّد سعر البيع، وإن وصل سعر الشراء سعر البيع يتوقف ويعطيني
 * تنبيهًا، وإن انخفض السعر وربحتُ يعطيني تنبيهات حول العمليات فقط بدون تجميده.»
 *
 * - غير مجمّد: ارتفاع سعر المورّد يرفع كل أسعار البيع (الدولار وكل عملة ثابتة) بالنسبة نفسها، فتبقى نسبة
 *   الربح كما كانت. إن كانت التكلفة السابقة مجهولة أو الربح السابق تحت الحد الأدنى فالربح المستهدف
 *   أكبرُ الربح السابق و10% والحد الأدنى. لا يُخفى المنتج أبدًا بسبب السعر، ولا يُخفَّض سعر البيع.
 * - مجمّد (metadata.priceLocked): لا يتغيّر سعر البيع آليًا أبدًا؛ إن بلغت التكلفة أقل سعر بيع (بعد
 *   الخصم وبسعر الصرف الحالي) يتوقف البيع (metadata.lockedStop)، ويعود وحده حين تنزل التكلفة تحته.
 *
 * دوال صافية فقط؛ القراءة والكتابة في PriceWatchService (منتج منتج) وBulkCatalogService (بالجملة).
 */
import { ceilCents, ceilTo, maxCost } from '../../bootstrap/supplier-pack';
import { afterDiscount } from './gamesdrop-activation';

/** نصف سنت: فروق التقريب ليست غلاءً ولا رخصًا. */
export const PRICE_EPS = 0.005;
/** أقل ربح يُرفع إليه السعر حين لا يُعرف الربح السابق أو كان تحت الحد. */
export const FLOOR_MARGIN_PERCENT = 10;
/**
 * قفزة أكبر من هذا الضعف (عن آخر تكلفة أو عن سعر البيع) لا تُرفع آليًا: غالبًا تغيّر العرض نفسه (فئة أخرى)،
 * ورفعها كان سيضاعف سعر الزبون. يتوقف بيع المنتج (metadata.priceJumpStop) ويُنبَّه المالك تنبيهًا عاجلًا.
 */
export const BIG_JUMP = 3;

export type FixedPrice = { id: string; currencyCode: string; sellPrice: number };

export type FollowProduct = {
  /** سعر البيع الأساسي بالدولار قبل الخصم. */
  sellPrice: number;
  discountPercent: number | null;
  /** الأسعار الثابتة المفعّلة بعملات أخرى (قبل الخصم). */
  fixed: FixedPrice[];
  /** آخر سعر مورّد عرفناه (costPrice). */
  lastCost: number | null;
  /** أقصى ما يدفعه الشراء التلقائي الآن (providerCost). */
  providerCost: number;
  /** سعر البيع مجمّد بيد المالك. */
  locked: boolean;
  /** أوقفه التجميد لأن التكلفة بلغت سعر البيع (metadata.lockedStop). */
  lockedStop: boolean;
  /** أخفته القاعدة القديمة بسبب السعر (metadata.autoFrozen): يُعاد تحت القاعدة الجديدة. */
  oldFreeze: boolean;
  /**
   * هامش ربح حدّده المالك لهذا المنتج (metadata.marginPercent)، أو null: القاعدة المعتادة (الربح السابق، و10%
   * حين لا يُعرف). مع الهامش المحدد يُرفع السعر إليه بالضبط حين يرتفع سعر المورّد أو يصبح الربح تحته.
   */
  marginPercent?: number | null;
};

export type FollowContext = {
  /** كم وحدة من كل عملة في الدولار. */
  rates: ReadonlyMap<string, number>;
  /** خطوة تقريب كل عملة. */
  steps: ReadonlyMap<string, number>;
  minMarginPercent: number;
};

export type FollowAction =
  | 'raise' // غير مجمّد: رُفع سعر البيع ليحفظ الربح
  | 'drop' // انخفض سعر المورّد: تنبيه فقط، لا يُخفَّض سعر البيع
  | 'ok' // لا شيء يُذكر
  | 'stop' // مجمّد والتكلفة بلغت سعر البيع: يتوقف البيع
  | 'resume' // مجمّد وكان متوقفًا والتكلفة نزلت تحت سعر البيع: يعود البيع
  | 'thin' // مجمّد وربحه بين صفر والحد الأدنى: تحذير فقط ويستمر البيع
  | 'locked_rose' // مجمّد وارتفعت التكلفة والربح ما زال كافيًا: تنبيه فقط
  | 'jump_stop'; // غير مجمّد وقفز السعر أكثر من BIG_JUMP ضعفًا: يتوقف البيع وينتظر المالك

/** سبب الرفع: غلاء المورّد، أو سعر الصرف (التكلفة لم تتغيّر لكن سعر البيع بعملة ما صار تحتها)، أو منتج أعادته القاعدة الجديدة، أو تكلفة سابقة مجهولة. */
export type RaiseReason = 'cost' | 'fx' | 'old_rule' | 'unknown_cost' | 'margin';

export type FollowDecision = {
  action: FollowAction;
  cost: number;
  rose: boolean;
  dropped: boolean;
  /** أقل ما يدفعه الزبون بالدولار بعد الخصم قبل القرار. */
  sellUsdBefore: number;
  /** وبعده (يختلف عند raise وحده). */
  sellUsdAfter: number;
  /** الربح بالمئة من التكلفة بعد القرار. */
  marginPercent: number;
  /** عند raise: السعر الأساسي الجديد والأسعار الثابتة التي تغيّرت. */
  sellPrice: number;
  fixed: Array<{ id: string; currencyCode: string; from: number; to: number }>;
  /** النسبة التي ضُربت بها الأسعار (1 = لم تتغيّر). */
  factor: number;
  /** أقصى تكلفة جديدة للشراء التلقائي إن وجب رفعها، وإلا null. */
  newProviderCost: number | null;
  /** المنتج يعود للبيع (رُفع عنه إيقاف قديم أو إيقاف التجميد). */
  reactivate: boolean;
  /** المنتج يتوقف عن البيع (التجميد، أو قفزة السعر الكبيرة). */
  deactivate: boolean;
  /** عند raise: لماذا رُفع السعر. */
  reason: RaiseReason | null;
};

const round2 = (v: number) => Math.round(v * 100) / 100;
const percent = (sell: number, cost: number) => (cost > 0 ? Math.round(((sell - cost) / cost) * 10_000) / 100 : 0);

/** خطوة تقريب عملة: الأوقية وما لا كسور له بوحدة كاملة، وغيرها بالسنت ما لم يحدّد المالك خطوة. */
export function stepFor(code: string, steps: ReadonlyMap<string, number>): number {
  const s = steps.get(code);
  const step = s && s > 0 ? s : 0.01;
  return code === 'MRU' ? Math.max(step, 1) : step;
}

/** أقل ما يدفعه الزبون بالدولار بعد الخصم، في كل عملات البيع (عملة بلا سعر صرف لا تُحسب). */
export function lowestSellUsd(
  p: Pick<FollowProduct, 'sellPrice' | 'discountPercent' | 'fixed'>,
  rates: ReadonlyMap<string, number>,
): number {
  const sells = [afterDiscount(p.sellPrice, p.discountPercent)];
  for (const f of p.fixed) {
    const rate = rates.get(f.currencyCode);
    if (rate && rate > 0) sells.push(afterDiscount(f.sellPrice, p.discountPercent) / rate);
  }
  return round2(Math.min(...sells));
}

/**
 * يضرب كل أسعار البيع في `factor` مقرّبةً لأعلى (الدولار بالسنت، الأوقية بوحدة كاملة)، ولا يخفض سعرًا.
 * الخصم نسبة من السعر، فضرب السعر قبل الخصم يضرب ما بعده بالنسبة نفسها.
 */
export function scalePrices(
  p: Pick<FollowProduct, 'sellPrice' | 'fixed'>,
  factor: number,
  steps: ReadonlyMap<string, number>,
) {
  const sellPrice = Math.max(p.sellPrice, ceilCents(p.sellPrice * factor));
  const fixed: Array<{ id: string; currencyCode: string; from: number; to: number }> = [];
  // كل سعر ثابت، ومنه الثابت بالدولار: المتجر يفضّله عند البيع، فتركه يبقيه تحت التكلفة
  for (const f of p.fixed) {
    const to = Math.max(f.sellPrice, round6(ceilTo(f.sellPrice * factor, stepFor(f.currencyCode, steps))));
    if (to > f.sellPrice) fixed.push({ id: f.id, currencyCode: f.currencyCode, from: f.sellPrice, to });
  }
  return { sellPrice, fixed };
}

/**
 * يرفع كل سعر بيع إلى أن يبلغ بعد الخصم `targetUsd` بسعر الصرف الحالي، ولا يمسّ ما فوقه ولا يخفض سعرًا.
 * يُستعمل حين لم يرتفع سعر المورّد (سعر الصرف، أو منتج أعادته القاعدة الجديدة): لا داعي لرفع ما يربح أصلًا.
 */
export function floorPrices(
  p: Pick<FollowProduct, 'sellPrice' | 'discountPercent' | 'fixed'>,
  targetUsd: number,
  rates: ReadonlyMap<string, number>,
  steps: ReadonlyMap<string, number>,
) {
  const keep = 1 - (p.discountPercent && p.discountPercent > 0 ? p.discountPercent : 0) / 100;
  const sellPrice = Math.max(p.sellPrice, ceilCents(targetUsd / keep));
  const fixed: Array<{ id: string; currencyCode: string; from: number; to: number }> = [];
  for (const f of p.fixed) {
    const rate = rates.get(f.currencyCode);
    if (!rate || rate <= 0) continue;
    const to = Math.max(f.sellPrice, round6(ceilTo((targetUsd * rate) / keep, stepFor(f.currencyCode, steps))));
    if (to > f.sellPrice) fixed.push({ id: f.id, currencyCode: f.currencyCode, from: f.sellPrice, to });
  }
  return { sellPrice, fixed };
}

/** ceilTo بخطوة كسرية قد يترك ضجيجًا عشريًا (0.1 × 3). */
const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** الربح المستهدف بالمئة عند الرفع. */
export function targetMargin(prevMarginPercent: number | null, minMarginPercent: number): number {
  if (prevMarginPercent !== null && prevMarginPercent >= minMarginPercent) return prevMarginPercent;
  return Math.max(prevMarginPercent ?? 0, FLOOR_MARGIN_PERCENT, minMarginPercent);
}

/** قرار منتج واحد صار سعر مورّده `cost` (بالدولار). */
export function followDecision(p: FollowProduct, cost: number, ctx: FollowContext): FollowDecision {
  const sellUsdBefore = lowestSellUsd(p, ctx.rates);
  const rose = p.lastCost !== null && cost > p.lastCost + PRICE_EPS;
  const dropped = p.lastCost !== null && cost < p.lastCost - PRICE_EPS;
  const base = {
    cost, rose, dropped, sellUsdBefore, sellUsdAfter: sellUsdBefore, marginPercent: percent(sellUsdBefore, cost),
    sellPrice: p.sellPrice, fixed: [] as FollowDecision['fixed'], factor: 1, reactivate: false, deactivate: false,
    reason: null as RaiseReason | null,
  };
  /** أقصى تكلفة للشراء التلقائي: تُرفع ولا تُخفض، ودائمًا تحت سعر البيع (maxCost). */
  const limit = (sellUsd: number) => {
    const next = maxCost(cost, sellUsd);
    return next > p.providerCost + PRICE_EPS ? next : null;
  };

  if (p.locked) {
    // التجميد: سعر البيع لا يُلمس؛ البيع يتوقف عند بلوغ التكلفة سعرَ البيع
    if (cost >= sellUsdBefore) {
      return { ...base, action: 'stop', newProviderCost: null, deactivate: !p.lockedStop };
    }
    const newProviderCost = limit(sellUsdBefore);
    if (p.lockedStop) return { ...base, action: 'resume', newProviderCost, reactivate: true };
    if (base.marginPercent < ctx.minMarginPercent) return { ...base, action: 'thin', newProviderCost };
    if (dropped) return { ...base, action: 'drop', newProviderCost };
    if (rose) return { ...base, action: 'locked_rose', newProviderCost };
    return { ...base, action: 'ok', newProviderCost };
  }

  // غير مجمّد. قفزة كبيرة جدًا: لا يُرفع السعر آليًا، يتوقف البيع حتى يقرّر المالك
  const jumped = (p.lastCost !== null && p.lastCost > 0 && cost > p.lastCost * BIG_JUMP) || (sellUsdBefore > 0 && cost > sellUsdBefore * BIG_JUMP);
  if (jumped) return { ...base, action: 'jump_stop', newProviderCost: null, deactivate: true };

  // منتج أوقفته قاعدة قديمة (autoFrozen، أو إيقاف التجميد ثم فكّه المالك) يعود الآن.
  const reactivate = p.oldFreeze || p.lockedStop;
  const lossNow = cost >= sellUsdBefore;
  const unknownAndThin = p.lastCost === null && base.marginPercent < ctx.minMarginPercent;
  const override = p.marginPercent ?? null;
  // ربح المنتج تحت الهامش الذي حدّده المالك (بعد سعر الصرف أو تغيّر سابق): يُرفع إليه
  const belowOverride = override !== null && base.marginPercent < override - 0.01;
  if ((rose || reactivate || lossNow || unknownAndThin || belowOverride) && sellUsdBefore > 0) {
    const prevMargin = p.lastCost !== null && p.lastCost > 0 ? percent(sellUsdBefore, p.lastCost) : null;
    const m = override ?? targetMargin(prevMargin, ctx.minMarginPercent);
    const targetUsd = cost * (1 + m / 100);
    const factor = targetUsd / sellUsdBefore;
    if (factor > 1 + 1e-9) {
      // غلاء المورّد: كل الأسعار بالنسبة نفسها. غير ذلك: يُرفع ما تحت الحد وحده
      const reason: RaiseReason = rose ? 'cost' : reactivate ? 'old_rule' : p.lastCost === null ? 'unknown_cost' : belowOverride ? 'margin' : 'fx';
      const next = rose ? scalePrices(p, factor, ctx.steps) : floorPrices(p, targetUsd, ctx.rates, ctx.steps);
      const sellUsdAfter = lowestSellUsd({ ...p, sellPrice: next.sellPrice, fixed: applyFixed(p.fixed, next.fixed) }, ctx.rates);
      return {
        ...base, action: 'raise', sellPrice: next.sellPrice, fixed: next.fixed, factor: Math.round(factor * 1e6) / 1e6,
        sellUsdAfter, marginPercent: percent(sellUsdAfter, cost), newProviderCost: limit(sellUsdAfter), reactivate, reason,
      };
    }
  }
  return { ...base, action: dropped ? 'drop' : 'ok', newProviderCost: limit(sellUsdBefore), reactivate };
}

/**
 * منتج له أكثر من مورّد مفعّل: المحرّك يشتري من الأرخص لحظة الطلب، فالتكلفة التي يتبعها سعر البيع
 * (الرفع والتجميد والإيقاف والتنبيهات) هي أرخص سعر معروف بين الروابط، لا سعر الرابط المفحوص وحده.
 * أما حدّ شراء الرابط المفحوص (providerCost) فيتبع سعره هو، ليبقى الشراء منه ممكنًا احتياطًا.
 * `ownCost` سعر الرابط المفحوص الآن، و`otherCost` أرخص سعر حالي مؤكَّد لرابط آخر (null = لا يوجد).
 * بلا رابط أرخص فالقرار هو followDecision نفسه حرفيًا.
 */
export function followCheapest(p: FollowProduct, ownCost: number, otherCost: number | null, ctx: FollowContext): FollowDecision {
  if (otherCost === null || !(otherCost > 0) || otherCost >= ownCost - PRICE_EPS) return followDecision(p, ownCost, ctx);
  const d = followDecision(p, otherCost, ctx);
  // الإيقاف والقفزة لا يرفعان الحدّ (كالقاعدة)، ولا يُرفع لسعر يبلغ سعر البيع: الشراء منه خسارة
  let newProviderCost: number | null = null;
  if (d.action !== 'stop' && d.action !== 'jump_stop' && ownCost < d.sellUsdAfter) {
    const next = maxCost(ownCost, d.sellUsdAfter);
    newProviderCost = next > p.providerCost + PRICE_EPS ? next : null;
  }
  return { ...d, newProviderCost };
}

/** الأسعار الثابتة بعد تطبيق التغييرات. */
export function applyFixed(fixed: FixedPrice[], changes: FollowDecision['fixed']): FixedPrice[] {
  const to = new Map(changes.map((c) => [c.id, c.to]));
  return fixed.map((f) => (to.has(f.id) ? { ...f, sellPrice: to.get(f.id)! } : f));
}

/** علامة التجميد كما تُحفظ في metadata.priceLocked. */
export type PriceLock = { at: string; by: string | null };

export function priceLockOf(metadata: unknown): PriceLock | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const v = (metadata as Record<string, unknown>).priceLocked;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as PriceLock) : null;
}

export function hasMetaKey(metadata: unknown, key: string): boolean {
  return !!metadata && typeof metadata === 'object' && !Array.isArray(metadata) && (metadata as Record<string, unknown>)[key] != null;
}

/** «12.50$» */
export const usd = (v: number) => `${v.toFixed(2)}$`;

/** سعر الأوقية قبل وبعد لرسالة المالك: الثابت إن وُجد، وإلا المحسوب بسعر الصرف (مقرّبًا لأعلى). */
export function mruBeforeAfter(
  p: Pick<FollowProduct, 'sellPrice' | 'fixed'>,
  d: Pick<FollowDecision, 'sellPrice' | 'fixed'>,
  rates: ReadonlyMap<string, number>,
): { from: number; to: number } | null {
  const fixed = p.fixed.find((f) => f.currencyCode === 'MRU');
  if (fixed) return { from: fixed.sellPrice, to: d.fixed.find((c) => c.id === fixed.id)?.to ?? fixed.sellPrice };
  const rate = rates.get('MRU');
  if (!rate) return null;
  return { from: Math.ceil(round6(p.sellPrice * rate)), to: Math.ceil(round6(d.sellPrice * rate)) };
}

// ─── هامش الربح لكل منتج (طلب المالك، 19 ديسمبر 2026) ───

/** مفتاح الهامش في metadata المنتج. */
export const MARGIN_KEY = 'marginPercent';
/** الهامش الافتراضي للمنتجات المستوردة. */
export const DEFAULT_MARGIN_PERCENT = FLOOR_MARGIN_PERCENT;
/** حدود الهامش الذي يقبله المالك: فوق الصفر (لا بيع بالتكلفة) وبحدّ معقول. */
export const MARGIN_MIN = 1;
export const MARGIN_MAX = 500;

/** الهامش الذي حدّده المالك لهذا المنتج، أو null. */
export function marginOf(metadata: unknown): number | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const v = Number((metadata as Record<string, unknown>)[MARGIN_KEY]);
  return Number.isFinite(v) && v >= MARGIN_MIN && v <= MARGIN_MAX ? v : null;
}

/**
 * أسعار المنتج بهامش المالك: ما يدفعه الزبون بعد الخصم = التكلفة × (1 + الهامش)، مقرّبًا لأعلى (الدولار بالسنت،
 * الأوقية بوحدة كاملة)، في السعر الأساسي وكل سعر ثابت بعملة أخرى. قد يرفع السعر أو يخفضه، ولا ينزل أبدًا تحت
 * التكلفة (الهامش ≥ 1%).
 */
export function marginPrices(
  p: Pick<FollowProduct, 'discountPercent' | 'fixed'>,
  cost: number,
  marginPercent: number,
  rates: ReadonlyMap<string, number>,
  steps: ReadonlyMap<string, number>,
) {
  const keep = 1 - (p.discountPercent && p.discountPercent > 0 ? p.discountPercent : 0) / 100;
  const targetUsd = cost * (1 + marginPercent / 100);
  const sellPrice = ceilCents(targetUsd / keep);
  const fixed: Array<{ id: string; currencyCode: string; from: number; to: number }> = [];
  for (const f of p.fixed) {
    const rate = rates.get(f.currencyCode);
    if (!rate || rate <= 0) continue;
    const to = round6(ceilTo((targetUsd * rate) / keep, stepFor(f.currencyCode, steps)));
    if (to !== f.sellPrice) fixed.push({ id: f.id, currencyCode: f.currencyCode, from: f.sellPrice, to });
  }
  return { sellPrice, fixed };
}
