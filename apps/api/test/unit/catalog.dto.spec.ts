import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PublicProductsQueryDto, QueryCatalogDto, UpdateProductDto } from '../../src/modules/catalog/dto/catalog.dto';

/** The global ValidationPipe runs with whitelist + forbidNonWhitelisted. */
const errors = async (plain: object) =>
  (await validate(plainToInstance(UpdateProductDto, plain), { whitelist: true, forbidNonWhitelisted: true }))
    .map((e) => e.property);

const product = (over: object = {}) => ({
  sku: 'TOP-MATTEL-100', type: 'GAME_TOPUP', delivery: 'MANUAL', nameAr: 'شحن', nameEn: 'Top-up',
  categoryId: '3f1c2b4e-8a6d-4f7b-9c2e-1a2b3c4d5e6f', costPrice: 2.44, sellPrice: 2.51, ...over,
});

describe('product DTO: fixed prices per currency', () => {
  it('accepts a list of fixed prices, an empty list (all automatic) or none', async () => {
    expect(await errors(product({ prices: [{ currencyCode: 'MRU', sellPrice: 100 }] }))).toEqual([]);
    expect(await errors(product({ prices: [] }))).toEqual([]);
    expect(await errors(product())).toEqual([]);
  });

  it('validates every item: a positive amount, a 3-letter code, no stray fields', async () => {
    expect(await errors(product({ prices: [{ currencyCode: 'MRU', sellPrice: 0 }] }))).toEqual(['prices']);
    expect(await errors(product({ prices: [{ currencyCode: 'MRU', sellPrice: -5 }] }))).toEqual(['prices']);
    expect(await errors(product({ prices: [{ currencyCode: 'MRUU', sellPrice: 5 }] }))).toEqual(['prices']);
    expect(await errors(product({ prices: [{ currencyCode: 'MRU', sellPrice: '5x' }] }))).toEqual(['prices']);
    expect(await errors(product({ prices: [{ currencyCode: 'MRU', sellPrice: 5, isActive: false }] }))).toEqual(['prices']);
  });

  it('caps the list at 20 currencies', async () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ currencyCode: `C${String(i).padStart(2, '0')}`, sellPrice: 1 }));
    expect(await errors(product({ prices: many }))).toEqual(['prices']);
  });
});

describe('public product list query (view=store)', () => {
  const check = async (cls: any, plain: object) =>
    (await validate(plainToInstance(cls, plain), { whitelist: true, forbidNonWhitelisted: true })).map((e) => e.property);

  it('accepts pages up to 1000 on the public list, and the store view', async () => {
    expect(await check(PublicProductsQueryDto, { view: 'store', limit: '1000', page: '2', currency: 'MRU', excludeCategory: 'pc-keys,intl-cards' })).toEqual([]);
    expect(await check(PublicProductsQueryDto, { limit: '1001' })).toEqual(['limit']);
    expect(await check(PublicProductsQueryDto, { limit: '0' })).toEqual(['limit']);
    expect(await check(PublicProductsQueryDto, { view: 'full' })).toEqual(['view']);
  });

  it('keeps the default page, page size and offset', () => {
    const q = plainToInstance(PublicProductsQueryDto, { page: '3', limit: '1000' });
    expect(q.limit).toBe(1000);
    expect(q.skip).toBe(2000);
    expect(plainToInstance(PublicProductsQueryDto, {}).limit).toBe(20);
  });

  it('leaves every other catalog list (admin, games, card brands) at 100', async () => {
    expect(await check(QueryCatalogDto, { limit: '101' })).toEqual(['limit']);
    // view لا يعرفه إلا المسار العام
    expect(await check(QueryCatalogDto, { view: 'store' })).toEqual(['view']);
  });
});
