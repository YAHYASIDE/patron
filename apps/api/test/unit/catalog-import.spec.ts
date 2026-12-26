import { EXCLUDED, PER_GROUP, cleanName, importPlan, offerTitle } from '../../src/modules/providers/catalog-import';
import type { CensusOffer } from '../../src/modules/providers/catalog-census';

describe('إضافة كل ما يبيعه المورّد: الخطة', () => {
  const offer = (sku: string, patch: Partial<CensusOffer> = {}): CensusOffer => ({
    sku, productId: '10', productName: 'PUBG Mobile', offerName: `${sku} UC`, price: 1, currency: 'USD', inStock: true,
    needsPlayerId: true, needsServer: false, countryCompatibility: 'allowed', region: 'Global', category: 'Top Up', ...patch,
  });

  it('adds every sellable offer we do not have, at cost + 10%, the most we pay cost + 3%', () => {
    const plan = importPlan([offer('1', { price: 10 }), offer('2')], new Map(), new Set(), 100);
    expect(plan.count).toBe(2);
    expect(plan.groups[0].offers.find((o) => o.offerId === '1')).toMatchObject({ cost: 10, sell: 11, maxCost: 10.3 });
  });

  it('never re-adds a linked offer or one drafted before, and skips what cannot be sold', () => {
    const plan = importPlan(
      [offer('1'), offer('2'), offer('3', { inStock: false }), offer('4', { countryCompatibility: 'blocked' }), offer('5')],
      new Map([['1', 'our-p']]), new Set(['2']), 100,
    );
    expect(plan.groups.flatMap((g) => g.offers.map((o) => o.offerId))).toEqual(['5']);
  });

  it('a group we already sell copies our product (its game, player id field and picture)', () => {
    const plan = importPlan([offer('1'), offer('5'), offer('7', { productId: '20', productName: 'Steam', category: 'Gift Cards', needsPlayerId: false })],
      new Map([['1', 'our-pubg']]), new Set(), 100);
    expect(plan.groups.map((g) => [g.productName, g.modelProductId])).toEqual([['PUBG Mobile', 'our-pubg'], ['Steam', null]]);
  });

  it('an offer whose player id need differs from our product in that group is left out', () => {
    const plan = importPlan([offer('1'), offer('5', { needsPlayerId: false })], new Map([['1', 'our-pubg']]), new Set(), 100);
    expect(plan).toMatchObject({ count: 0, skipped: 1 });
  });

  it('adds at most a batch; the rest waits for the next one', () => {
    const plan = importPlan([offer('1'), offer('2'), offer('3')], new Map(), new Set(), 2);
    expect(plan).toMatchObject({ count: 2, total: 3, remaining: 1 });
  });

  it('names carry the card region, not «Global»', () => {
    expect(offerTitle({ offerName: '$10', region: 'US' })).toBe('$10 (US)');
    expect(offerTitle({ offerName: '60 UC', region: 'Global' })).toBe('60 UC');
    expect(offerTitle({ offerName: '$10 US', region: 'US' })).toBe('$10 US');
  });

  it('leaves out adult sites, payment and money-transfer vouchers, and crypto vouchers', () => {
    for (const n of ['Rewarble PayPal GLB', 'OnlyFans GLB', 'Binance ROW', 'Crypto Voucher (BTC) ROW', 'Skrill GLB', 'Visa Prepaid']) expect(EXCLUDED.test(n)).toBe(true);
    for (const n of ['Steam Wallet GLB', 'Roblox Game eCard GLB', 'TikTok GLB', 'PUBG Mobile', 'Spotify Premium', 'Google Play']) expect(EXCLUDED.test(n)).toBe(false);
    const plan = importPlan([offer('1', { productName: 'OnlyFans GLB' }), offer('2')], new Map(), new Set(), 100);
    expect(plan).toMatchObject({ count: 1, excluded: 1 });
  });

  it('takes at most a few dozen offers from one supplier product per batch, so a batch covers many brands', () => {
    const rows = Array.from({ length: PER_GROUP + 5 }, (_, i) => offer(String(i + 1)));
    expect(importPlan(rows, new Map(), new Set(), 1000)).toMatchObject({ count: PER_GROUP, remaining: 5 });
  });

  it('drops the generic region suffix from the brand name', () => {
    expect(cleanName('Steam Wallet GLB')).toBe('Steam Wallet');
    expect(cleanName('Binance Gift Card ROW')).toBe('Binance Gift Card');
  });
});
