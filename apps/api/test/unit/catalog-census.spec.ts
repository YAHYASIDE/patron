import { census, sellable, type CensusOffer } from '../../src/modules/providers/catalog-census';

describe('إحصاء كتالوج المورّد', () => {
  const offer = (sku: string, patch: Partial<CensusOffer> = {}): CensusOffer => ({
    sku, productName: 'PUBG Mobile', offerName: '60 UC', price: 1, currency: 'USD', inStock: true,
    needsPlayerId: true, needsServer: false, countryCompatibility: 'allowed', region: 'Global', platform: 'Mobile', category: 'Top Up', ...patch,
  });

  it('sellable: in stock, allowed in the shop country, in dollars, no server id, a real offer id', () => {
    expect(sellable(offer('1'))).toBe(true);
    expect(sellable(offer('999'))).toBe(false);
    expect(sellable(offer('1', { inStock: false }))).toBe(false);
    expect(sellable(offer('1', { countryCompatibility: 'blocked' }))).toBe(false);
    expect(sellable(offer('1', { currency: 'EUR' }))).toBe(false);
    expect(sellable(offer('1', { needsServer: true }))).toBe(false);
    expect(sellable(offer('1', { price: 0 }))).toBe(false);
  });

  it('counts what we could add: sellable, not linked yet, each offer once', () => {
    const res = census([
      offer('1'), offer('1'), offer('2'), offer('3', { inStock: false }),
      offer('4', { category: 'Gift Cards', productName: 'Steam', price: 50, region: 'US' }),
    ], new Set(['2']));
    expect(res).toMatchObject({
      total: 4, canSell: 3, alreadyLinked: 1, notLinked: 2, newProductGroups: 2,
      byCategory: { 'Top Up': 3, 'Gift Cards': 1 },
      newByCategory: { 'Top Up': 1, 'Gift Cards': 1 },
      notSellable: { out_of_stock: 1 },
      newPrices: { under5: 1, under20: 0, under100: 1, over100: 0 },
      newTopProducts: { 'PUBG Mobile': 1, Steam: 1 },
    });
  });
});

describe('brandCheck', () => {
  const { brandCheck } = jest.requireActual('../../src/modules/providers/catalog-census');
  const row = (sku: string, offerName: string, patch: Record<string, unknown> = {}) => ({
    sku, productId: '1', productName: offerName.split(' ')[0], offerName, price: 10, currency: 'USD', inStock: true,
    needsPlayerId: false, needsServer: false, countryCompatibility: 'allowed', region: 'Global', category: 'Gift Cards', ...patch,
  });

  it('counts each wanted brand by compatibility, with priced samples of what we can sell', () => {
    const res = brandCheck([
      row('1', 'Google Play USD 10', { region: 'United States', countryCompatibility: 'blocked' }),
      row('2', 'Google Play TRY 100', { price: 3 }),
      row('2', 'Google Play TRY 100'),
      row('3', 'Netflix 25 EUR', { inStock: false }),
      row('4', 'Steam Wallet USD 5'),
    ], new Set(['2']));
    expect(res['Google Play']).toMatchObject({ total: 2, sellable: 1, linked: 1, compat: { blocked: 1, allowed: 1 }, minPrice: 3, maxPrice: 3 });
    expect(res['Google Play'].samples).toEqual(['2 | Google Play TRY 100 | Global | $3']);
    expect(res.Netflix).toMatchObject({ total: 1, sellable: 0, compat: { out_of_stock: 1 } });
    expect(res.Snapchat.total).toBe(0);
  });
});
