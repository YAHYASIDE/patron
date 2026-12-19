import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { CatalogAdminController, CatalogPublicController } from '../../src/modules/catalog/catalog.controller';

describe('CatalogPublicController', () => {
  let categories: any;
  let games: any;
  let products: any;
  let pricing: any;
  let controller: CatalogPublicController;

  beforeEach(() => {
    categories = { findTree: jest.fn().mockReturnValue('tree'), findOne: jest.fn().mockReturnValue('cat') };
    games = { findAll: jest.fn().mockReturnValue('games'), findOne: jest.fn().mockReturnValue('game') };
    products = { findAllPublic: jest.fn().mockReturnValue('products'), findOnePublic: jest.fn().mockReturnValue('product') };
    pricing = { listCurrencies: jest.fn().mockReturnValue('currencies') };
    const deferred = { settings: jest.fn().mockResolvedValue({ enabled: true, timeoutMinutes: 45, maxOpenItems: 20, maxOpenValueUsd: 300 }) };
    controller = new CatalogPublicController(categories, games, products, pricing, deferred as any);
  });

  it('التسليم المؤجَّل للزبون: التشغيل والمهلة فقط، بلا الحدود', async () => {
    await expect(controller.deferredDelivery()).resolves.toEqual({ enabled: true, timeoutMinutes: 45 });
  });

  it('lists currencies', () => {
    expect(controller.currencies()).toBe('currencies');
    expect(pricing.listCurrencies).toHaveBeenCalled();
  });

  it('returns the category tree', () => {
    expect(controller.categoryTree()).toBe('tree');
    expect(categories.findTree).toHaveBeenCalled();
  });

  it('resolves a single category by id or slug', () => {
    expect(controller.category('games')).toBe('cat');
    expect(categories.findOne).toHaveBeenCalledWith('games');
  });

  it('lists games with the query', () => {
    const q = { page: 1 } as any;
    expect(controller.gameList(q)).toBe('games');
    expect(games.findAll).toHaveBeenCalledWith(q);
  });

  it('resolves a single game', () => {
    expect(controller.game('valorant')).toBe('game');
    expect(games.findOne).toHaveBeenCalledWith('valorant', true);
  });

  it('lists products (public, priced) with the query', () => {
    const q = { currency: 'EUR' } as any;
    expect(controller.productList(q)).toBe('products');
    expect(products.findAllPublic).toHaveBeenCalledWith(q);
  });

  it('view=store goes to the store page with the normalised store query only', async () => {
    products.findStorePage = jest.fn().mockResolvedValue('store-page');
    const q = { currency: 'MRU', view: 'store', limit: 7, page: 2, excludeCategory: 'pc-keys,intl-cards' } as any;
    expect(await controller.productList(q)).toBe('store-page');
    expect(products.findStorePage).toHaveBeenCalledWith({
      currency: 'MRU', excludeCategory: 'intl-cards,pc-keys', page: 2, limit: 1000, skip: 1000,
    });
    expect(products.findAllPublic).not.toHaveBeenCalled();
  });

  it('view=store refuses another filter, a far page or an unknown section (400)', () => {
    products.findStorePage = jest.fn();
    expect(() => controller.productList({ view: 'store', page: 1, search: 'pubg' } as any)).toThrow('search is not allowed with view=store');
    expect(() => controller.productList({ view: 'store', page: 51 } as any)).toThrow('page must not be greater than 50');
    expect(() => controller.productList({ view: 'store', page: 1, excludeCategory: 'games' } as any)).toThrow(BadRequestException);
    expect(products.findStorePage).not.toHaveBeenCalled();
  });

  it('a busy catalogue answers 503 with Retry-After, so the store waits before retrying', async () => {
    products.findStorePage = jest.fn().mockRejectedValue(new ServiceUnavailableException('The catalogue is busy, retry shortly'));
    const res = { setHeader: jest.fn() } as any;
    await expect(controller.productList({ view: 'store', page: 1 } as any, res)).rejects.toThrow(ServiceUnavailableException);
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '5');
    // خطأ آخر لا يحمل Retry-After
    products.findStorePage = jest.fn().mockRejectedValue(new BadRequestException('Currency XYZ is not supported'));
    const other = { setHeader: jest.fn() } as any;
    await expect(controller.productList({ view: 'store', page: 1 } as any, other)).rejects.toThrow(BadRequestException);
    expect(other.setHeader).not.toHaveBeenCalled();
  });

  it('the full view keeps its old limit of 100', () => {
    expect(() => controller.productList({ limit: 101 } as any)).toThrow('limit must not be greater than 100');
    expect(controller.productList({ limit: 100 } as any)).toBe('products');
  });

  it('resolves a single product with an optional currency', () => {
    expect(controller.product('SKU1', 'EUR')).toBe('product');
    expect(products.findOnePublic).toHaveBeenCalledWith('SKU1', 'EUR');
  });

  it('resolves a single product without a currency', () => {
    void controller.product('SKU1');
    expect(products.findOnePublic).toHaveBeenCalledWith('SKU1', undefined);
  });
});

