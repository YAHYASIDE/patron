import { giftAmounts, giftPlan, giftSku } from '../../src/modules/providers/trial-gift-cards';

const card = (over: Record<string, unknown> = {}) => ({
  productId: 120,
  productName: 'Amazon US',
  senderCurrencyCode: 'USD',
  recipientCurrencyCode: 'USD',
  denominationType: 'FIXED',
  fixedRecipientToSenderDenominationsMap: { '25': 25, '50': 50 },
  discountPercentage: 2,
  senderFee: 0.5,
  brand: { brandName: 'Amazon' },
  country: { isoName: 'US' },
  ...over,
});

describe('Reloadly gift cards in trial mode', () => {
  it('turns each fixed amount into a hidden, manually delivered offer priced at cost + 10%', () => {
    const { offers, skipped } = giftPlan([card()], new Set(), '2026-12-18T00:00:00.000Z');
    expect(offers.map((o) => o.sku)).toEqual(['RLG-120-25', 'RLG-120-50']);
    const [o] = offers;
    // 25 − 2% + 0.5 = 25
    expect(o.cost).toBe(25);
    expect(o.sell).toBe(27.5);
    expect(o.maxCost).toBeLessThan(o.sell);
    expect(o.providerSku).toBe('gift:120:25');
    expect(o.metadata).toMatchObject({ trialOnly: { source: 'reloadly-giftcards' }, area: { code: 'US' } });
    expect((o.metadata.cardBrand as { key: string }).key).toBeTruthy();
    expect(skipped.excluded).toBe(0);
  });

  const range = (over: Record<string, unknown> = {}) => card({
    fixedRecipientToSenderDenominationsMap: null, denominationType: 'RANGE', recipientCurrencyCode: 'EUR',
    minRecipientDenomination: 5, maxRecipientDenomination: 100, recipientCurrencyToSenderCurrencyExchangeRate: 1.1,
    minSenderDenomination: 5.5, ...over,
  }) as any;

  it('builds round amounts for range cards from the exchange rate, when it matches the minimum amounts', () => {
    const { amounts, reason } = giftAmounts(range());
    expect(reason).toBeUndefined();
    expect(amounts.length).toBeGreaterThan(2);
    for (const a of amounts) expect(a.sender).toBeCloseTo(a.face * 1.1, 3);
  });

  it('skips a range card whose exchange rate is more than 5% away from its minimum amounts, or cannot be checked', () => {
    expect(giftAmounts(range({ minSenderDenomination: 6.0 }))).toEqual({ amounts: [], reason: 'fx_mismatch' }); // 1.2 vs 1.1
    expect(giftAmounts(range({ minSenderDenomination: 5.7 })).amounts.length).toBeGreaterThan(0); // 1.14: within 5%
    expect(giftAmounts(range({ minSenderDenomination: null }))).toEqual({ amounts: [], reason: 'fx_mismatch' });
  });

  it('never pairs fixed amounts by position: without the face→cost map the card is skipped', () => {
    const unmapped = card({ fixedRecipientToSenderDenominationsMap: null, fixedRecipientDenominations: [25, 50], fixedSenderDenominations: [50, 25] });
    expect(giftAmounts(unmapped as any)).toEqual({ amounts: [], reason: 'unmapped' });
    const { offers, skipped } = giftPlan([unmapped] as any, new Set(), 'now');
    expect(offers).toEqual([]);
    expect(skipped.unmapped).toBe(1);
  });

  it('prices cards already added (for repricing) instead of dropping them', () => {
    const { offers, existing } = giftPlan([card()], new Set([giftSku(120, 25)]), 'now');
    expect(offers.map((o) => o.sku)).toEqual(['RLG-120-50']);
    expect(existing).toEqual([expect.objectContaining({ sku: 'RLG-120-25', cost: 25, sell: 27.5 })]);
    expect(offers[0].metadata.reloadlyGift).toMatchObject({ sell: offers[0].sell });
  });

  it('skips payment cards, crypto, other account currencies, cards without amounts and those already added', () => {
    const rows = [
      card({ productId: 1, productName: 'Visa Prepaid Card US', brand: { brandName: 'Visa' } }),
      card({ productId: 2, productName: 'Binance USDT', brand: { brandName: 'Binance' } }),
      card({ productId: 3, senderCurrencyCode: 'EUR' }),
      card({ productId: 4, fixedRecipientToSenderDenominationsMap: null, recipientCurrencyToSenderCurrencyExchangeRate: null }),
      card({ productId: 5 }),
    ];
    const { offers, skipped } = giftPlan(rows as any, new Set([giftSku(5, 25)]), 'now');
    expect(offers.map((o) => o.sku)).toEqual(['RLG-5-50']);
    expect(skipped).toMatchObject({ excluded: 2, currency: 1, no_amounts: 1, taken: 1 });
  });

  it('writes decimal amounts safely in the SKU', () => {
    expect(giftSku(7, 12.5)).toBe('RLG-7-12_5');
  });
});
