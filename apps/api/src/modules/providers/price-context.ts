/**
 * أسعار الصرف وخطوات التقريب التي تحتاجها قاعدة متابعة سعر المورّد (price-follow.ts)، من قاعدة البيانات.
 * سعر الصرف: آخر سعر فعّال من الدولار إلى العملة (جدول fx_rates)، كما يسعّر المتجر.
 */
import type { PrismaClient } from '@prisma/client';

type Db = Pick<PrismaClient, 'fxRate' | 'currency'>;

/** كم وحدة من كل عملة في الدولار الآن. */
export async function usdRatesOf(prisma: Db, codes: string[]) {
  const now = new Date();
  const rates = new Map<string, number>([['USD', 1]]);
  const wanted = [...new Set(codes)].filter((c) => c !== 'USD');
  if (!wanted.length) return rates;
  const rows = await prisma.fxRate.findMany({
    where: {
      baseCurrency: 'USD', quoteCurrency: { in: wanted }, isActive: true, effectiveAt: { lte: now },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: { effectiveAt: 'desc' },
  });
  for (const r of rows) if (!rates.has(r.quoteCurrency) && r.rate.gt(0)) rates.set(r.quoteCurrency, Number(r.rate));
  return rates;
}

/** خطوة تقريب كل عملة (roundingStep، وإلا أصغر كسورها). */
export async function currencyStepsOf(prisma: Db, codes: string[]) {
  const wanted = [...new Set(codes)];
  const rows = wanted.length ? await prisma.currency.findMany({ where: { code: { in: wanted } } }) : [];
  return new Map(rows.map((c) => [c.code, c.roundingStep?.gt(0) ? Number(c.roundingStep) : 10 ** -c.decimals]));
}
