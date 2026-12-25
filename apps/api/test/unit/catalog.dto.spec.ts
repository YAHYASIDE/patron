import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { getMetadataStorage } from 'class-validator';
import {
  PublicProductsQueryDto, QueryCatalogDto, STORE_EXCLUDABLE, STORE_MAX_PAGE, STORE_PAGE_MAX, STORE_VIEW_IGNORED, STORE_VIEW_PARAMS,
  STORE_VIEW_REJECTED, storeViewQuery, UpdateProductDto,
} from '../../src/modules/catalog/dto/catalog.dto';
import { KEYS_CATEGORY } from '../../src/modules/providers/game-keys';
import { INTL_CATEGORY } from '../../src/modules/providers/intl-cards';
import { AIRTIME_CATEGORY } from '../../src/modules/providers/intl-airtime';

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
  const parse = (plain: object) => storeViewQuery(plainToInstance(PublicProductsQueryDto, plain));

  it('accepts what the store sends, and the store view only', async () => {
    expect(await check(PublicProductsQueryDto, { view: 'store', limit: '1000', page: '2', currency: 'MRU', excludeCategory: 'pc-keys,intl-cards' })).toEqual([]);
    expect(await check(PublicProductsQueryDto, { limit: '1001' })).toEqual(['limit']);
    expect(await check(PublicProductsQueryDto, { view: 'full' })).toEqual(['view']);
  });

  it('fixes the page size at 1000 whatever limit is sent, and normalises the excluded sections', () => {
    const a = parse({ view: 'store', page: '3', limit: '7', currency: 'MRU', excludeCategory: 'pc-keys,intl-cards,pc-keys' });
    expect(a).toEqual({ currency: 'MRU', excludeCategory: 'intl-cards,pc-keys', page: 3, limit: STORE_PAGE_MAX, skip: 2 * STORE_PAGE_MAX });
    const b = parse({ view: 'store', page: '3', currency: 'MRU', excludeCategory: 'intl-cards,pc-keys' });
    expect(b).toEqual(a);
    expect(parse({ view: 'store' })).toEqual({ currency: undefined, excludeCategory: undefined, page: 1, limit: 1000, skip: 0 });
  });

  it('refuses every other filter with the store view (each one would bypass the cache)', () => {
    const values: Record<string, unknown> = {
      after: '3f1c2b4e-8a6d-4f7b-9c2e-1a2b3c4d5e6f', match: 'prefix', search: 'pubg', categoryId: '3f1c2b4e-8a6d-4f7b-9c2e-1a2b3c4d5e6f', category: 'games', brand: 'b', area: 'EU',
      gameId: '3f1c2b4e-8a6d-4f7b-9c2e-1a2b3c4d5e6f', game: 'pubg-mobile', type: 'GIFT_CARD', isActive: 'true', isFeatured: 'false',
    };
    for (const k of STORE_VIEW_REJECTED) {
      expect(values[k]).toBeDefined();
      expect(parse({ view: 'store', [k]: values[k] })).toEqual({ error: `${k} is not allowed with view=store` });
    }
  });

  it('caps the page and accepts only the known bulk sections', () => {
    expect(parse({ view: 'store', page: String(STORE_MAX_PAGE) })).not.toHaveProperty('error');
    expect(parse({ view: 'store', page: String(STORE_MAX_PAGE + 1) })).toEqual({ error: 'page must not be greater than 50 with view=store' });
    expect(parse({ view: 'store', excludeCategory: 'pc-keys,games' })).toHaveProperty('error');
    expect(parse({ view: 'store', excludeCategory: 'intl-airtime,intl-cards,pc-keys' })).not.toHaveProperty('error');
  });

  it('classifies every field of the query: a new filter must be keyed or refused before it ships', () => {
    const props = new Set(
      getMetadataStorage().getTargetValidationMetadatas(PublicProductsQueryDto, '', true, false).map((m) => m.propertyName),
    );
    const classified = [...STORE_VIEW_PARAMS, ...STORE_VIEW_IGNORED, ...STORE_VIEW_REJECTED];
    expect(new Set(classified).size).toBe(classified.length);
    expect([...props].sort()).toEqual([...classified].sort());
  });

  it('the bulk sections are the ones the supplier jobs create', () => {
    expect([...STORE_EXCLUDABLE].sort()).toEqual([KEYS_CATEGORY.slug, INTL_CATEGORY.slug, AIRTIME_CATEGORY.slug].sort());
  });

  it('leaves every other catalog list (admin, games, card brands) at 100', async () => {
    expect(await check(QueryCatalogDto, { limit: '101' })).toEqual(['limit']);
    // view لا يعرفه إلا المسار العام
    expect(await check(QueryCatalogDto, { view: 'store' })).toEqual(['view']);
  });
});
