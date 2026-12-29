import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CompareQueryDto } from '../../src/modules/providers/dto/supplier-board.dto';
import { CENSUS_KEY } from '../../src/modules/providers/catalog-census';
import { RELOADLY_CENSUS_KEY, type Pair } from '../../src/modules/providers/reloadly-census';
import {
  AIRTIME_SETTING_KEY, BULK_SETTING_KEY, IMPORT_SETTING_KEY, catalogKeysFor, catalogStats, cheapestOf, compareHavingSql, compareWhereSql,
  filterPairs, liveRow, liveSummary, pageWindow, scanPairs, scanRow, stopReasonOf,
} from '../../src/modules/providers/supplier-board';

const pair = (over: Partial<Pair> = {}): Pair => ({
  brand: 'steam-wallet', name: 'Steam US 10', face: 10, cur: 'USD', country: 'US', rl: 9, gd: 10, savingPct: 10, exact: true, rlId: 1, gdSku: 'GD-1',
  ...over,
});

/** الدوال الصافية للوحة المورّدين ومقارنة الأسعار. */
describe('supplier-board', () => {
  describe('stopReasonOf', () => {
    it('reads the most important stop flag and its reason', () => {
      expect(stopReasonOf({ keyPaused: { at: 'x' }, priceJumpStop: { at: 'y' } })).toEqual({ flag: 'priceJumpStop', reason: null });
      expect(stopReasonOf({ airtimeHeld: { reason: 'low_balance' } })).toEqual({ flag: 'airtimeHeld', reason: 'low_balance' });
      expect(stopReasonOf({ autoFrozen: true })).toEqual({ flag: 'autoFrozen', reason: null });
    });

    it('is null for a product the owner hid, cleared flags, or no metadata', () => {
      expect(stopReasonOf(null)).toBeNull();
      expect(stopReasonOf([])).toBeNull();
      expect(stopReasonOf({ priceLocked: { at: 'x' } })).toBeNull();
      expect(stopReasonOf({ keyPaused: null, lockedStop: false })).toBeNull();
    });
  });

  describe('catalog stats', () => {
    it('knows which settings carry each supplier catalog', () => {
      expect(catalogKeysFor('gamesdrop')).toEqual([CENSUS_KEY, BULK_SETTING_KEY, IMPORT_SETTING_KEY]);
      expect(catalogKeysFor('reloadly')).toEqual([RELOADLY_CENSUS_KEY, AIRTIME_SETTING_KEY]);
      expect(catalogKeysFor('fazercards')).toEqual([]);
      expect(catalogStats('fazercards', {})).toEqual({ kind: 'other' });
    });

    it('shapes the GamesDrop census and bulk sections, trimming long lists', () => {
      const newTopProducts = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${i}`, i]));
      const out = catalogStats('gamesdrop', {
        [CENSUS_KEY]: { at: '2026-12-17', total: 98500, canSell: 22000, alreadyLinked: 80, notLinked: 21920, byCategory: { 'Top Up': 5 }, newTopProducts },
        [BULK_SETTING_KEY]: { at: '2026-12-18', keys: { created: 3000, total: 18000, remaining: 15000, extra: 1 }, intl: { created: 5000 }, paused: 2 },
      });
      expect(out.kind).toBe('gamesdrop');
      if (out.kind !== 'gamesdrop') return;
      expect(out.census).toMatchObject({ total: 98500, canSell: 22000, notLinked: 21920, byCategory: { 'Top Up': 5 } });
      expect(Object.keys(out.census!.newTopProducts)).toHaveLength(15);
      expect(out.census!.newTopProducts.p39).toBe(39);
      expect(out.bulk).toMatchObject({ keys: { created: 3000, total: 18000, remaining: 15000 }, intl: { created: 5000 }, paused: 2 });
      expect(out.bulk!.keys).not.toHaveProperty('extra');
      expect(out.lastImport).toBeNull();
    });

    it('shapes the Reloadly census without the long lists', () => {
      const out = catalogStats('reloadly', {
        [RELOADLY_CENSUS_KEY]: {
          at: '2026-12-18', sandbox: true, operatorsByCountry: { total: 900, countries: 150, byCountry: { MR: 3 } },
          airtime: { MR: [{}, {}], ML: [] }, giftcards: { total: 3000, brands: 400, topBrands: { a: 1 } }, visa: [{}, {}, {}],
          compare: { matched: 120, cheaperAtReloadly: 70, topCheaperAtReloadly: [pair()], missingBrands: Array.from({ length: 50 }, () => ({})) },
          errors: ['x'],
        },
        [AIRTIME_SETTING_KEY]: { at: '2026-12-18', operators: 400, countries: 90, created: 10, huge: [1] },
      });
      if (out.kind !== 'reloadly') throw new Error('kind');
      expect(out.census).toMatchObject({ sandbox: true, operators: { total: 900 }, airtimeCountries: { MR: 2, ML: 0 }, visa: 3, errors: 1 });
      expect(out.census!.giftcards).toEqual({ total: 3000, brands: 400, byCountry: {}, byCategory: {} });
      expect(out.census!.compare).toEqual({ matched: 120, cheaperAtReloadly: 70 });
      expect(out.census!.missingBrands).toHaveLength(15);
      expect(out.airtime).toEqual({ at: '2026-12-18', operators: 400, countries: 90, created: 10 });
    });

    it('is empty (not an error) before any census ran', () => {
      expect(catalogStats('reloadly', {})).toEqual({ kind: 'reloadly', census: null, airtime: null });
    });
  });

  describe('SQL builders', () => {
    it('always excludes deleted products and adds only the filters given', () => {
      const plain = compareWhereSql({});
      expect(plain.text).toBe('pr."deletedAt" IS NULL');
      expect(plain.values).toEqual([]);
      const all = compareWhereSql({ search: '50%_off', brand: 'Steam-Wallet', country: 'us' });
      expect(all.text).toContain('pr."nameAr" ILIKE $1');
      expect(all.values).toEqual(['%50\\%\\_off%', '%50\\%\\_off%', '%50\\%\\_off%', 'steam-wallet', '%steam wallet%', 'US', '%-US-%']);
    });

    it('requires two suppliers, and a real price gap for the cheaper filter', () => {
      expect(compareHavingSql({}).text).toBe('count(*) >= 2');
      const h = compareHavingSql({ cheaper: 'reloadly' });
      expect(h.text).toContain('array_agg(v.code ORDER BY pp."providerCost" ASC');
      expect(h.values).toEqual(['reloadly']);
    });
  });

  describe('pageWindow', () => {
    it('reads live rows first, then the scan rows', () => {
      expect(pageWindow(1, 30, 45)).toEqual({ page: 1, liveOffset: 0, liveLimit: 30, scanOffset: 0, scanLimit: 0 });
      expect(pageWindow(2, 30, 45)).toEqual({ page: 2, liveOffset: 30, liveLimit: 15, scanOffset: 0, scanLimit: 15 });
      expect(pageWindow(3, 30, 45)).toEqual({ page: 3, liveOffset: 45, liveLimit: 0, scanOffset: 15, scanLimit: 30 });
      expect(pageWindow(1, 30, 0)).toEqual({ page: 1, liveOffset: 0, liveLimit: 0, scanOffset: 0, scanLimit: 30 });
      expect(pageWindow(0, 30, 0).page).toBe(1);
    });
  });

  describe('rows', () => {
    it('finds the cheapest supplier and the saving against the dearest', () => {
      expect(cheapestOf([
        { code: 'gamesdrop', name: 'G', cost: 10, currency: 'USD' },
        { code: 'reloadly', name: 'R', cost: 8, currency: 'USD' },
      ])).toEqual({ cheapest: 'reloadly', savingPct: 20 });
      // تعادل
      expect(cheapestOf([
        { code: 'a', name: 'a', cost: 5, currency: 'USD' }, { code: 'b', name: 'b', cost: 5.001, currency: 'USD' },
      ]).cheapest).toBeNull();
      // عملتان مختلفتان: لا مقارنة
      expect(cheapestOf([
        { code: 'a', name: 'a', cost: 5, currency: 'USD' }, { code: 'b', name: 'b', cost: 4, currency: 'EUR' },
      ])).toEqual({ cheapest: null, savingPct: null });
      expect(cheapestOf([{ code: 'a', name: 'a', cost: 5, currency: 'USD' }])).toEqual({ cheapest: null, savingPct: null });
    });

    it('builds a live row, taking the country from the SKU when metadata has none', () => {
      const row = liveRow({
        id: 'p1', sku: 'GC-APPLE-US-25', nameAr: 'آبل 25', brand: 'apple', area: null,
        suppliers: [{ code: 'reloadly', name: 'Reloadly', cost: '23.5', currency: 'USD' }, { code: 'gamesdrop', name: 'GamesDrop', cost: '25', currency: null }],
      });
      expect(row).toMatchObject({ source: 'live', productId: 'p1', country: 'US', cheapest: 'reloadly', savingPct: 6 });
      expect(row.costs.map((c) => c.cost)).toEqual([23.5, 25]);
      expect(liveRow({ id: 'p2', sku: 'X', nameAr: 'x', brand: null, area: null, suppliers: null }).costs).toEqual([]);
    });

    it('builds a scan row with our product name when we have it', () => {
      const row = scanRow(pair(), { id: 'p9', nameAr: 'ستيم 10' });
      expect(row).toMatchObject({ source: 'scan', productId: 'p9', name: 'ستيم 10', face: 10, faceCurrency: 'USD', cheapest: 'reloadly', savingPct: 10, exact: true });
      expect(scanRow(pair(), undefined)).toMatchObject({ productId: null, name: 'Steam US 10' });
    });

    it('collects each stored pair once and drops products already linked to both suppliers', () => {
      const compare = {
        topCheaperAtReloadly: [pair(), pair(), pair({ gdSku: 'GD-2' }), { bad: true }],
        topCheaperAtGamesDrop: [pair({ gdSku: 'GD-3', rl: 12, gd: 10, savingPct: -20 })],
      };
      expect(scanPairs(compare, new Set()).map((p) => p.gdSku)).toEqual(['GD-1', 'GD-2', 'GD-3']);
      expect(scanPairs(compare, new Set(['GD-2'])).map((p) => p.gdSku)).toEqual(['GD-1', 'GD-3']);
      expect(scanPairs(null, new Set())).toEqual([]);
    });

    it('filters stored pairs by text (incl. our name), brand, country and the cheaper side', () => {
      const pairs = [pair(), pair({ gdSku: 'GD-3', brand: 'apple', country: 'TR', rl: 12, gd: 10 })];
      const names = new Map([['GD-3', 'بطاقة آبل تركيا']]);
      expect(filterPairs(pairs, { search: 'آبل' }, names).map((p) => p.gdSku)).toEqual(['GD-3']);
      expect(filterPairs(pairs, { brand: 'steam-wallet' }, names)).toHaveLength(1);
      expect(filterPairs(pairs, { country: 'tr' }, names)[0].gdSku).toBe('GD-3');
      expect(filterPairs(pairs, { cheaper: 'reloadly' }, names)[0].gdSku).toBe('GD-1');
      expect(filterPairs(pairs, { cheaper: 'gamesdrop' }, names)[0].gdSku).toBe('GD-3');
    });

    it('summarises the live rows', () => {
      expect(liveSummary([
        { k: 'reloadly', n: BigInt(3), avg: 5, med: 4 },
        { k: 'equal', n: 1, avg: 0, med: 0 },
        { k: 'all', n: BigInt(4), avg: '3.756', med: 3.5 },
      ])).toEqual({ matched: 4, cheaperAt: { reloadly: 3, equal: 1 }, equal: 1, savingPct: { avg: 3.76, median: 3.5 } });
      expect(liveSummary([{ k: 'all', n: 0, avg: null, med: null }])).toEqual({ matched: 0, cheaperAt: {}, equal: 0, savingPct: { avg: null, median: null } });
    });
  });
});

describe('CompareQueryDto', () => {
  const props = async (plain: object) =>
    (await validate(plainToInstance(CompareQueryDto, plain), { whitelist: true, forbidNonWhitelisted: true })).map((e) => e.property);

  it('accepts the page filters, the page number as a query string', async () => {
    expect(await props({ search: 'steam', brand: 'steam-wallet', country: 'us', cheaper: 'reloadly', page: '2' })).toEqual([]);
    expect(await props({ country: 'GLOBAL' })).toEqual([]);
    expect(await props({})).toEqual([]);
  });

  it('refuses junk', async () => {
    expect(await props({ brand: 'Steam Wallet', country: 'USA', cheaper: 'both', page: '0', extra: 1 }))
      .toEqual(expect.arrayContaining(['brand', 'country', 'cheaper', 'page', 'extra']));
  });
});
