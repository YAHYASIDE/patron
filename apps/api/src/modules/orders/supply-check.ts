import { DeliveryMode, Prisma } from '@prisma/client';

/**
 * فحص «هل يبيعه مورّد الآن بأقل مما سيدفعه الزبون؟» قبل قبول الطلب. يُعرَّف هنا ويُنفَّذ في وحدة
 * المورّدين (SupplyFeasibilityService) فلا تستورد وحدة الطلبات وحدة المورّدين (التي تستوردها).
 */
export const SUPPLY_CHECK = Symbol('SUPPLY_CHECK');

export interface SupplyLine {
  productId: string;
  strictVoucher?: boolean;
  /** يطابق حد نصف رصيد المورّد في المحرك. */
  trialBalance?: boolean;
  productNameAr: string;
  delivery: DeliveryMode;
  quantity: number;
  /** سعر القطعة بعملة العرض بعد خصم المنتج (قبل الكوبون)، كما يُحفظ في البند ويحرس الشراء. */
  unitPrice: Prisma.Decimal;
}

export interface SupplyContext {
  /** وحدات عملة العرض لكل دولار. */
  fxRate: Prisma.Decimal;
  /** عرض بسعر الجملة: هامش الصرف والحد الأدنى للهامش، لحدّ الشراء نفسه الذي يطبّقه المحرّك (purchaseCap). */
  fxMarkup?: Prisma.Decimal | null;
  wholesaleMinMarginPercent?: Prisma.Decimal | null;
}

/** نتيجة الفحص: أي الأسطر (بترتيبها) تُباع «تسليمًا مؤجَّلًا» لأن لا مورّد رصيده يكفي الآن. */
export interface SupplyVerdict {
  deferred: boolean[];
}

export interface SupplyCheck {
  /**
   * يرمي BadRequestException (NO_SUPPLIER_AT_PRICE) إن أجاب كل مورّد جوابًا نهائيًا بأنه لا يبيعه بهذا السعر، و
   * PRODUCT_UNAVAILABLE إن لم يكفِ رصيد أي مورّد ولم يُقبل التأجيل. يعيد الأسطر المؤجَّلة إن وُجدت (وإلا لا شيء).
   */
  assertFeasible(lines: SupplyLine[], ctx: SupplyContext): Promise<SupplyVerdict | void>;
}

