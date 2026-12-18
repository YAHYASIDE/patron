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

  it('builds round amounts for range cards from the exchange rate', () => {
    const amounts = giftAmounts(card({
      fixedRecipientToSenderDenominationsMap: null, denominationType: 'RANGE', recipientCurrencyCode: 'EUR',
      minRecipientDenomination: 5, maxRecipientDenomination: 100, recipientCurrencyToSenderCurrencyExchangeRate: 1.1,
    }) as any);
    expect(amounts.length).toBeGreaterThan(2);
    for (const a of amounts) expect(a.sender).toBeCloseTo(a.face * 1.1, 3);
  });

  it('skips payment cards, crypto, other account currencies, cards without amounts and those already added', () => {
    const rows = [
      card({ productId: 1, productName: 'Visa Prepaid Card US', brand: { brandName: 'Visa' } }),
      card({ productId: 2, productName: 'Binance USDT', brand: { brandName: 'Binance' } }),
      card({ productId: 3, senderCurrencyCode: 'EUR' }),
      card({ productId: 4, fixedRecipientToSenderDenominationsMap: null }),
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
