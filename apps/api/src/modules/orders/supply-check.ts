import { DeliveryMode, Prisma } from '@prisma/client';

/**
 * فحص «هل يبيعه مورّد الآن بأقل مما سيدفعه الزبون؟» قبل قبول الطلب. يُعرَّف هنا ويُنفَّذ في وحدة
 * المورّدين (SupplyFeasibilityService) فلا تستورد وحدة الطلبات وحدة المورّدين (التي تستوردها).
 */
export const SUPPLY_CHECK = Symbol('SUPPLY_CHECK');

export interface SupplyLine {
  productId: string;
  productNameAr: string;
  delivery: DeliveryMode;
  quantity: number;
  /** سعر القطعة بعملة العرض بعد خصم المنتج (قبل الكوبون). */
  unitPrice: Prisma.Decimal;
}

export interface SupplyContext {
  /** وحدات عملة العرض لكل دولار. */
  fxRate: Prisma.Decimal;
  subtotal: Prisma.Decimal;
  /** خصم الكوبون على العرض كله، يوزَّع على السطور بنسبة أسعارها. */
  discount: Prisma.Decimal;
}

export interface SupplyCheck {
  /** يرمي BadRequestException (NO_SUPPLIER_AT_PRICE) إن أجاب كل مورّد جوابًا نهائيًا بأنه لا يبيعه بهذا السعر. */
  assertFeasible(lines: SupplyLine[], ctx: SupplyContext): Promise<void>;
}
