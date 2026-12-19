import { Prisma } from '@prisma/client';

import { RoundingRules } from './pricing.service';

/**
 * سعر الجملة للمندوبين — حساب خالص بلا قاعدة بيانات، لكل قطعة وبعملة الأساس (USD).
 *
 * - الأرضية: التكلفة المخطّطة (providerCost لرابط المورّد المختار، وهي ≥ التكلفة الحقيقية) × (1 + الحد الأدنى)،
 *   ولا تقلّ عن التكلفة + سنت واحد، فيبقى حدّ الشراء في المحرّك (purchaseCap = سعر القطعة ÷ الصرف − سنت)
 *   مساويًا لتكلفة الرابط ولا يمنع الشراء.
 * - الهدف: سعر التكلفة في الكتالوج × (1 + هامش المندوب).
 * - سعر الجملة = الأكبر منهما، يُحوَّل إلى عملة الطلب ويُقرَّب إلى الأعلى بقواعد تلك العملة
 *   (الأوقية أعداد صحيحة)، ولا يتجاوز سعر الزبون أبدًا.
 * - يبقى سعر الزبون إن كانت التكلفة مجهولة أو صفرًا، أو كان سعر الزبون لا يزيد على الأرضية.
 */

/** الإعداد العام agents.wholesale؛ مطفأ افتراضيًا حتى يشغّله المالك. */
export interface WholesaleSettings {
  enabled: boolean;
  /** هامش سعر الجملة فوق التكلفة (بالمئة). */
  marginPercent: number;
  /** أقل هامش مسموح فوق تكلفة المورّد (بالمئة)؛ لا يُباع تحته أبدًا. */
  minMarginPercent: number;
}

export const WHOLESALE_KEY = 'agents.wholesale';

export const WHOLESALE_DEFAULTS: WholesaleSettings = { enabled: false, marginPercent: 5, minMarginPercent: 1 };

/** أقل فرق بين سعر القطعة وتكلفتها بعملة الأساس: هامش البيع نفسه الذي يحرس به المحرّك الشراء. */
const MIN_STEP_BASE = new Prisma.Decimal('0.01');

/** يقرأ قيمة الإعداد المخزّنة بأمان: أي قيمة ناقصة أو غريبة تعود للافتراضي. */
export function readWholesale(raw: unknown): WholesaleSettings {
  const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const num = (x: unknown, fallback: number) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 100 ? x : fallback);
  const minMarginPercent = num(v.minMarginPercent, WHOLESALE_DEFAULTS.minMarginPercent);
  return {
    enabled: v.enabled === true,
    marginPercent: Math.max(num(v.marginPercent, WHOLESALE_DEFAULTS.marginPercent), minMarginPercent),
    minMarginPercent,
  };
}

export interface WholesaleInput {
  /** سعر الزبون للقطعة بعملة الطلب (بعد خصم المنتج إن وُجد). */
  retailAmount: Prisma.Decimal;
  /** التكلفة المخطّطة بعملة الأساس: providerCost لرابط المورّد المختار، وإلا costPrice. */
  unitCostBase: Prisma.Decimal;
  /** سعر التكلفة المرجعي في الكتالوج بعملة الأساس (قد يكون صفرًا). */
  costPrice: Prisma.Decimal | null;
  /** هامش المندوب (بالمئة). */
  marginPercent: Prisma.Decimal.Value;
  /** الحد الأدنى للهامش (بالمئة). */
  minMarginPercent: Prisma.Decimal.Value;
  /** وحدات عملة الطلب لكل وحدة أساس، شاملًا هامش الصرف إن وُجد. */
  rate: Prisma.Decimal;
  currency: RoundingRules;
}

export interface WholesaleResult {
  /** سعر القطعة الذي يدفعه المندوب بعملة الطلب. */
  amount: Prisma.Decimal;
  /** true إن طُبّق سعر الجملة فعلًا (أقل من سعر الزبون). */
  applied: boolean;
}

/** تقريب إلى الأعلى بعدد خانات العملة ثم بخطوتها (MRU: أوقية كاملة)، فلا ينزل تحت الأرضية أبدًا. */
export function roundUp(value: Prisma.Decimal, rules: RoundingRules): Prisma.Decimal {
  let out = value.toDecimalPlaces(rules.decimals, Prisma.Decimal.ROUND_UP);
  const step = rules.roundingStep;
  if (step && step.gt(0)) out = out.div(step).toDecimalPlaces(0, Prisma.Decimal.ROUND_UP).mul(step);
  return out;
}

export function wholesaleUnitPrice(input: WholesaleInput): WholesaleResult {
  const retail = { amount: input.retailAmount, applied: false };
  const cost = input.unitCostBase;
  if (!cost || !cost.gt(0) || !input.rate.gt(0)) return retail;

  const hundred = new Prisma.Decimal(100);
  const minFactor = new Prisma.Decimal(1).plus(new Prisma.Decimal(input.minMarginPercent).div(hundred));
  const floorBase = Prisma.Decimal.max(cost.mul(minFactor), cost.plus(MIN_STEP_BASE));

  const reference = input.costPrice && input.costPrice.gt(0) ? input.costPrice : cost;
  const marginFactor = new Prisma.Decimal(1).plus(new Prisma.Decimal(input.marginPercent).div(hundred));
  const targetBase = reference.mul(marginFactor);

  const floor = roundUp(floorBase.mul(input.rate), input.currency);
  // سعر الزبون لا يزيد على الأرضية: لا مجال لسعر جملة، يبقى سعر الزبون
  if (input.retailAmount.lte(floor)) return retail;

  const wholesale = roundUp(Prisma.Decimal.max(targetBase, floorBase).mul(input.rate), input.currency);
  if (wholesale.gte(input.retailAmount)) return retail;
  return { amount: wholesale, applied: true };
}
