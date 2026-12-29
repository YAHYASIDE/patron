/** هجرة مجاراة أسعار السوق: تخفض إلى ما دون أرخص منافس بأوقية، ولا تنزل تحت التكلفة، ولا ترفع. */
import { readFileSync } from 'fs';
import { join } from 'path';
import { DeliveryMode, PrismaClient, ProductType } from '@prisma/client';

const SQL = readFileSync(join(__dirname, '../../prisma/migrations/20261229030000_match_mr_prices/migration.sql'), 'utf8');
const RATE = 39.8;

describe('هجرة مجاراة أسعار السوق', () => {
  const prisma = new PrismaClient();
  let categoryId: string;
  let providerId: string;

  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    for (const code of ['USD', 'MRU']) {
      await prisma.currency.upsert({ where: { code }, create: { code, nameAr: code, nameEn: code, symbol: code }, update: {} });
    }
    await prisma.fxRate.create({ data: { baseCurrency: 'USD', quoteCurrency: 'MRU', rate: RATE, effectiveAt: new Date(Date.now() - 1000) } });
    categoryId = (await prisma.category.create({ data: { slug: 'games', nameAr: 'الألعاب', nameEn: 'Games' } })).id;
    providerId = (await prisma.provider.create({ data: { code: 'bulkepin', name: 'bulkepin', baseUrl: 'https://example.test', apiKeyEnc: 'x' } })).id;
  });

  /** منتج سعره وتكلفته بالأوقية، محفوظان بالدولار كما في المتجر. */
  async function product(sku: string, sellMru: number, costMru: number, extra: Record<string, unknown> = {}, linked = true) {
    const cost = Number((costMru / RATE).toFixed(4));
    await prisma.product.create({
      data: {
        sku, nameAr: sku, nameEn: sku, type: ProductType.GAME_TOPUP, delivery: DeliveryMode.AUTO_PROVIDER,
        sellPrice: Number((sellMru / RATE).toFixed(4)), costPrice: cost, currency: 'USD', categoryId, ...extra,
        ...(linked ? { providers: { create: [{ providerId, providerSku: sku, providerCost: cost }] } } : {}),
      },
    });
  }
  const mru = async (sku: string) => Math.round(Number((await prisma.product.findUniqueOrThrow({ where: { sku } })).sellPrice) * RATE);

  it('ينزل إلى ما دون المنافس بأوقية، ويقف عند التكلفة + 5%، ولا يرفع', async () => {
    await product('BF-TU-BC21987F2D', 1130, 1027); // منافس 1110
    await product('BF-TU-820A72B84F', 4542, 4129); // منافس 4291: الأرضية 4336
    await product('BF-TU-F4E1B4A745', 40, 30); // أرخص من المنافس أصلًا

    await prisma.$executeRawUnsafe(SQL);
    await prisma.$executeRawUnsafe(SQL);

    expect(await mru('BF-TU-BC21987F2D')).toBe(1109);
    expect(await mru('BF-TU-820A72B84F')).toBe(4336);
    expect(await mru('BF-TU-F4E1B4A745')).toBe(40);
    expect(await prisma.auditLog.count({ where: { action: 'catalog.match_mr_prices' } })).toBe(2);
  });

  it('لا يمسّ السعر المجمَّد ولا المخفَّض ولا ما ليس له مورّد', async () => {
    await product('BF-TU-BC21987F2D', 1130, 1000, { metadata: { priceLocked: { at: 'x', by: null } } });
    await product('BF-TU-CC02C58280', 2257, 2000, { discountPercent: 1 });
    await product('BF-TU-F4E1B4A745', 60, 30, {}, false);

    await prisma.$executeRawUnsafe(SQL);

    expect(await mru('BF-TU-BC21987F2D')).toBe(1130);
    expect(await mru('BF-TU-CC02C58280')).toBe(2257);
    expect(await mru('BF-TU-F4E1B4A745')).toBe(60);
    expect(await prisma.systemSetting.findUnique({ where: { key: 'catalog.match_mr_prices.v1' } })).toBeNull();
  });
});
