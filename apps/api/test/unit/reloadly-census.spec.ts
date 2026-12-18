import {
  brandKey, chunkLines, fixedPairs, GiftAggregator, isPrepaidCard, mauritaniaOperators, operatorRow, pageRows,
  ShopIndex, shopRow, unitCost, type RlGiftProduct,
} from '../../src/modules/providers/reloadly-census';

const gift = (over: Partial<RlGiftProduct> = {}): RlGiftProduct => ({
  productId: 1, productName: 'PlayStation Store US', global: false, senderFee: 0.5, discountPercentage: 2,
  denominationType: 'FIXED', recipientCurrencyCode: 'USD', senderCurrencyCode: 'USD',
  fixedRecipientDenominations: [10, 25], fixedSenderDenominations: [10, 25],
  brand: { brandId: 9, brandName: 'PlayStation' }, category: { name: 'Gaming' }, country: { isoName: 'US', name: 'United States' },
  ...over,
});

describe('reloadly-census: brand normalization', () => {
  it.each([
    ['Steam', 'steam-wallet'],
    ['PlayStation Network', 'playstation'],
    ['iTunes', 'apple'],
    ['Google Play', 'google-play'],
    ['Garena Free Fire', 'free-fire'],
    ['PUBG', 'pubg-mobile'],
    ['Xbox Live', 'xbox-intl'],
    ['Razer Gold', 'razer-gold'],
    ['Netflix', 'netflix'],
  ])('%s → %s', (name, key) => {
    expect(brandKey(name)).toBe(key);
  });

  it('empty names have no key', () => {
    expect(brandKey('')).toBeNull();
    expect(brandKey(undefined)).toBeNull();
  });

  it('detects prepaid Visa / Mastercard', () => {
    expect(isPrepaidCard(gift({ brand: { brandName: 'Visa' }, productName: 'Prepaid Visa USD' }))).toBe(true);
    expect(isPrepaidCard(gift({ brand: { brandName: 'Mastercard' } }))).toBe(true);
    expect(isPrepaidCard(gift())).toBe(false);
  });
});

describe('reloadly-census: cost math', () => {
  it('sender amount after discount, plus the flat fee and the fee percentage', () => {
    // 25 × 0.98 + 0.5 + 25 × 1% = 24.5 + 0.5 + 0.25
    expect(unitCost(25, { discountPercentage: 2, senderFee: 0.5, senderFeePercentage: 1 })).toBe(25.25);
    expect(unitCost(10, {})).toBe(10);
  });

  it('pairs fixed denominations from the map first, else the two arrays of equal length', () => {
    expect(fixedPairs(gift({ fixedRecipientToSenderDenominationsMap: { '100.0': 27.4, '50.0': 13.7 } })))
      .toEqual([{ face: 50, sender: 13.7 }, { face: 100, sender: 27.4 }]);
    expect(fixedPairs(gift())).toEqual([{ face: 10, sender: 10 }, { face: 25, sender: 25 }]);
    expect(fixedPairs(gift({ fixedSenderDenominations: [10] }))).toEqual([]);
  });
});

describe('reloadly-census: airtime rows', () => {
  it('keeps local fixed amounts, flags and the cost of one local unit', () => {
    const row = operatorRow({
      operatorId: 651, name: 'Mauritel Mauritania', bundle: false, data: false, pin: false, denominationType: 'RANGE',
      localMinAmount: 50, localMaxAmount: 5000, fx: { rate: 40, currencyCode: 'MRU' }, destinationCurrencyCode: 'MRU',
      senderCurrencyCode: 'USD', commission: 3, internationalDiscount: 3, localDiscount: 0,
    });
    expect(row).toMatchObject({ id: 651, type: 'RANGE', local: { min: 50, max: 5000 }, cur: 'MRU', fx: 40, costPerLocal: 0.025, commission: 3 });
    expect(operatorRow({ id: 2, localFixedAmounts: [100, 200], fixedAmounts: [2.5, 5] }).local).toEqual({ fixed: [100, 200] });
    expect(operatorRow({ id: 3, fixedAmounts: [2.5, 5], data: true })).toMatchObject({ local: null, senderFixed: [2.5, 5], data: true });
  });

  it('names which Mauritanian operators exist', () => {
    const rows = [operatorRow({ operatorId: 1, name: 'Mattel Mauritania' }), operatorRow({ operatorId: 2, name: 'Mauritel Mauritania Bundles', bundle: true })];
    const mr = mauritaniaOperators(rows);
    expect(mr.Mattel).toEqual([{ id: 1, name: 'Mattel Mauritania', bundle: false, data: false }]);
    expect(mr.Mauritel).toEqual([{ id: 2, name: 'Mauritel Mauritania Bundles', bundle: true, data: false }]);
    expect(mr.Chinguitel).toBe(false);
  });

  it('reads paged and plain array responses', () => {
    expect(pageRows({ content: [1, 2] })).toEqual([1, 2]);
    expect(pageRows([3])).toEqual([3]);
    expect(pageRows(null)).toEqual([]);
  });
});

