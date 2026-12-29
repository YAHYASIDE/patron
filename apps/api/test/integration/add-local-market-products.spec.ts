/** هجرة منتجات السوق المحلي: تعيد بطاقات ببجي المخفية، وتضيف مقادير فري فاير المركّبة، ولا تكرر. */
import { readFileSync } from 'fs';
import { join } from 'path';
import { DeliveryMode, PrismaClient, ProductType } from '@prisma/client';
import { isAvailable, NO_SOURCES } from '../../src/modules/catalog/availability';

const SQL = readFileSync(join(__dirname, '../../prisma/migrations/20261229040000_add_local_market_products/migration.sql'), 'utf8');
const SELF = readFileSync(join(__dirname, '../../prisma/migrations/20261229060000_ff_bundles_self_delivery/migration.sql'), 'utf8');
const RATE = 39.8;

describe('هجرة منتجات السوق المحلي', () => {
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
    providerId = (await prisma.provider.create({ data: { code: 'gamesdrop', name: 'gamesdrop', baseUrl: 'https://example.test', apiKeyEnc: 'x' } })).id;
  });

  const usd = (mru: number) => Number((mru / RATE).toFixed(4));
  async function product(sku: string, sellMru: number, costMru: number, extra: Record<string, unknown> = {}) {
    await prisma.product.create({
      data: {
        sku, nameAr: 'ببجي', nameEn: 'PUBG Mobile 60 UC', type: ProductType.GAME_TOPUP, delivery: DeliveryMode.AUTO_PROVIDER,
        sellPrice: usd(sellMru), costPrice: usd(costMru), currency: 'USD', categoryId, ...extra,
        providers: { create: [{ providerId, providerSku: sku, providerCost: usd(costMru) }] },
      },
    });
  }
  const read = (sku: string) => prisma.product.findUniqueOrThrow({ where: { sku } });
  const mru = async (sku: string) => Math.round(Number((await read(sku)).sellPrice) * RATE);

  it('يعيد البطاقة المخفية باسم واضح، ويترك ما لم يُخفه التوحيد', async () => {
    await product('GD-43', 1171, 1064, { isActive: false, metadata: { ownerHidden: true } });
    await product('GD-44', 2342, 2000, { isActive: false }); // مطفأ دون علامة الإخفاء

    await prisma.$executeRawUnsafe(SQL);
    await prisma.$executeRawUnsafe(SQL);

    const card = await read('GD-43');
    expect(card.isActive).toBe(true);
    expect(card.nameAr).toBe('ببجي — بطاقة كود');
    expect(card.metadata).not.toHaveProperty('ownerHidden');
    expect(await mru('GD-43')).toBe(1171);
    expect((await read('GD-44')).isActive).toBe(false);
  });

  it('يضيف مقدار فري فاير من باقتين بمجموع السعر والتكلفة، يدويًا', async () => {
    const game = await prisma.game.create({ data: { slug: 'free-fire', nameAr: 'فري فاير', nameEn: 'Free Fire', categoryId } });
    await product('TOP-FF-100', 53, 50, { gameId: game.id });
    await product('BF-TU-F4E1B4A745', 47, 43);
    await product('BF-TU-D1B9CF6896', 94, 87);

    await prisma.$executeRawUnsafe(SQL);
    await prisma.$executeRawUnsafe(SQL);

    const combo = await read('FF-MENA-341');
    expect(combo.delivery).toBe(DeliveryMode.MANUAL);
    expect(combo.gameId).toBe(game.id);
    expect(await mru('FF-MENA-341')).toBe(141);
    expect(Math.round(Number(combo.costPrice) * RATE)).toBe(130);
    expect(await mru('FF-MENA-462')).toBe(188);
    expect(await prisma.product.findUnique({ where: { sku: 'FF-MENA-814' } })).toBeNull();

    // بلا «أسلّمه بنفسي» تظهر غير متوفّرة
    expect(isAvailable(combo, NO_SOURCES)).toBe(false);
    await prisma.$executeRawUnsafe(SELF);
    expect(isAvailable(await read('FF-MENA-341'), NO_SOURCES)).toBe(true);
  });
});
