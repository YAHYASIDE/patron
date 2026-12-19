import { StoreCache, storeCacheKey } from '../../src/modules/catalog/store-cache';

/** تخزين صفحات عرض المتجر: مدة قصيرة، حساب واحد للطلبات المتزامنة، لا تخزين للفشل، وحدود للذاكرة. */
describe('StoreCache', () => {
  let now = 0;
  const clock = () => now;
  beforeEach(() => {
    now = 1_000;
  });

  it('computes a key once within the TTL and again after it', async () => {
    const cache = new StoreCache<string>(30_000, 10, Infinity, () => 0, clock);
    const load = jest.fn().mockResolvedValue('page');
    expect(await cache.get('k', load)).toBe('page');
    now += 29_999;
    expect(await cache.get('k', load)).toBe('page');
    expect(load).toHaveBeenCalledTimes(1);
    now += 2;
    await cache.get('k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('shares one computation between concurrent requests (no burst on the pool)', async () => {
    const cache = new StoreCache<string>(30_000, 10, Infinity, () => 0, clock);
    let resolve!: (v: string) => void;
    const load = jest.fn(() => new Promise<string>((r) => (resolve = r)));
    const all = Promise.all(Array.from({ length: 50 }, () => cache.get('k', load)));
    // الحساب الجاري لا ينتهي مهما طال
    now += 120_000;
    resolve('page');
    expect(new Set(await all)).toEqual(new Set(['page']));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('never keeps a failure: the next request tries again', async () => {
    const cache = new StoreCache<string>(30_000, 10, Infinity, () => 0, clock);
    const load = jest.fn().mockRejectedValueOnce(new Error('P2024')).mockResolvedValueOnce('page');
    await expect(cache.get('k', load)).rejects.toThrow('P2024');
    expect(cache.size).toBe(0);
    expect(await cache.get('k', load)).toBe('page');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('drops the oldest keys past the entry limit', async () => {
    const cache = new StoreCache<string>(30_000, 2, Infinity, () => 0, clock);
    await cache.get('a', () => Promise.resolve('A'));
    await cache.get('b', () => Promise.resolve('B'));
    await cache.get('c', () => Promise.resolve('C'));
    expect(cache.size).toBe(2);
    const again = jest.fn().mockResolvedValue('A2');
    expect(await cache.get('a', again)).toBe('A2');
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('drops the oldest pages past the row budget, but keeps the page just loaded', async () => {
    const cache = new StoreCache<number[]>(30_000, 100, 1_500, (rows) => rows.length, clock);
    await cache.get('p1', () => Promise.resolve(new Array<number>(1000).fill(0)));
    expect(cache.totalWeight).toBe(1000);
    await cache.get('p2', () => Promise.resolve(new Array<number>(1000).fill(0)));
    expect(cache.size).toBe(1);
    expect(cache.totalWeight).toBe(1000);
    // صفحة أكبر من الميزانية وحدها تبقى (لا يُحذف ما أُضيف للتو)
    await cache.get('big', () => Promise.resolve(new Array<number>(2000).fill(0)));
    expect(cache.size).toBe(1);
    expect(cache.totalWeight).toBe(2000);
  });

  it('keys carry the currency, the trial mode and every filter', () => {
    const q = { page: 1, limit: 1000, excludeCategory: 'pc-keys,intl-cards' };
    const base = storeCacheKey('MRU', true, q);
    expect(storeCacheKey('USD', true, q)).not.toBe(base);
    expect(storeCacheKey('MRU', false, q)).not.toBe(base);
    expect(storeCacheKey('MRU', true, { ...q, page: 2 })).not.toBe(base);
    expect(storeCacheKey('MRU', true, { ...q, limit: 500 })).not.toBe(base);
    for (const extra of [
      { search: 'pubg' }, { categoryId: 'c1' }, { category: 'games' }, { brand: 'b' }, { area: 'EU' }, { gameId: 'g' },
      { type: 'GIFT_CARD' }, { isFeatured: true }, { excludeCategory: 'pc-keys' },
    ]) {
      expect(storeCacheKey('MRU', true, { ...q, ...extra })).not.toBe(base);
    }
    expect(storeCacheKey('MRU', true, { ...q })).toBe(base);
  });
});
