import { BadRequestException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/** ما يلزم من قاعدة البيانات فقط، ليُستعمل من الطلبات والدفع دون استيراد وحدة الأسواق. */
type MarketReader = Pick<PrismaClient, 'marketCountry'>;

/** الدولة الافتراضية للمتجر حين تكون مفعّلة. */
const HOME = 'MR';

export type ServedMarkets = {
  /** رموز الدول المفعّلة */
  codes: Set<string>;
  /** كل العملات التي يقبلها المتجر من الزبائن */
  currencies: Set<string>;
  /** عملة الدولة الافتراضية: موريتانيا إن كانت مفعّلة، وإلا أول دولة */
  defaultCurrency: string;
};

/**
 * الدول التي فعّلها المالك من «الدول والأسواق» وعملاتها.
 * يعيد null حين لا توجد أي دولة مفعّلة (تثبيت جديد أو بيئة اختبار)،
 * فيبقى السلوك القديم: كل عملة مفعّلة مقبولة.
 */
export async function servedMarkets(prisma: MarketReader): Promise<ServedMarkets | null> {
  const rows = await prisma.marketCountry.findMany({
    where: { enabled: true },
    select: { code: true, currency: true, currencies: true },
    orderBy: { code: 'asc' },
  });
  if (rows.length === 0) return null;
  const home = rows.find((r) => r.code === HOME) ?? rows[0];
  return {
    codes: new Set(rows.map((r) => r.code)),
    currencies: new Set(rows.flatMap((r) => [r.currency, ...r.currencies]).map((c) => c.toUpperCase())),
    defaultCurrency: home.currency.toUpperCase(),
  };
}

/** خطأ واحد لكل مكان يرفض عملة لا تخدمها أي دولة مفعّلة. */
export function currencyNotOffered(currency: string, served: ServedMarkets) {
  return new BadRequestException({
    error: 'CURRENCY_NOT_OFFERED',
    message: `The shop does not take payments in ${currency} at the moment. Pay in ${[...served.currencies].join(', ')}.`,
  });
}