describe('CatalogAdminController', () => {
  let categories: any;
  let games: any;
  let products: any;
  let codes: any;
  let controller: CatalogAdminController;

  beforeEach(() => {
    categories = {
      findAll: jest.fn().mockReturnValue('cats'),
      create: jest.fn().mockReturnValue('c-created'),
      update: jest.fn().mockReturnValue('c-updated'),
      remove: jest.fn().mockReturnValue('c-removed'),
    };
    games = {
      findAll: jest.fn().mockReturnValue('games'),
      create: jest.fn().mockReturnValue('g-created'),
      update: jest.fn().mockReturnValue('g-updated'),
      remove: jest.fn().mockReturnValue('g-removed'),
    };
    products = {
      findAllAdmin: jest.fn().mockReturnValue('prods'),
      findOneAdmin: jest.fn().mockReturnValue('prod'),
      create: jest.fn().mockReturnValue('p-created'),
      update: jest.fn().mockReturnValue('p-updated'),
      remove: jest.fn().mockReturnValue('p-removed'),
    };
    codes = {
      summary: jest.fn().mockReturnValue('stock'),
      add: jest.fn().mockReturnValue('added'),
      remove: jest.fn().mockReturnValue('removed'),
    };
    controller = new CatalogAdminController(categories, games, products, codes);
  });

  describe('code stock', () => {
    it('reads one product for the edit page', () => {
      expect(controller.product('p1')).toBe('prod');
      expect(products.findOneAdmin).toHaveBeenCalledWith('p1');
    });

    it('reads, adds and removes codes for a product', () => {
      expect(controller.codeStock('p1')).toBe('stock');
      expect(controller.addCodes('p1', { codes: ['A'] } as any, 'admin')).toBe('added');
      expect(codes.add).toHaveBeenCalledWith('p1', { codes: ['A'] }, 'admin');
      expect(controller.removeCode('p1', 'c1', 'admin')).toBe('removed');
      expect(codes.remove).toHaveBeenCalledWith('p1', 'c1', 'admin');
    });
  });

  describe('categories', () => {
    it('lists all (including inactive)', () => {
      expect(controller.listCategories()).toBe('cats');
      expect(categories.findAll).toHaveBeenCalled();
    });
    it('creates', () => {
      const dto = { slug: 'x' } as any;
      expect(controller.createCategory(dto, 'admin1')).toBe('c-created');
      expect(categories.create).toHaveBeenCalledWith(dto, 'admin1');
    });
    it('updates', () => {
      const dto = { nameEn: 'X' } as any;
      expect(controller.updateCategory('c1', dto, 'admin1')).toBe('c-updated');
      expect(categories.update).toHaveBeenCalledWith('c1', dto, 'admin1');
    });
    it('removes', () => {
      expect(controller.removeCategory('c1', 'admin1')).toBe('c-removed');
      expect(categories.remove).toHaveBeenCalledWith('c1', 'admin1');
    });
  });

  describe('games', () => {
    it('lists with includeInactive=true for admins', () => {
      const q = { page: 1 } as any;
      expect(controller.listGames(q)).toBe('games');
      expect(games.findAll).toHaveBeenCalledWith(q, true);
    });
    it('creates', () => {
      const dto = { slug: 'g' } as any;
      expect(controller.createGame(dto, 'admin1')).toBe('g-created');
      expect(games.create).toHaveBeenCalledWith(dto, 'admin1');
    });
    it('updates', () => {
      const dto = { nameEn: 'G' } as any;
      expect(controller.updateGame('g1', dto, 'admin1')).toBe('g-updated');
      expect(games.update).toHaveBeenCalledWith('g1', dto, 'admin1');
    });
    it('removes', () => {
      expect(controller.removeGame('g1', 'admin1')).toBe('g-removed');
      expect(games.remove).toHaveBeenCalledWith('g1', 'admin1');
    });
  });

  describe('products', () => {
    it('lists via the admin (cost-aware) path', () => {
      const q = { page: 1 } as any;
      expect(controller.listProducts(q)).toBe('prods');
      expect(products.findAllAdmin).toHaveBeenCalledWith(q);
    });
    it('creates', () => {
      const dto = { sku: 'P' } as any;
      expect(controller.createProduct(dto, 'admin1')).toBe('p-created');
      expect(products.create).toHaveBeenCalledWith(dto, 'admin1');
    });
    it('updates', () => {
      const dto = { nameEn: 'P' } as any;
      expect(controller.updateProduct('p1', dto, 'admin1')).toBe('p-updated');
      expect(products.update).toHaveBeenCalledWith('p1', dto, 'admin1');
    });
    it('removes', () => {
      expect(controller.removeProduct('p1', 'admin1')).toBe('p-removed');
      expect(products.remove).toHaveBeenCalledWith('p1', 'admin1');
    });
  });
});
