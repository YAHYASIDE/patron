import { ValidationPipe } from '@nestjs/common';

import { PrismaService } from '../../src/common/prisma/prisma.service';
import { AdminQueryProductsDto } from '../../src/modules/catalog/dto/catalog.dto';
import { PricingService } from '../../src/modules/catalog/pricing.service';
import { ProductsService } from '../../src/modules/catalog/products.service';

/** فلاتر صفحة المنتجات في لوحة الإدارة على قاعدة حقيقية، بإعدادات التحقق نفسها في main.ts. */
describe('Admin product filters', () => {
  let prisma: PrismaService;
  let products: ProductsService;
  const pipe = new ValidationPipe({
    whitelist: true, forbidNonWhitelisted: true, transform: true,
    transformOptions: { enableImplicitConversion: true },
  });
  const parse = (query: Record<string, string>) =>
    pipe.transform(query, { type: 'query', metatype: AdminQueryProductsDto }) as Promise<AdminQueryProductsDto>;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    products = new ProductsService(prisma, new PricingService(prisma, { get: () => undefined } as any));
  });

  afterAll(() => prisma.$disconnect());

  it('filters by status, delivery and supplier, together with search', async () => {
    await prisma.currency.create({ data: { code: 'USD', nameAr: 'دولار', nameEn: 'US Dollar', symbol: '$', isBase: true } });
    const categoryId = (await prisma.category.create({ data: { slug: 'cards', nameAr: 'بطاقات', nameEn: 'Cards' } })).id;
    const make = (sku: string, over: Record<string, unknown> = {}) =>
      prisma.product.create({
        data: {
          sku, type: 'GIFT_CARD', delivery: 'MANUAL', nameAr: sku, nameEn: sku,
          costPrice: 1, sellPrice: 2, currency: 'USD', categoryId, ...over,
        },
      });
    await make('ON');
    await make('OFF', { isActive: false });
    await make('EMPTY', { stockQty: 0 });
    const auto = await make('AUTO', { delivery: 'AUTO_PROVIDER', stockQty: 0 });
    const supplier = await prisma.provider.create({ data: { code: 's1', name: 's1', baseUrl: 'https://supplier.test', apiKeyEnc: 'x' } });
    await prisma.productProvider.create({ data: { productId: auto.id, providerId: supplier.id, providerSku: 'A', providerCost: 1 } });

    const skus = async (query: Record<string, string>) =>
      (await products.findAllAdmin(await parse(query))).data.map((p) => p.sku).sort();

    expect(await skus({})).toEqual(['AUTO', 'EMPTY', 'OFF', 'ON']);
    expect(await skus({ status: 'stopped' })).toEqual(['OFF']);
    expect(await skus({ status: 'active' })).toEqual(['AUTO', 'EMPTY', 'ON']);
    expect(await skus({ status: 'sold_out' })).toEqual(['EMPTY']);
    expect(await skus({ delivery: 'AUTO_PROVIDER' })).toEqual(['AUTO']);
    expect(await skus({ supplier: supplier.id })).toEqual(['AUTO']);
    expect(await skus({ supplier: 'none' })).toEqual(['EMPTY', 'OFF', 'ON']);
    expect(await skus({ supplier: 'none', status: 'active', search: 'on' })).toEqual(['ON']);
    await expect(parse({ supplier: 'x' })).rejects.toThrow();
    await expect(parse({ status: 'false' })).rejects.toThrow();
  });
});
