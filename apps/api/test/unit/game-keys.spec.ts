import { isGameKey, keyArea, keyCountry, keyGame, keyNames, keysPlan, keysPriceCheck, keysPrune, keyTitle, PLATFORMS } from '../../src/modules/providers/game-keys';
import type { CensusOffer } from '../../src/modules/providers/catalog-census';
import type { FollowProduct } from '../../src/modules/providers/price-follow';

const follow = (patch: Partial<FollowProduct> = {}): FollowProduct => ({
  sellPrice: 11, discountPercent: null, fixed: [], lastCost: 10, providerCost: 10.3, locked: false, lockedStop: false, oldFreeze: false, ...patch,
});

/** مفاتيح الألعاب: الاختيار والأسماء والدفعات وفحص الأسعار من الكتالوج. */
describe('game keys', () => {
  const key = (sku: string, offerName: string, patch: Partial<CensusOffer> = {}): CensusOffer => ({
    sku, productName: offerName, offerName, price: 10, currency: 'USD', inStock: true, needsPlayerId: false, needsServer: false,
    countryCompatibility: 'blocked', region: 'Global', platform: 'Steam', category: 'other', ...patch,
  });
  const xbox = PLATFORMS.find((p) => p.code === 'XBOX')!;

  it('takes Steam, Xbox, EA and Ubisoft keys from any region (owner: customers use a VPN); never wallets, prepaid cards or adult games', () => {
    expect(isGameKey(key('1', 'Cyberpunk 2077 Steam CD Key'))).toBe(true);
    expect(isGameKey(key('2', 'Atomic Heart XBOX One / Xbox Series X|S CD Key', { platform: 'Xbox' }))).toBe(true);
    expect(isGameKey(key('3', 'FIFA 23 Origin CD Key', { platform: 'EA App' }))).toBe(true);
    expect(isGameKey(key('4', 'Steam Wallet USD 5', { category: 'Gift Cards' }))).toBe(false);
    expect(isGameKey(key('5', 'XBOX Live €30 Prepaid Card', { platform: 'Xbox' }))).toBe(false);
    expect(isGameKey(key('6', 'Hentai Girls Steam CD Key'))).toBe(false);
    expect(isGameKey(key('7', 'Elden Ring Steam CD Key', { inStock: false }))).toBe(false);
    expect(isGameKey(key('8', 'Some Game Key', { platform: 'Meta Quest' }))).toBe(false);
  });

  it('names: Arabic first, the platform and the region spelled out, a clear note for VPN', () => {
    expect(keyTitle('Cyberpunk 2077 Steam CD Key GLB')).toBe('Cyberpunk 2077');
    expect(keyTitle('Call of Duty: Modern Warfare 3 (2011) PC Steam CD Key')).toBe('Call of Duty: Modern Warfare 3 (2011)');
    expect(keyTitle('Call of Duty: Advanced Warfare Gold Edition AR XBOX One CD Key', xbox)).toBe('Call of Duty: Advanced Warfare Gold Edition');
    const n = keyNames({ offerName: 'Elden Ring Steam CD Key', region: 'EU' });
    expect(n.nameAr).toBe('مفتاح ستيم: Elden Ring (أوروبا)');
    expect(n.nameEn).toBe('Elden Ring — Steam key (EU)');
    expect(n.description).toContain('VPN');
    expect(keyNames({ offerName: 'Halo Infinite XBOX One CD Key', region: 'Global' }, xbox).nameAr).toBe('مفتاح إكس بوكس: Halo Infinite');
  });

  it('a batch: best-known games first, one offer per platform, game and region (the cheapest), never one added before', () => {
    const plan = keysPlan([
      key('1', 'Cheap Game Steam CD Key', { price: 1 }),
      key('2', 'Big Game Steam CD Key', { price: 40 }),
      key('3', 'Big Game Steam Key', { price: 35 }),
      key('4', 'Big Game XBOX One CD Key', { price: 30, platform: 'Xbox' }),
      key('5', 'Old Game Steam CD Key', { price: 20 }),
    ], new Set(['5']), 2);
    expect(plan.offers.map((o) => o.sku)).toEqual(['KEY-STEAM-3', 'KEY-XBOX-4']);
    expect(plan.offers[0]).toMatchObject({ cost: 35, sell: 38.5 });
    expect(plan).toMatchObject({ total: 5, remaining: 1 });
  });

  it('quality: no random keys, no unknown game at a high price, no price far above the same game elsewhere', () => {
    const rows = [
      key('1', '€100 (full game) Steam CD Key', { price: 70 }),
      key('2', '1 Moment Of Time: Silentville Steam CD Key', { price: 178 }),
      key('3', 'Tiny Indie Steam CD Key', { price: 4 }),
      key('4', 'Elden Ring Steam CD Key', { price: 30 }),
      key('5', 'Elden Ring Deluxe Edition Steam CD Key', { region: 'EU', price: 45 }),
      key('6', 'Elden Ring RU/CIS Steam CD Key', { region: 'RU', price: 120 }),
    ];
    expect(keysPlan(rows, new Set(), 10).offers.map((o) => o.offerId).sort()).toEqual(['3', '4', '5']);
    // ما أُضيف قبل الفحص يُخفى؛ ما أخفاه المالك بنفسه لا يُلمس
    const link = (id: string, isActive = true, pausedByUs = false) => ({ productId: 'p' + id, providerSku: id, maxCost: 999, isActive, pausedByUs, price: follow() });
    expect(keysPrune(rows, [link('1'), link('2', false, true), link('3'), link('6', false), link('9')])).toEqual(['p1', 'p2']);
  });

  it('price check from the catalog: pause what ran out, raise the selling price of what rose, stop only a locked price at cost', () => {
    const ctx = { rates: new Map([['USD', 1]]), steps: new Map<string, number>(), minMarginPercent: 5 };
    const l = (id: string, isActive: boolean, pausedByUs: boolean, patch: Partial<FollowProduct> = {}) =>
      ({ productId: 'p' + id, providerSku: id, maxCost: 10.3, isActive, pausedByUs, price: follow(patch) });
    const res = keysPriceCheck(
      [
        key('1', 'A', { price: 10 }), key('2', 'B', { price: 20 }), key('3', 'C', { inStock: false }), key('5', 'E', { price: 5 }),
        key('6', 'F', { price: 5 }), key('7', 'G', { price: 11 }), key('8', 'H', { price: 9 }), key('9', 'I', { price: 12 }),
        key('10', 'J', { price: 40 }),
      ],
      [
        l('1', true, false), // السعر نفسه
        l('2', true, false), // تضاعف: يُرفع سعر البيع ولا يُوقف
        l('3', true, false), // نفد
        l('4', true, false), // اختفى
        l('5', false, true, { lastCost: 5 }), // أوقفه فحص سابق ثم رجع
        l('6', false, false), // أخفاه المالك
        l('7', true, false, { locked: true }), // مجمّد وبلغت التكلفة سعر البيع
        l('8', true, false), // انخفض
        l('9', false, true, { locked: true, lockedStop: true }), // مجمّد وموقوف وما زالت التكلفة فوق سعر البيع
        l('10', true, false), // قفز 4 أضعاف: لا يُرفع، يتوقف وينتظر المالك
      ],
      ctx,
    );
    expect(res.pause).toEqual(['p3', 'p4']);
    expect(res.resume).toEqual(['p5']);
    expect(res.stop).toEqual([
      { productId: 'p7', cost: 11, sellUsd: 11, kind: 'locked', lastCost: 10 },
      { productId: 'p10', cost: 40, sellUsd: 11, kind: 'jump', lastCost: 10 },
    ]);
    expect(res.raise).toEqual([{ productId: 'p2', sellPrice: 22, fixed: [], from: 11, cost: 20, lastCost: 10 }]);
    expect(res.costs.map((c) => c.productId)).toEqual(['p2', 'p7', 'p8', 'p9', 'p10']);
    expect(res.limits).toEqual([{ productId: 'p2', providerCost: 20.6 }]);
    expect(res.dropped).toBe(1);
  });

  it('one game for all its keys: every platform, region and edition under the game name', () => {
    expect(keyGame(key('1', 'Elden Ring Steam CD Key'))).toEqual({ key: 'elden-ring', ar: 'Elden Ring', en: 'Elden Ring' });
    expect(keyGame(key('2', 'ELDEN RING Deluxe Edition EU Steam CD Key')).key).toBe('elden-ring');
    expect(keyGame(key('3', 'Elden Ring XBOX One CD Key', { platform: 'Xbox' })).key).toBe('elden-ring');
    expect(keyGame(key('4', 'Call of Duty: Black Ops 6 - Vault Edition XBOX Series X|S CD Key', { platform: 'Xbox' }))).toMatchObject({
      key: 'call-of-duty-black-ops-6-vault',
    });
  });
  it('the country written before the platform wins over a wide region; game names that look like codes do not', () => {
    const other = (sku: string, offerName: string, patch: Partial<CensusOffer> = {}) =>
      key(sku, offerName, { platform: 'Xbox', region: 'Other / custom restrictions', ...patch });
    const ca = other('1', 'Mafia: The Omertà Collection CA XBOX One / Xbox Series X|S CD Key');
    expect(keyCountry(ca, xbox)).toMatchObject({ code: 'CA', ar: 'كندا' });
    expect(keyNames(ca, xbox)).toMatchObject({ nameAr: 'مفتاح إكس بوكس: Mafia: The Omertà Collection (كندا)', nameEn: 'Mafia: The Omertà Collection — Xbox key (Canada)' });
    expect(keyArea(ca)).toMatchObject({ code: 'CA', rank: 5 });
    expect(keyNames(ca, xbox, null).nameAr).toBe('مفتاح إكس بوكس: Mafia: The Omertà Collection (دول محددة)');
    const steam = PLATFORMS.find((p) => p.code === 'STEAM')!;
    expect(keyCountry(key('2', 'Death Stranding 2: On the Beach BR PC Steam CD Key', { region: 'Other / custom restrictions' }), steam)).toMatchObject({ code: 'BR' });
    expect(keyCountry(other('3', 'Call of Duty: Black Ops 6 Vault Edition UK XBOX One / Xbox Series X|S CD Key', { region: 'Europe' }), xbox)).toMatchObject({ code: 'GB' });
    expect(keyCountry(other('4', 'Grand Theft Auto VI Xbox Series X|S CD Key'), xbox)).toBeNull();
    expect(keyCountry(key('5', 'MY HERO ACADEMIA: All\'s Justice PC Steam CD Key', { region: 'Other / custom restrictions' }), steam)).toBeNull();
    expect(keyCountry(key('6', 'Marvel\'s Spider-Man 2 NA PC Steam CD Key', { region: 'Other / custom restrictions' }), steam)).toBeNull();
    expect(keyCountry(other('7', 'Grand Theft Auto VI US Xbox Series X|S CD Key', { region: 'AU' }), xbox)).toBeNull();
    // «… CA XBOX» و«… US XBOX» بمنطقة «Other» مفتاحان لا واحد
    const plan = keysPlan([ca, other('8', 'Mafia: The Omertà Collection US XBOX One / Xbox Series X|S CD Key', { price: 12 })], new Set(), 10);
    expect(plan.offers.map((o) => o.area.code).sort()).toEqual(['CA', 'US']);
  });
});