describe('reloadly-census: shop rows and matching', () => {
  it('builds a row from metadata.cardBrand / area, else from the name and the SKU country', () => {
    expect(shopRow({
      sku: 'GD-1', nameEn: 'Steam Wallet (international) 100 AED', currency: 'USD', costPrice: '27.5', providerCost: '28.33',
      metadata: { cardBrand: { key: 'steam-wallet' }, area: { code: 'AE' } },
    })).toEqual({ sku: 'GD-1', brand: 'steam-wallet', face: 100, currency: 'AED', area: 'AE', cost: 27.5 });
    expect(shopRow({ sku: 'GC-APPLE-US-25', nameEn: 'Apple Gift Card $25', currency: 'USD', costPrice: 0, providerCost: '25.98', metadata: null }))
      .toEqual({ sku: 'GC-APPLE-US-25', brand: 'apple', face: 25, currency: 'USD', area: 'US', cost: 25.98 });
    // بلا قيمة أو بعملة غير الدولار: لا مقارنة
    expect(shopRow({ sku: 'X', nameEn: 'Netflix 1 month', currency: 'USD', costPrice: 5, providerCost: 5, metadata: null })).toBeNull();
    expect(shopRow({ sku: 'X', nameEn: 'Netflix $10', currency: 'MRU', costPrice: 5, providerCost: 5, metadata: null })).toBeNull();
  });

  it('prefers the same country, never matches another country, keeps the cheapest duplicate', () => {
    const idx = new ShopIndex();
    idx.add({ sku: 'A', brand: 'playstation', face: 10, currency: 'USD', area: 'US', cost: 9.9 });
    idx.add({ sku: 'B', brand: 'playstation', face: 10, currency: 'USD', area: 'US', cost: 9.7 });
    idx.add({ sku: 'C', brand: 'playstation', face: 10, currency: 'USD', area: 'GLOBAL', cost: 9.0 });
    idx.add({ sku: 'D', brand: 'playstation', face: 10, currency: 'USD', area: 'SA', cost: 8.0 });
    expect(idx.size).toBe(3);
    expect(idx.find('playstation', 'USD', 10, 'US', false)).toEqual({ row: expect.objectContaining({ sku: 'B' }), exact: true });
    // دولة لا منتج لها عندنا: المنطقة الواسعة فقط، مطابقة غير دقيقة
    expect(idx.find('playstation', 'USD', 10, 'GB', false)).toEqual({ row: expect.objectContaining({ sku: 'C' }), exact: false });
    expect(idx.find('playstation', 'USD', 25, 'US', false)).toBeNull();
  });
});

describe('reloadly-census: aggregation', () => {
  const index = () => {
    const idx = new ShopIndex();
    idx.add({ sku: 'PSN-10', brand: 'playstation', face: 10, currency: 'USD', area: 'US', cost: 10.4 });
    idx.add({ sku: 'PSN-25', brand: 'playstation', face: 25, currency: 'USD', area: 'US', cost: 24 });
    idx.add({ sku: 'GP-50', brand: 'google-play', face: 50, currency: 'TRY', area: 'TR', cost: 2 });
    idx.addBrand('netflix');
    return idx;
  };

  it('counts, compares and lists missing brands and prepaid cards', () => {
    const agg = new GiftAggregator(index());
    agg.add(gift()); // PSN 10 → 10×0.98+0.5 = 10.3 (أرخص)، PSN 25 → 25×0.98+0.5 = 25 (أغلى)
    agg.add(gift({
      productId: 2, productName: 'Google Play Turkey', brand: { brandName: 'Google Play' }, country: { isoName: 'TR' },
      denominationType: 'RANGE', recipientCurrencyCode: 'TRY', fixedRecipientDenominations: [], fixedSenderDenominations: [],
      minRecipientDenomination: 25, maxRecipientDenomination: 1000, recipientCurrencyToSenderCurrencyExchangeRate: 0.03,
      senderFee: 0, discountPercentage: 0, category: { name: 'Apps' },
    })); // 50 TRY → 1.5$ (أرخص من 2$)
    agg.add(gift({ productId: 3, productName: 'Visa Prepaid', brand: { brandName: 'Visa' }, global: true, country: null }));
    agg.add(gift({ productId: 4, productName: 'Netflix US', brand: { brandName: 'Netflix' } }));
    agg.add(gift({ productId: 5, productName: 'PSN EUR', senderCurrencyCode: 'EUR' }));
    const s = agg.summary();
    expect(s.giftcards.total).toBe(5);
    expect(s.giftcards.byCountry).toEqual({ US: 3, TR: 1, GLOBAL: 1 });
    expect(s.giftcards.byCategory).toEqual({ Gaming: 4, Apps: 1 });
    expect(s.visa).toHaveLength(1);
    expect(s.compare).toMatchObject({
      matched: 3, matchedExactCountry: 3, cheaperAtReloadly: 2, cheaperAtGamesDrop: 1, rangeMatched: 1, nonUsdSender: 1,
    });
    expect(s.compare.topCheaperAtReloadly.map((p) => p.gdSku)).toEqual(['GP-50', 'PSN-10']);
    expect(s.compare.topCheaperAtReloadly[0]).toMatchObject({ rl: 1.5, gd: 2, savingPct: 25 });
    expect(s.compare.topCheaperAtGamesDrop[0]).toMatchObject({ gdSku: 'PSN-25', rl: 25, gd: 24, savingPct: -4.17 });
    expect(s.compare.missingBrands.map((b) => b.key)).toEqual(['visa']);
    expect(s.compare.savingPct.all.median).toBe(0.96);
  });
});

describe('reloadly-census: log lines', () => {
  it('splits long lists into numbered lines under the limit', () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ i, pad: 'x'.repeat(100) }));
    const lines = chunkLines('reloadly visa', items, 1000);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(1000);
    expect(lines[0]).toMatch(/^reloadly visa \[1\/\d+\] \[/);
    const back = lines.flatMap((l) => JSON.parse(l.slice(l.indexOf('] [') + 2)));
    expect(back).toHaveLength(50);
    expect(chunkLines('reloadly airtime MR', [])).toEqual(['reloadly airtime MR []']);
  });
});
