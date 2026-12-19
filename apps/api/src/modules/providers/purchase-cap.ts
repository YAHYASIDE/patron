import { Prisma } from '@prisma/client';

/** هامش يبقى بين ما دفعه الزبون في القطعة وما يُدفع للمورّد (سنت بعملة الأساس). */
const SALE_MARGIN = new Prisma.Decimal('0.01');

/**
 * أقصى ما يُدفع للمورّد في القطعة: التكلفة المتفق عليها (providerCost بعملة الأساس)، ولا
 * يتجاوز ما دفعه الزبون فعلًا في القطعة — سعرها في الطلب (unitPrice بعملة الطلب) مقسومًا على
 * سعر صرف الطلب (fxRate: وحدات عملة الطلب لكل وحدة أساس) ناقص سنت. فرفع المالك للتكلفة
 * والسعر معًا لاحقًا لا يجعل إعادة محاولة طلب قديم شراءً بخسارة.
 */
export function purchaseCap(
  item: {
    unitPrice: Prisma.Decimal.Value;
    order: {
      fxRate: Prisma.Decimal.Value;
      /** طلب بسعر الجملة: هامش الصرف والحد الأدنى للهامش المجمّدان مع العرض (null لطلب الزبون). */
      fxMarkup?: Prisma.Decimal.Value | null;
      wholesaleMinMarginPercent?: Prisma.Decimal.Value | null;
    };
  },
  providerCost: Prisma.Decimal.Value,
): { maxUnitCost: number; saleCeiling?: number } {
  const cost = new Prisma.Decimal(providerCost);
  const rate = new Prisma.Decimal(item.order.fxRate);
  if (!rate.gt(0)) return { maxUnitCost: cost.toNumber() };
  let ceiling = new Prisma.Decimal(item.unitPrice).div(rate).minus(SALE_MARGIN).toDecimalPlaces(4, Prisma.Decimal.ROUND_DOWN);
  // سعر الجملة: لا يُدفع للمورّد أكثر مما قبضناه (بعد هامش الصرف) ÷ (1 + الحد الأدنى)، فلا يُشترى من رابط أغلى
  // بهامش أقل من الحد الأدنى، ولا بخسارة في عملة يضاف إليها هامش صرف
  const min = item.order.wholesaleMinMarginPercent;
  if (min !== null && min !== undefined) {
    const markup = new Prisma.Decimal(item.order.fxMarkup ?? 1);
    const factor = new Prisma.Decimal(1).plus(new Prisma.Decimal(min).div(100));
    const wholesale = new Prisma.Decimal(item.unitPrice)
      .div(rate.mul(markup.gt(0) ? markup : 1))
      .div(factor)
      .toDecimalPlaces(4, Prisma.Decimal.ROUND_DOWN);
    ceiling = Prisma.Decimal.min(ceiling, wholesale);
  }
  return { maxUnitCost: Prisma.Decimal.min(cost, ceiling).toNumber(), saleCeiling: ceiling.toNumber() };
}
