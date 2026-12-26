import { PrismaService } from '../../src/common/prisma/prisma.service';
import { BackupService } from '../../src/modules/admin-tools/backup.service';

/**
 * آلاف مفاتيح الألعاب وبطاقات الدول الأخرى تُعاد من المورّد تلقائيًا، فلا تدخل النسخة الاحتياطية
 * إلا إن ارتبط بها شيء؛ بقية المنتجات تدخل كلها.
 */
describe('Backup: bulk supplier products (Postgres)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });
  afterAll(() => prisma.$disconnect());

  it('leaves out bulk products nothing points to, keeps the rest', async () => {
    await prisma.currency.create({ data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    await prisma.currency.create({ data: { code: 'MRU', nameAr: 'أوقية', nameEn: 'Ouguiya', symbol: 'MRU' } });
    const keys = await prisma.category.create({ data: { slug: 'pc-keys', nameAr: 'مفاتيح الألعاب', nameEn: 'Game keys' } });
    const cards = await prisma.category.create({ data: { slug: 'gift-cards', nameAr: 'بطاقات', nameEn: 'Cards' } });
    const product = (sku: string, categoryId: string) => prisma.product.create({
      data: { sku, nameAr: sku, nameEn: sku, type: 'LICENSE', delivery: 'AUTO_PROVIDER', costPrice: 1, sellPrice: 2, currency: 'USD', categoryId },
    });
    await product('KEY-STEAM-1', keys.id);
    const priced = await product('KEY-STEAM-2', keys.id);
    await prisma.productPrice.create({ data: { productId: priced.id, currencyCode: 'MRU', sellPrice: 80 } });
    await product('GC-ROBLOX-10', cards.id);

    const file = await new BackupService(prisma).export();
    expect((file.tables.product as Array<{ sku: string }>).map((p) => p.sku).sort()).toEqual(['GC-ROBLOX-10', 'KEY-STEAM-2']);
  });
});
