import { cardBrand, intlNames, intlPlan, isIntlCard } from '../../src/modules/providers/intl-cards';
import type { CensusOffer } from '../../src/modules/providers/catalog-census';

/** بطاقات الدول الأخرى: ما يُضاف، وأسماؤه بالعربية مع الدولة. */
describe('intl cards', () => {
  const card = (sku: string, productName: string, offerName: string, patch: Partial<CensusOffer> = {}): CensusOffer => ({
    sku, productName, offerName, price: 10, currency: 'USD', inStock: true, needsPlayerId: false, needsServer: false,
    countryCompatibility: 'blocked', region: 'US', category: 'Gift Cards', ...patch,
  });

  it('cards the supplier does not accept for Mauritania; never money transfer, crypto or adult vouchers', () => {
    expect(isIntlCard(card('1', 'Google Play US', 'Google Play USD 10 US'))).toBe(true);
    expect(isIntlCard(card('2', 'Google Play US', 'Google Play USD 10 US', { countryCompatibility: 'allowed' }))).toBe(false);
    expect(isIntlCard(card('3', 'Rewarble PayPal GLB', 'Rewarble PayPal 10 USD'))).toBe(false);
    expect(isIntlCard(card('4', 'Binance ROW', 'Binance 10 USDT'))).toBe(false);
    expect(isIntlCard(card('5', 'Rewarble Spotify GLB', 'Rewarble Spotify 10 USD'))).toBe(true);
    expect(isIntlCard(card('6', 'Netflix EU', 'Netflix 25 EUR', { category: 'other' }))).toBe(false);
  });

  it('Arabic names with the country, and what account they need', () => {
    const n = intlNames(card('1', 'Google Play US', 'Google Play USD 10 US', { region: 'US' }));
    expect(n.nameAr).toBe('بطاقة جوجل بلاي 10$ (الولايات المتحدة)');
    expect(n.brandSlug).toBe('google-play');
    expect(n.description).toContain('تعمل بحساب من هذه الدولة');
    expect(intlNames(card('2', 'Netflix EU', 'Netflix 25 EUR', { region: 'Europe' })).nameAr).toBe('بطاقة نتفليكس 25 يورو (أوروبا)');
    expect(intlNames(card('3', 'Rewarble Spotify GLB', 'Rewarble Spotify 10 USD', { region: 'Global' })).nameAr).toBe('بطاقة سبوتيفاي 10$ (قسيمة Rewarble)');
  });

  it('known brands first, then the cheapest; never one added before', () => {
    const plan = intlPlan([
      card('1', 'Some Shop', 'Some Shop 5 USD', { price: 5 }),
      card('2', 'Netflix EU', 'Netflix 25 EUR', { price: 27 }),
      card('3', 'Google Play US', 'Google Play USD 10 US', { price: 10 }),
      card('4', 'Google Play US', 'Google Play USD 25 US', { price: 25 }),
    ], new Set(['4']), 2);
    expect(plan.offers.map((o) => o.offerId)).toEqual(['3', '2']);
    expect(plan).toMatchObject({ total: 4, remaining: 1 });
  });

  it('a brand for each card, without its country or value, so the shop shows one tile per brand', () => {
    const b = (productName: string) => cardBrand({ productName, offerName: productName });
    expect(b('Adidas Gift Card US')).toEqual({ key: 'adidas', ar: 'بطاقة أديداس', en: 'adidas gift card' });
    expect(b('Rewarble Netflix').key).toBe('netflix-rewarble');
    expect(b('Google Play USD 10 US').key).toBe('google-play');
    // علامة غير معروفة: اسم المورّد دون الدولة والفئة
    expect(b('Foo Market Gift Card Germany')).toEqual({ key: 'foo-market', ar: 'Foo Market', en: 'Foo Market' });
    expect(b('Foo Market eGift United Kingdom £25').key).toBe('foo-market');
  });
});
