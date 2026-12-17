import { isSteamKey, keyNames, keysPlan, keysPriceCheck, keyTitle } from '../../src/modules/providers/steam-keys';
import type { CensusOffer } from '../../src/modules/providers/catalog-census';

/** مفاتيح ألعاب ستيم: الاختيار والأسماء والدفعات وفحص الأسعار من الكتالوج. */
describe('steam keys', () => {
  const key = (sku: string, offerName: string, patch: Partial<CensusOffer> = {}): CensusOffer => ({
    sku, productName: offerName, offerName, price: 10, currency: 'USD', inStock: true, needsPlayerId: false, needsServer: false,
    countryCompatibility: 'blocked', region: 'Global', platform: 'Steam', category: 'other', ...patch,
  });

  it('takes Steam keys from any region (owner: customers use a VPN), never wallets, adult games or other platforms', () => {
    expect(isSteamKey(key('1', 'Cyberpunk 2077 Steam CD Key'))).toBe(true);
    expect(isSteamKey(key('2', 'Steam Wallet USD 5', { category: 'Gift Cards' }))).toBe(false);
    expect(isSteamKey(key('3', 'Hentai Girls Steam CD Key'))).toBe(false);
    expect(isSteamKey(key('4', 'FIFA 23 Origin CD Key', { platform: 'EA App' }))).toBe(false);
    expect(isSteamKey(key('5', 'Elden Ring Steam CD Key', { inStock: false }))).toBe(false);
  });

  it('names: Arabic first, the region spelled out, a clear note for VPN', () => {
    expect(keyTitle('Cyberpunk 2077 Steam CD Key GLB')).toBe('Cyberpunk 2077');
    expect(keyTitle('Wizard time! Steam CD Key GLB')).toBe('Wizard time!');
    const n = keyNames({ offerName: 'Elden Ring Steam CD Key', region: 'EU' });
    expect(n.nameAr).toBe('مفتاح ستيم: Elden Ring (أوروبا)');
    expect(n.nameEn).toBe('Elden Ring — Steam key (EU)');
    expect(n.description).toContain('VPN');
    expect(keyNames({ offerName: 'Portal 2 Steam CD Key', region: 'Global' }).nameAr).toBe('مفتاح ستيم: Portal 2');
  });

  it('a batch: dearest first, one offer per game and region (the cheapest), never one added before', () => {
    const plan = keysPlan([
      key('1', 'Cheap Game Steam CD Key', { price: 1 }),
      key('2', 'Big Game Steam CD Key', { price: 40 }),
      key('3', 'Big Game Steam Key', { price: 35 }),
      key('4', 'Mid Game Steam CD Key', { price: 9 }),
      key('5', 'Old Game Steam CD Key', { price: 50 }),
    ], new Set(['5']), 2);
    expect(plan.offers.map((o) => o.offerId)).toEqual(['3', '4']);
    expect(plan.offers[0]).toMatchObject({ cost: 35, sell: 38.5 });
    expect(plan).toMatchObject({ total: 5, remaining: 1 });
  });

  it('price check from the catalog: pause what ran out or went above max cost, bring back only what it paused', () => {
    const res = keysPriceCheck(
      [key('1', 'A', { price: 10 }), key('2', 'B', { price: 20 }), key('3', 'C', { inStock: false }), key('5', 'E', { price: 5 }), key('6', 'F', { price: 5 })],
      [
        { productId: 'p1', providerSku: '1', maxCost: 10.3, isActive: true, pausedByUs: false },
        { productId: 'p2', providerSku: '2', maxCost: 10.3, isActive: true, pausedByUs: false },
        { productId: 'p3', providerSku: '3', maxCost: 10.3, isActive: true, pausedByUs: false },
        { productId: 'p4', providerSku: '4', maxCost: 10.3, isActive: true, pausedByUs: false },
        { productId: 'p5', providerSku: '5', maxCost: 10.3, isActive: false, pausedByUs: true },
        { productId: 'p6', providerSku: '6', maxCost: 10.3, isActive: false, pausedByUs: false },
      ],
    );
    expect(res.pause).toEqual(['p2', 'p3', 'p4']);
    expect(res.resume).toEqual(['p5']);
  });
});
