/** هجرة توحيد باقات ببجي: منتج واحد لكل باقة، بروابط كل المورّدين، ولا حذف. */
import { readFileSync } from 'fs';
import { join } from 'path';
import { DeliveryMode, PrismaClient, ProductType } from '@prisma/client';

const sql = (name: string) => readFileSync(join(__dirname, '../../prisma/migrations', name, 'migration.sql'), 'utf8');
const SQL = sql('20261229000000_unify_pubg_packs');
const SQL2 = sql('20261229010000_unify_pubg_packs_reserve');
const SQL3 = sql('20261229020000_unify_pubg_big_packs');

describe('هجرة توحيد باقات ببجي', () => {
  const prisma = new PrismaClient();
  let categoryId: string;
  const providers: Record<string, string> = {};

  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    await prisma.currency.upsert({ where: { code: 'USD' }, create: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$' }, update: {} });
    categoryId = (await prisma.category.create({ data: { slug: 'games', nameAr: 'الألعاب', nameEn: 'Games' } })).id;
    for (const code of ['gamesdrop', 'bulkepin', 'fazercards']) {
      providers[code] = (await prisma.provider.create({ data: { code, name: code, baseUrl: 'https://example.test', apiKeyEnc: 'x' } })).id;
    }
  });

  async function product(sku: string, sell: number, cost: number, codes: string[], extra: Record<string, unknown> = {}) {
    return prisma.product.create({
      data: {
        sku, nameAr: sku, nameEn: 'PUBG Mobile UC', type: ProductType.GAME_TOPUP, delivery: DeliveryMode.AUTO_PROVIDER,
        sellPrice: sell, costPrice: cost, currency: 'USD', categoryId, ...extra,
        providers: { create: codes.map((c, i) => ({ providerId: providers[c], providerSku: `${sku}:${c}`, providerCost: sell - 0.05, priority: i })) },
      },
    });
  }
  const read = (sku: string) =>
    prisma.product.findUniqueOrThrow({ where: { sku }, include: { providers: { include: { provider: true }, orderBy: { priority: 'asc' } } } });

  it('ينقل الروابط الأرخص إلى المنتج الأساسي ويأخذ سعرها ويخفي المكرر والبطاقة', async () => {
    await product('TOP-PUBG-660', 11.83, 10.75, ['gamesdrop']);
    await product('BF-TU-19FD18A99A', 11.36, 10.32, ['bulkepin', 'fazercards']);
    await product('GD-42', 11.63, 10.5, []);

    await prisma.$executeRawUnsafe(SQL);

    const keep = await read('TOP-PUBG-660');
    expect(Number(keep.sellPrice)).toBe(11.36);
    expect(Number(keep.costPrice)).toBe(10.32);
    expect(keep.maxPerOrder).toBe(1);
    expect(keep.isActive).toBe(true);
    expect(keep.providers.map((l) => l.provider.code)).toEqual(['gamesdrop', 'bulkepin', 'fazercards']);
    expect(keep.providers.every((l) => Number(l.providerCost) < 11.36)).toBe(true);
    for (const sku of ['BF-TU-19FD18A99A', 'GD-42']) {
      const hidden = await read(sku);
      expect(hidden.isActive).toBe(false);
      expect(hidden.metadata).toMatchObject({ ownerHidden: true });
      expect(hidden.deletedAt).toBeNull();
    }
    expect(await prisma.systemSetting.findUnique({ where: { key: 'catalog.pubg_unify.v1' } })).not.toBeNull();
  });

  it('باقة 60 تبقى على سعرها، والتشغيل الثاني لا يغيّر شيئًا', async () => {
    await product('TOP-PUBG-60', 1.26, 1.1, ['gamesdrop']);
    await product('BF-TU-A6BC039280', 1.14, 1.03, ['bulkepin']);
    await prisma.$executeRawUnsafe(SQL);
    await prisma.$executeRawUnsafe(SQL);
    const keep = await read('TOP-PUBG-60');
    expect(Number(keep.sellPrice)).toBe(1.26);
    expect(keep.providers).toHaveLength(2);
    expect(await prisma.auditLog.count({ where: { action: 'catalog.pubg_unify' } })).toBe(1);
  });

  it('لا يمسّ سعرًا جمّده المالك، ولا يغيّر شيئًا حين لا يوجد مكرر', async () => {
    await product('TOP-PUBG-660', 11.83, 10.75, ['gamesdrop'], { metadata: { priceLocked: { at: 'x', by: null } } });
    await product('BF-TU-19FD18A99A', 11.36, 10.32, ['bulkepin']);
    await product('TOP-PUBG-325', 6.06, 5.5, ['gamesdrop']);
    await prisma.$executeRawUnsafe(SQL);
    expect(Number((await read('TOP-PUBG-660')).sellPrice)).toBe(11.83);
    const untouched = await read('TOP-PUBG-325');
    expect(Number(untouched.sellPrice)).toBe(6.06);
    expect(untouched.maxPerOrder).toBe(10);
  });

  it('حالة المتجر الحي: الأساسي مربوط بالمورّدين أنفسهم، فيبقى الأرخص في صفحة ببجي ويُخفى الأغلى', async () => {
    const game = await prisma.game.create({ data: { slug: 'pubg-mobile', nameAr: 'ببجي', nameEn: 'PUBG Mobile', categoryId } });
    const other = await prisma.game.create({ data: { slug: 'bf-reserve', nameAr: 'احتياطي', nameEn: 'Reserve', categoryId } });
    const guide = { after: [] };
    await product('TOP-PUBG-660', 11.83, 10.75, ['gamesdrop', 'bulkepin', 'fazercards'],
      { gameId: game.id, isFeatured: true, sortOrder: 2, imageUrl: '/top.png', metadata: { guide } });
    await product('TOP-PUBG-60', 1.26, 1.1, ['gamesdrop', 'bulkepin'], { gameId: game.id });
    for (const [sku, sell] of [['BF-TU-19FD18A99A', 11.36], ['BF-TU-A6BC039280', 1.14]] as const) {
      await prisma.product.create({
        data: {
          sku, nameAr: 'احتياطي', nameEn: 'PUBG Mobile (Reserve)', type: ProductType.GAME_TOPUP, delivery: DeliveryMode.AUTO_PROVIDER,
          sellPrice: sell, costPrice: sell - 1, currency: 'USD', categoryId, gameId: other.id, maxPerOrder: 1,
        },
      });
      const p = await prisma.product.findUniqueOrThrow({ where: { sku } });
      // مزوّدان آخران لا يملك الأساسي رمزيهما، لكنه مربوط بالمورّد نفسه: لا ينتقل شيء
      await prisma.productProvider.create({ data: { productId: p.id, providerId: providers.bulkepin, providerSku: `${sku}:b`, providerCost: sell - 0.05 } });
    }

    await prisma.$executeRawUnsafe(SQL);
    await prisma.$executeRawUnsafe(SQL2);
    await prisma.$executeRawUnsafe(SQL2);

    const kept = await read('BF-TU-19FD18A99A');
    expect(kept).toMatchObject({ isActive: true, gameId: game.id, nameAr: 'TOP-PUBG-660', imageUrl: '/top.png', isFeatured: true, sortOrder: 2 });
    expect(kept.metadata).toMatchObject({ guide });
    expect(Number(kept.sellPrice)).toBe(11.36);
    expect((await read('TOP-PUBG-660')).isActive).toBe(false);
    expect((await read('TOP-PUBG-660')).metadata).toMatchObject({ ownerHidden: true });
    expect((await read('TOP-PUBG-60')).isActive).toBe(true);
    expect((await read('BF-TU-A6BC039280')).isActive).toBe(false);
  });

  it('لا يُخفى الأساسي إن لم يكن للأرخص رابط يسلّم', async () => {
    await product('TOP-PUBG-660', 11.83, 10.75, ['gamesdrop']);
    await product('BF-TU-19FD18A99A', 11.36, 10.32, []);
    await prisma.$executeRawUnsafe(SQL2);
    expect((await read('TOP-PUBG-660')).isActive).toBe(true);
  });

  it('الباقات الكبيرة: يبقى الأرخص في صفحة ببجي، ويُخفى الأساسي وبطاقة الكود، والمجمَّد لا يُمسّ', async () => {
    const game = await prisma.game.create({ data: { slug: 'pubg-mobile', nameAr: 'ببجي', nameEn: 'PUBG Mobile', categoryId } });
    await product('TOP-PUBG-1800', 30.25, 27.5, ['gamesdrop'], { gameId: game.id });
    await product('BF-TU-BC21987F2D', 28.4, 25.8, ['bulkepin']);
    await product('GD-43', 29.4, 26.7, []);
    await product('TOP-PUBG-3850', 60.5, 55, ['gamesdrop'], { metadata: { priceLocked: { at: 'x', by: null } } });
    await product('BF-TU-CC02C58280', 56.7, 51.5, ['bulkepin']);
    await product('GD-44', 58.8, 53.4, []);

    await prisma.$executeRawUnsafe(SQL3);
    await prisma.$executeRawUnsafe(SQL3);

    const kept = await read('BF-TU-BC21987F2D');
    expect(kept).toMatchObject({ isActive: true, gameId: game.id, nameAr: 'TOP-PUBG-1800' });
    expect(Number(kept.sellPrice)).toBe(28.4);
    for (const sku of ['TOP-PUBG-1800', 'GD-43']) {
      const hidden = await read(sku);
      expect(hidden.isActive).toBe(false);
      expect(hidden.metadata).toMatchObject({ ownerHidden: true });
    }
    expect((await read('TOP-PUBG-3850')).isActive).toBe(true);
    expect((await read('GD-44')).isActive).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: 'catalog.pubg_unify' } })).toBe(1);
  });
});
