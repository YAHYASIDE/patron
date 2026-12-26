import { StoreCache, StoreCacheBusyError, storeCacheKey } from '../../src/modules/catalog/store-cache';

/**
 * تخزين صفحات عرض المتجر: مدة قصيرة، حساب واحد للطلبات المتزامنة، لا تخزين للفشل، حدود للذاكرة،
 * حماية الصفحات المطلوبة فعلًا من مفاتيح غريبة، وحد للحسابات المتزامنة.
 */
describe('StoreCache', () => {
  let now = 0;
  const clock = () => now;
  beforeEach(() => {
    now = 1_000;
  });
  const make = <T>(over: Partial<ConstructorParameters<typeof StoreCache<T>>[0]> = {}) =>
    new StoreCache<T>({ ttlMs: 30_000, maxEntries: 10, now: clock, ...over });
  const deferred = <T>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };
  const flush = () => new Promise((r) => setImmediate(r));

  it('computes a key once within the TTL and again after it', async () => {
    const cache = make<string>();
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
    const cache = make<string>();
    const d = deferred<string>();
    const load = jest.fn(() => d.promise);
    const all = Promise.all(Array.from({ length: 50 }, () => cache.get('k', load)));
    // الحساب الجاري لا ينتهي مهما طال
    now += 120_000;
    d.resolve('page');
    expect(new Set(await all)).toEqual(new Set(['page']));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('never keeps a failure: the next request tries again', async () => {
    const cache = make<string>();
    const load = jest.fn().mockRejectedValueOnce(new Error('P2024')).mockResolvedValueOnce('page');
    await expect(cache.get('k', load)).rejects.toThrow('P2024');
    expect(cache.size).toBe(0);
    expect(await cache.get('k', load)).toBe('page');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('drops the oldest keys past the entry limit', async () => {
    const cache = make<string>({ maxEntries: 2 });
    await cache.get('a', () => Promise.resolve('A'));
    await cache.get('b', () => Promise.resolve('B'));
    await cache.get('c', () => Promise.resolve('C'));
    expect(cache.size).toBe(2);
    expect(cache.has('a')).toBe(false);
  });

  it('drops the oldest pages past the row budget, but keeps the page just loaded', async () => {
    const cache = make<number[]>({ maxEntries: 100, maxWeight: 1_500, weigh: (rows) => rows.length });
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

  it('a flood of one-off keys never evicts a page visitors keep asking for', async () => {
    const cache = make<string>({ maxEntries: 8 });
    const primary = jest.fn().mockResolvedValue('MRU page 1');
    await cache.get('primary', primary);
    await cache.get('primary', primary); // زائر ثانٍ: صار محميًا
    for (let i = 0; i < 200; i++) await cache.get(`junk-${i}`, () => Promise.resolve('junk'));
    expect(cache.size).toBe(8);
    expect(cache.has('primary')).toBe(true);
    expect(await cache.get('primary', primary)).toBe('MRU page 1');
    expect(primary).toHaveBeenCalledTimes(1);
  });

  it('a protected page stays protected when it is recomputed after its TTL', async () => {
    const cache = make<string>({ maxEntries: 4 });
    const primary = jest.fn().mockResolvedValue('page');
    await cache.get('primary', primary);
    await cache.get('primary', primary);
    now += 31_000;
    await cache.get('primary', primary);
    expect(primary).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 50; i++) await cache.get(`junk-${i}`, () => Promise.resolve('junk'));
    expect(cache.has('primary')).toBe(true);
  });

  it('computes at most `maxLoads` uncached pages at once, queues a few, and refuses the rest', async () => {
    const cache = make<string>({ maxEntries: 100, maxLoads: 2, maxWaiting: 2 });
    const gates = Array.from({ length: 4 }, () => deferred<string>());
    const started: number[] = [];
    const loads = gates.map((g, i) => () => {
      started.push(i);
      return g.promise;
    });
    const results = loads.map((load, i) => cache.get(`k${i}`, load));
    await flush();
    expect(started).toEqual([0, 1]);
    expect(cache.loading).toBe(2);
    // الطابور ممتلئ: المفتاح الخامس يُرفض فورًا ولا يُحفظ
    await expect(cache.get('k4', () => Promise.resolve('x'))).rejects.toBeInstanceOf(StoreCacheBusyError);
    expect(cache.has('k4')).toBe(false);
    gates[0].resolve('a');
    await flush();
    expect(started).toEqual([0, 1, 2]);
    expect(cache.loading).toBe(2);
    gates[1].resolve('b');
    gates[2].resolve('c');
    gates[3].resolve('d');
    expect(await Promise.all(results)).toEqual(['a', 'b', 'c', 'd']);
    expect(cache.loading).toBe(0);
  });

  describe('stale-on-busy (a full queue must not take the shop down)', () => {
    /** طابور ممتلئ بحسابات معلّقة لمفاتيح أخرى (ما يفعله مهاجم ينوّع المفاتيح). */
    const fill = (cache: StoreCache<string>, n: number) => {
      const gates = Array.from({ length: n }, () => deferred<string>());
      gates.forEach((g, i) => void cache.get(`junk-${i}`, () => g.promise).catch(() => undefined));
      return gates;
    };

    it('serves the expired page instead of 503 when its refresh finds no slot, keeps it, and refreshes later', async () => {
      const cache = make<string>({ maxEntries: 100, maxLoads: 1, maxWaiting: 1, maxStaleMs: 600_000, staleRetryMs: 5_000 });
      await cache.get('MRU-1', () => Promise.resolve('v1'));
      now += 31_000;
      const gates = fill(cache, 2); // حساب جارٍ + واحد في الطابور
      await flush();
      const refresh = jest.fn().mockResolvedValue('v2');
      expect(await cache.get('MRU-1', refresh)).toBe('v1');
      await flush();
      expect(refresh).not.toHaveBeenCalled();
      expect(cache.has('MRU-1')).toBe(true);
      // خلال مهلة إعادة التجربة يُعطى المنتهي دون محاولة جديدة
      now += 4_000;
      expect(await cache.get('MRU-1', refresh)).toBe('v1');
      expect(refresh).not.toHaveBeenCalled();
      // بعدها، والطابور فرغ: يُحدَّث
      gates.forEach((g) => g.resolve('junk'));
      await flush();
      now += 2_000;
      expect(await cache.get('MRU-1', refresh)).toBe('v2');
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('serves the expired page when its refresh fails (pool timeout) too', async () => {
      const cache = make<string>({ maxStaleMs: 600_000 });
      await cache.get('k', () => Promise.resolve('v1'));
      now += 31_000;
      expect(await cache.get('k', () => Promise.reject(new Error('P2024')))).toBe('v1');
      expect(cache.has('k')).toBe(true);
    });

    it('without an expired copy (or one older than the limit) a full queue still answers busy', async () => {
      const cache = make<string>({ maxEntries: 100, maxLoads: 1, maxWaiting: 1, maxStaleMs: 600_000, staleRetryMs: 5_000 });
      await cache.get('old', () => Promise.resolve('v1'));
      now += 600_001;
      fill(cache, 2);
      await flush();
      await expect(cache.get('new', () => Promise.resolve('x'))).rejects.toBeInstanceOf(StoreCacheBusyError);
      await expect(cache.get('old', () => Promise.resolve('x'))).rejects.toBeInstanceOf(StoreCacheBusyError);
      expect(cache.has('old')).toBe(false);
    });
  });

  it('a failing load frees its slot for the next one', async () => {
    const cache = make<string>({ maxLoads: 1 });
    const first = cache.get('a', () => Promise.reject(new Error('P2024')));
    const second = cache.get('b', () => Promise.resolve('B'));
    await expect(first).rejects.toThrow('P2024');
    expect(await second).toBe('B');
    expect(cache.loading).toBe(0);
  });

  it('keys carry the currency, the trial mode, the page and the excluded sections, nothing else', () => {
    const q = { page: 1, excludeCategory: 'intl-cards,pc-keys' };
    const base = storeCacheKey('MRU', true, q);
    expect(storeCacheKey('USD', true, q)).not.toBe(base);
    expect(storeCacheKey('MRU', false, q)).not.toBe(base);
    expect(storeCacheKey('MRU', true, { ...q, page: 2 })).not.toBe(base);
    expect(storeCacheKey('MRU', true, { page: 1 })).not.toBe(base);
    // حقول أخرى (لو وصلت) لا تغيّر المفتاح: المتحكم يرفضها قبل ذلك
    expect(storeCacheKey('MRU', true, { ...q, search: 'x', limit: 5 } as typeof q)).toBe(base);
  });
});
