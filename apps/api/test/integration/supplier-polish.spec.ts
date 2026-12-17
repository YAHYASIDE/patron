import { PrismaClient } from '@prisma/client';
import { polishSupplierProducts, skuPrefixFromArt, SUPPLIER_POLISH_KEY } from '../../src/bootstrap/supplier-polish';

/**
 * تعريب منتجات المورّد المضافة على Postgres حقيقي: أسماء عربية، لعبة واحدة لكل علامة بصورتها،
 * إخفاء الألعاب التي فرغت (لا حذف)، بطاقات روبلوكس تنضم إلى صفحتها بالرمز، ولا يمس منتجات المالك.
 */
describe('Supplier products polish (Postgres)', () => {
  const prisma = new PrismaClient();
  let giftId: string;
  let gamesId: string;

  beforeAll(() => prisma.$connect());
  afterAll(() => prisma.$disconnect());

  beforeEach(async () => {
    await prisma.currency.create({ data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    giftId = (await prisma.category.create({ data: { slug: 'gift-cards', nameAr: 'بطاقات', nameEn: 'Gift cards' } })).id;
    gamesId = (await prisma.category.create({ data: { slug: 'games', nameAr: 'ألعاب', nameEn: 'Games' } })).id;
  });

  const game = (slug: string, nameEn: string, categoryId = giftId) =>
    prisma.game.create({ data: { slug, nameAr: nameEn, nameEn, categoryId, inputSchema: [] } });
  const imported = (sku: string, label: string, offer: string, extra: Record<string, unknown> = {}) =>
    prisma.product.create({
      data: {
        sku, type: 'GIFT_CARD', delivery: 'AUTO_PROVIDER', nameAr: `${label} — ${offer}`, nameEn: `${label} — ${offer}`,
        costPrice: 1, sellPrice: 1.1, currency: 'USD', categoryId: giftId, metadata: { gamesdropImport: { productId: '1' } }, ...extra,
      },
    });

  it('reads the SKU prefix from pack art only', () => {
    expect(skuPrefixFromArt('https://s/art/gc-roblox-10.svg')).toBe('GC-ROBLOX');
    expect(skuPrefixFromArt('https://s/art/sup-steam-wallet.svg')).toBeNull();
    expect(skuPrefixFromArt(null)).toBeNull();
  });

  it('Arabic names, one game per brand with its art, Roblox joins its page, owner products untouched, once', async () => {
    const aed = await game('gd-100', 'Steam Wallet - AED');
    const php = await game('gd-101', 'Steam Wallet - PHP');
    const pubg = await game('pubg-mobile', 'PUBG Mobile', gamesId);
    const a = await imported('GD-1', 'Steam Wallet - AED', 'Steam Wallet AED 100 Gift Card - Steam - Global', { gameId: aed.id });
    const b = await imported('GD-2', 'Steam Wallet - PHP', 'Steam Wallet PHP 500 Gift Card', { gameId: php.id, imageUrl: 'https://owner/img.png' });
    const r = await imported('GD-3', 'Roblox Game eCard', 'Roblox Game eCard $25 - Other - Global', { imageUrl: 'https://s/art/gc-roblox-10.svg' });
    const u = await imported('GD-4', 'PUBG Mobile', '720 UC (GLOBAL)', { gameId: pubg.id, imageUrl: 'https://s/art/pubg.svg' });
    // اسم يملكه منتج للمالك من قبل
    await prisma.product.create({
      data: { sku: 'GC-ROBLOX-25', type: 'GIFT_CARD', delivery: 'MANUAL', nameAr: 'بطاقة روبلوكس 25$', nameEn: 'Roblox $25', costPrice: 0, sellPrice: 30, currency: 'USD', categoryId: giftId },
    });
    const owner = await prisma.product.create({
      data: { sku: 'GD-9', type: 'GIFT_CARD', delivery: 'MANUAL', nameAr: 'منتج المالك', nameEn: 'Owner', costPrice: 0, sellPrice: 5, currency: 'USD', categoryId: giftId, gameId: aed.id },
    });

    const done = await polishSupplierProducts(prisma);
    expect(done).toMatchObject({ renamed: 4, regrouped: 2, images: 1, skus: 1, unknownBrand: 0 });

    const sup = await prisma.game.findUniqueOrThrow({ where: { slug: 'sup-steam-wallet' } });
    expect(sup).toMatchObject({ nameAr: 'رصيد ستيم بعملات دولية', isActive: true, categoryId: giftId });

    const pa = await prisma.product.findUniqueOrThrow({ where: { id: a.id } });
    expect(pa).toMatchObject({ nameAr: 'رصيد ستيم بعملات دولية 100 درهم إماراتي', gameId: sup.id });
    expect(pa.imageUrl).toMatch(/\/art\/sup-steam-wallet\.svg$/);
    const pb = await prisma.product.findUniqueOrThrow({ where: { id: b.id } });
    expect(pb).toMatchObject({ gameId: sup.id, imageUrl: 'https://owner/img.png' }); // صورة المالك تبقى

    const pr = await prisma.product.findUniqueOrThrow({ where: { id: r.id } });
    expect(pr).toMatchObject({ sku: 'GC-ROBLOX-GD3', nameAr: 'بطاقة روبلوكس 25$ (بديل)', gameId: null });
    const pu = await prisma.product.findUniqueOrThrow({ where: { id: u.id } });
    expect(pu).toMatchObject({ nameAr: 'ببجي موبايل 720 شدة', gameId: pubg.id, imageUrl: 'https://s/art/pubg.svg' });

    // gd-101 فرغت فتُخفى؛ gd-100 فيها منتج المالك فتبقى ظاهرة؛ لا حذف
    expect(await prisma.game.findUniqueOrThrow({ where: { id: php.id } })).toMatchObject({ isActive: false, deletedAt: null });
    expect(await prisma.game.findUniqueOrThrow({ where: { id: aed.id } })).toMatchObject({ isActive: true });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: owner.id } })).toMatchObject({ nameAr: 'منتج المالك', gameId: aed.id });

    expect(await prisma.systemSetting.findUnique({ where: { key: SUPPLIER_POLISH_KEY } })).not.toBeNull();
    expect(await polishSupplierProducts(prisma)).toBeNull();
  });
});
