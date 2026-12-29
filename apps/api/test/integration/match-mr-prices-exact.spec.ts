/** هجرة مطابقة أرخص متجر: السعر نفسه منتهيًا بـ0 أو 5، رفعًا أو خفضًا، ولا بيع تحت التكلفة. */
import { readFileSync } from 'fs';
import { join } from 'path';
import { ConfigService } from '@nestjs/config';
import { DeliveryMode, PrismaClient, ProductType } from '@prisma/client';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { PricingService } from '../../src/modules/catalog/pricing.service';

const SQL = readFileSync(join(__dirname, '../../prisma/migrations/20261229050000_match_mr_prices_exact/migration.sql'), 'utf8');
const RATE = 39.8;

describe('هجرة مطابقة أرخص متجر', () => {
  const prisma = new PrismaClient();
  let categoryId: string;

  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    for (const code of ['USD', 'MRU']) {
      await prisma.currency.upsert({ where: { code }, create: { code, nameAr: code, nameEn: code, symbol: code }, update: {} });
    }
    await prisma.fxRate.create({ data: { baseCurrency: 'USD', quoteCurrency: 'MRU', rate: RATE, effectiveAt: new Date(Date.now() - 1000) } });
    categoryId = (await prisma.category.create({ data: { slug: 'games', nameAr: 'الألعاب', nameEn: 'Games' } })).id;
  });

  async function product(sku: string, sellMru: number, costMru: number, extra: Record<string, unknown> = {}) {
    await prisma.product.create({
      data: {
        sku, nameAr: sku, nameEn: sku, type: ProductType.GAME_TOPUP, delivery: DeliveryMode.MANUAL,
        sellPrice: Number((sellMru / RATE).toFixed(4)), costPrice: Number((costMru / RATE).toFixed(4)), currency: 'USD', categoryId, ...extra,
      },
    });
  }
  /** ما يراه الزبون، بحساب المتجر نفسه. */
  async function shown(sku: string) {
    const pricing = new PricingService(prisma as unknown as PrismaService, { get: () => 'USD' } as unknown as ConfigService);
    const p = await prisma.product.findUniqueOrThrow({ where: { sku }, include: { prices: true } });
    return (await pricing.priceLoadedProduct(p, 'MRU')).amount.toNumber();
  }

  it('يطابق أرخص متجر رفعًا وخفضًا، ويقف عند التكلفة', async () => {
    await product('BF-TU-BC21987F2D', 1111, 1058); // منافس 1110
    await product('BF-TU-DA58A5B6EA', 226, 215); // منافس 232: يُرفع إلى 235
    await product('BF-TU-F4E1B4A745', 47, 43); // منافس 47: يُقرّب إلى 50
    await product('BF-TU-820A72B84F', 4465, 4300); // منافس 4291: التكلفة تمنع
    await product('FF-MENA-341', 145, 130); // منافس 170
    await product('BF-TU-CC02C58280', 2220, 2100, { metadata: { priceLocked: { at: 'x', by: null } } });

    await prisma.$executeRawUnsafe(SQL);
    await prisma.$executeRawUnsafe(SQL);

    const c = await prisma.currency.findUniqueOrThrow({ where: { code: 'MRU' } });
    expect([Number(c.roundingStep), c.roundingMode]).toEqual([5, 'UP']);
    expect(await shown('BF-TU-BC21987F2D')).toBe(1110);
    expect(await shown('BF-TU-DA58A5B6EA')).toBe(235);
    expect(await shown('BF-TU-F4E1B4A745')).toBe(50);
    expect(await shown('BF-TU-820A72B84F')).toBe(4345);
    expect(await shown('FF-MENA-341')).toBe(170);
    expect(await shown('BF-TU-CC02C58280')).toBe(2220);
    expect(await prisma.auditLog.count({ where: { action: 'catalog.match_mr_exact' } })).toBe(5);
  });
});
