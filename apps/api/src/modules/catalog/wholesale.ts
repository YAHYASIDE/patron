import { Prisma } from '@prisma/client';

import { RoundingRules } from './pricing.service';

/**
 * سعر الجملة للمندوبين — حساب خالص بلا قاعدة بيانات، لكل قطعة وبعملة الأساس (USD).
 *
 * - التكلفة: أعلى providerCost بين كل روابط المورّدين النشطة للمنتج (لا الرابط المخطّط وحده)، لأن المحرّك قد
 *   ينتقل إلى رابط أغلى؛ وبلا روابط: سعر التكلفة في الكتالوج.
 * - الأرضية: التكلفة × (1 + الحد الأدنى)، ولا تقلّ عن التكلفة + سنت واحد. فحدّ الشراء الخاص بطلبات الجملة في
 *   المحرّك (purchaseCap: سعر القطعة ÷ (الصرف × هامش الصرف) ÷ (1 + الحد الأدنى)) لا يقلّ عن أي رابط نشط.
 * - الهدف: التكلفة نفسها × (1 + هامش المندوب)، فالهامش فوق أغلى ما قد ندفعه فعلًا.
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
  /** أعلى تكلفة ممكنة بعملة الأساس: أعلى providerCost بين الروابط النشطة، وإلا costPrice (wholesaleCostBase). */
  unitCostBase: Prisma.Decimal;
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

  const marginFactor = new Prisma.Decimal(1).plus(new Prisma.Decimal(input.marginPercent).div(hundred));
  const targetBase = cost.mul(marginFactor);

  const floor = roundUp(floorBase.mul(input.rate), input.currency);
  // سعر الزبون لا يزيد على الأرضية: لا مجال لسعر جملة، يبقى سعر الزبون
  if (input.retailAmount.lte(floor)) return retail;

  const wholesale = roundUp(Prisma.Decimal.max(targetBase, floorBase).mul(input.rate), input.currency);
  if (wholesale.gte(input.retailAmount)) return retail;
  return { amount: wholesale, applied: true };
}

/**
 * التكلفة التي يُبنى عليها سعر الجملة: أعلى providerCost بين روابط المورّدين النشطة (رابط نشط ومورّد نشط، سليمًا
 * كان أو لا، فقد يعود سليمًا ويختاره المحرّك)؛ fallback (costPrice) يُمرَّر فقط حين لا روابط.
 */
export function wholesaleCostBase(activeLinkCosts: Prisma.Decimal[], fallback: Prisma.Decimal | null): Prisma.Decimal {
  const candidates = [...activeLinkCosts, ...(fallback ? [fallback] : [])];
  return candidates.length ? Prisma.Decimal.max(...candidates) : new Prisma.Decimal(0);
}

/** شرط روابط المورّدين التي قد يشتري منها المحرّك (لتكلفة الجملة). */
export const ACTIVE_LINKS_WHERE = { isActive: true, provider: { isActive: true } } as const;
