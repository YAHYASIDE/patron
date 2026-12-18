import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SupplierBoardService } from '../../src/modules/providers/supplier-board.service';
import { SupplierBoardController } from '../../src/modules/providers/supplier-board.controller';
import { RELOADLY_CENSUS_KEY, type Pair } from '../../src/modules/providers/reloadly-census';

/** نص الاستعلام من استدعاء $queryRaw كقالب (strings, ...values). */
const sqlOf = (call: unknown[]) => {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  return Prisma.sql(strings, ...values).text;
};

const pair = (over: Partial<Pair> = {}): Pair => ({
  brand: 'steam-wallet', name: 'Steam US 10', face: 10, cur: 'USD', country: 'US', rl: 9, gd: 10, savingPct: 10, exact: true, rlId: 1, gdSku: 'GD-1',
  ...over,
});

describe('SupplierBoardService', () => {
  let prisma: any;
  let setup: any;
  let service: SupplierBoardService;

  beforeEach(() => {
    prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      provider: { findUnique: jest.fn() },
      systemSetting: { findMany: jest.fn().mockResolvedValue([]) },
    };
    setup = { status: jest.fn().mockResolvedValue({ connected: true, balance: { balance: 12, currency: 'USD' } }) };
    service = new SupplierBoardService(prisma, setup);
  });

  it('builds the supplier cards from stored data only (no supplier call)', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([
      { id: 'g', code: 'gamesdrop', name: 'GamesDrop', isActive: true, isHealthy: true, lastHealthCheckAt: null, balance: new Prisma.Decimal('15.5'),
        currency: 'USD', dailyLimit: new Prisma.Decimal(20), sandbox: null, links: BigInt(80), selling: BigInt(60), spentToday: new Prisma.Decimal('3.25'), failedToday: BigInt(1) },
      { id: 'f', code: 'fazercards', name: 'FazerCards', isActive: false, isHealthy: false, lastHealthCheckAt: null, balance: new Prisma.Decimal(0),
        currency: null, dailyLimit: null, sandbox: true, links: BigInt(0), selling: BigInt(0), spentToday: null, failedToday: BigInt(0) },
    ]);
    const rows = await service.board();
    expect(rows[0]).toMatchObject({ code: 'gamesdrop', balance: 15.5, dailyLimit: 20, linkedProducts: 80, sellingProducts: 60, spentToday: 3.25, failedToday: 1, legacy: false, sandbox: false });
    expect(rows[1]).toMatchObject({ legacy: true, dailyLimit: null, spentToday: 0, sandbox: true });
    expect(setup.status).not.toHaveBeenCalled();
    // صرف اليوم بالحساب نفسه الذي يطبّقه حد الصرف اليومي
    expect(sqlOf(prisma.$queryRaw.mock.calls[0])).toContain(`"responseBody"->>'unitPrice'`);
  });

  it('404s an unknown supplier', async () => {
    prisma.provider.findUnique.mockResolvedValue(null);
    await expect(service.overview('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('gathers one supplier: status, catalog stats, products, attempts and 7/30-day stats', async () => {
    prisma.provider.findUnique.mockResolvedValue({ id: 'r', code: 'reloadly', name: 'Reloadly', baseUrl: 'x', isActive: true, priority: 100, createdAt: new Date() });
    prisma.systemSetting.findMany.mockResolvedValue([{ key: RELOADLY_CENSUS_KEY, value: { at: '2026-12-18', sandbox: false, visa: [] } }]);
    prisma.$queryRaw.mockImplementation((strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = Prisma.sql(strings, ...values).text;
      if (text.includes('GROUP BY c.slug')) return Promise.resolve([{ slug: 'phone-intl', nameAr: 'رصيد الدول', total: BigInt(10), selling: BigInt(7), hidden: BigInt(3) }]);
      if (text.includes('AS "linkOff"')) {
        return Promise.resolve([{ total: BigInt(10), selling: BigInt(7), hidden: BigInt(3), linkOff: BigInt(0), locked: BigInt(1), flags: [0, 0, 1, 2, 0, 0].map(BigInt) }]);
      }
      if (text.includes(`'airtimeHeld'->>'reason'`)) return Promise.resolve([{ reason: 'low_balance', n: BigInt(2) }]);
      if (text.includes('NOT pr."isActive"\n        ORDER BY')) {
        return Promise.resolve([{ id: 'p1', sku: 'AIR-1', nameAr: 'رصيد', metadata: { airtimeHeld: { reason: 'low_balance' }, big: 'x' }, updatedAt: new Date() }]);
      }
      if (text.includes('LIMIT 20') && text.includes('provider_calls')) {
        return Promise.resolve([{ id: 'c1', success: false, errorCode: 'E1', cost: new Prisma.Decimal('4.5'), orderNumber: 'PTN-1' }]);
      }
      if (text.includes('AS ok7')) {
        return Promise.resolve([{ ok7: BigInt(5), failed7: BigInt(1), spend7: new Prisma.Decimal(20), ok30: BigInt(9), failed30: BigInt(2), spend30: new Prisma.Decimal(40), lastOkAt: null }]);
      }
      return Promise.resolve([]);
    });

    const out = await service.overview('r');
    expect(setup.status).toHaveBeenCalledWith('r');
    expect(prisma.systemSetting.findMany.mock.calls[0][0].where.key.in).toContain(RELOADLY_CENSUS_KEY);
    expect(out.status).toMatchObject({ connected: true });
    expect(out.catalog).toMatchObject({ kind: 'reloadly', census: { at: '2026-12-18', visa: 0 } });
    expect(out.products).toMatchObject({
      total: 10, selling: 7, hidden: 3, priceLocked: 1,
      stopFlags: { airtimeGone: 1, airtimeHeld: 2, keyPaused: 0 },
      airtimeHeldReasons: [{ reason: 'low_balance', count: 2 }],
      byCategory: [{ slug: 'phone-intl', total: 10, selling: 7, hidden: 3 }],
    });
    // لا تُعاد metadata كاملة للمتوقف، بل السبب فقط
    expect(out.products.stoppedSample[0]).toEqual(expect.objectContaining({ sku: 'AIR-1', stop: { flag: 'airtimeHeld', reason: 'low_balance' } }));
    expect(out.products.stoppedSample[0]).not.toHaveProperty('metadata');
    expect(out.attempts[0]).toMatchObject({ errorCode: 'E1', cost: 4.5 });
    expect(out.stats).toEqual({ days7: { ok: 5, failed: 1, spend: 20 }, days30: { ok: 9, failed: 2, spend: 40 }, lastOkAt: null });
    // آخر المحاولات لا تقرأ أجسام الطلب (بيانات الزبون)
    const attemptsSql = prisma.$queryRaw.mock.calls.map(sqlOf).find((t: string) => t.includes('LIMIT 20') && t.includes('provider_calls'));
    expect(attemptsSql).not.toMatch(/c\."requestBody"\s*(,|AS)/);
  });

  it('still answers when the supplier status check fails, and skips settings for a legacy supplier', async () => {
    prisma.provider.findUnique.mockResolvedValue({ id: 'f', code: 'fazercards', name: 'FazerCards', baseUrl: 'x', isActive: false, priority: 1, createdAt: new Date() });
    setup.status.mockRejectedValue(new Error('no key'));
    const out = await service.overview('f');
    expect(out.status).toBeNull();
    expect(out.provider.legacy).toBe(true);
    expect(out.catalog).toEqual({ kind: 'other' });
    expect(prisma.systemSetting.findMany).not.toHaveBeenCalled();
    expect(out.products.total).toBe(0);
  });

  describe('compare', () => {
    function mockCompare(opts: { liveTotal: number; live?: unknown[]; census?: unknown; products?: unknown[] }) {
      prisma.$queryRaw.mockImplementation((strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = Prisma.sql(strings, ...values).text;
        if (text.startsWith('SELECT count(*) AS n FROM (SELECT pr.id')) return Promise.resolve([{ n: BigInt(opts.liveTotal) }]);
        if (text.includes('percentile_cont')) {
          return Promise.resolve([{ k: 'reloadly', n: BigInt(1), avg: 6, med: 6 }, { k: 'all', n: BigInt(1), avg: 6, med: 6 }]);
        }
        if (text.includes('FROM system_settings')) return Promise.resolve(opts.census === undefined ? [] : [opts.census]);
        if (text.includes('pr.sku = ANY')) return Promise.resolve(opts.products ?? []);
        if (text.includes('json_agg')) return Promise.resolve(opts.live ?? []);
        return Promise.resolve([]);
      });
    }

    it('lists live rows first then the scan rows, labelled, with both summaries', async () => {
      mockCompare({
        liveTotal: 1,
        live: [{ id: 'p1', sku: 'GC-APPLE-US-25', nameAr: 'آبل', brand: 'apple', area: 'US',
          suppliers: [{ code: 'reloadly', name: 'Reloadly', cost: 23.5, currency: 'USD' }, { code: 'gamesdrop', name: 'GamesDrop', cost: 25, currency: 'USD' }] }],
        census: { at: '2026-12-18T10:00:00Z', sandbox: false, compare: {
          matched: 40, cheaperAtReloadly: 25, cheaperAtGamesDrop: 10, equal: 5, savingPct: { all: { avg: 3, median: 2 } },
          topCheaperAtReloadly: [pair(), pair({ gdSku: 'GD-LINKED' })], topCheaperAtGamesDrop: [pair({ gdSku: 'GD-3', rl: 12, gd: 10, savingPct: -20 })],
          missingBrands: [{ key: 'shahid' }],
        } },
        products: [{ id: 'p9', sku: 'GD-1', nameAr: 'ستيم 10', both: false }, { id: 'p8', sku: 'GD-LINKED', nameAr: 'x', both: true }],
      });
      const out = await service.compare({ page: 1 });
      expect(out.liveTotal).toBe(1);
      expect(out.scanTotal).toBe(2); // GD-LINKED صار مربوطًا بالاثنين فيظهر في الحي فقط
      expect(out.total).toBe(3);
      expect(out.rows.map((r) => [r.source, r.sku])).toEqual([['live', 'GC-APPLE-US-25'], ['scan', 'GD-3'], ['scan', 'GD-1']]);
      expect(out.rows[0]).toMatchObject({ cheapest: 'reloadly', savingPct: 6 });
      expect(out.rows[2]).toMatchObject({ name: 'ستيم 10', productId: 'p9' });
      expect(out.summary.live).toMatchObject({ matched: 1, cheaperAt: { reloadly: 1 } });
      expect(out.summary.scan).toMatchObject({ at: '2026-12-18T10:00:00Z', matched: 40, cheaperAtReloadly: 25, missingBrands: [{ key: 'shahid' }] });
      expect(out.filters).toEqual({ brands: ['steam-wallet'], countries: ['US'] });
    });

    it('does not query live rows on a page past them, and works before any census', async () => {
      mockCompare({ liveTotal: 0 });
      const out = await service.compare({ page: 2, cheaper: 'gamesdrop' });
      expect(out.rows).toEqual([]);
      expect(out.summary.scan).toBeNull();
      expect(out.page).toBe(2);
      const texts = prisma.$queryRaw.mock.calls.map(sqlOf);
      expect(texts.some((t: string) => t.includes('json_agg'))).toBe(false);
      expect(texts.some((t: string) => t.includes('pr.sku = ANY'))).toBe(false);
      // مرشّح «الأرخص» يصل إلى الاستعلام الحي
      const count = prisma.$queryRaw.mock.calls.find((c: unknown[]) => sqlOf(c).startsWith('SELECT count(*) AS n'));
      expect(Prisma.sql(...(count as [TemplateStringsArray, ...unknown[]])).values).toContain('gamesdrop');
    });
  });
});

describe('SupplierBoardController', () => {
  it('delegates to the service', async () => {
    const board = { board: jest.fn().mockResolvedValue(['b']), compare: jest.fn().mockResolvedValue('c'), overview: jest.fn().mockResolvedValue('o') };
    const controller = new SupplierBoardController(board as any);
    expect(await controller.list()).toEqual(['b']);
    expect(await controller.compare({ brand: 'apple', page: 2 })).toBe('c');
    expect(board.compare).toHaveBeenCalledWith({ brand: 'apple', page: 2 });
    expect(await controller.overview('id-1')).toBe('o');
    expect(board.overview).toHaveBeenCalledWith('id-1');
  });
});
