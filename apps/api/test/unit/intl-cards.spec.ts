import { cardBrand, intlArea, intlNames, intlPlan, isIntlCard } from '../../src/modules/providers/intl-cards';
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
  it('the country in the offer name wins over a wide region (Other, Europe, Africa); a wide region stays when the name has none', () => {
    const steam = (sku: string, offerName: string, region: string) => card(sku, 'Steam Wallet', offerName, { region });
    const hn = steam('1', 'Steam Wallet USD 2 Gift Card HN - Steam - Other', 'Other / custom restrictions');
    expect(intlNames(hn)).toMatchObject({ nameAr: 'رصيد ستيم بعملات دولية 2$ (هندوراس)', nameEn: expect.stringMatching(/\(Honduras\)$/) });
    expect(intlNames(hn).description).toContain('بطاقة من هندوراس');
    expect(intlArea(hn)).toEqual({ code: 'HN', ar: 'هندوراس', en: 'Honduras', rank: 5 });
    // ثلاث «10$ (أفريقيا)» متطابقة كانت المغرب والجزائر ومصر
    const africa = ['MA', 'DZ', 'EG'].map((c, i) => steam(String(10 + i), `Steam Wallet USD 10 Gift Card ${c} - Steam - Africa`, 'AF'));
    expect(africa.map((o) => intlNames(o).nameAr)).toEqual([
      'رصيد ستيم بعملات دولية 10$ (المغرب)', 'رصيد ستيم بعملات دولية 10$ (الجزائر)', 'رصيد ستيم بعملات دولية 10$ (مصر)',
    ]);
    // أوروبا: النرويج وسويسرا وبلجيكا لا «(أوروبا)»
    expect(intlArea(steam('20', 'Steam Wallet NOK 500 Gift Card NO - Steam - Europe', 'Europe'))).toMatchObject({ code: 'NO', rank: 5 });
    expect(intlArea(steam('21', 'Steam Wallet CHF 5 Gift Card CH - Steam - Europe', 'Europe'))).toMatchObject({ code: 'CH', rank: 5 });
    expect(intlNames(steam('22', 'Steam Wallet EUR 10 Gift Card BE - Steam - Europe', 'Europe')).nameAr).toBe('رصيد ستيم بعملات دولية 10 يورو (بلجيكا)');
    // بطاقة أوروبية فعلًا تبقى «(أوروبا)»
    const eu = steam('23', 'Steam Wallet EUR 10 Gift Card EU - Steam - Europe', 'Europe');
    expect(intlNames(eu).nameAr).toBe('رصيد ستيم بعملات دولية 10 يورو (أوروبا)');
    expect(intlArea(eu)).toMatchObject({ code: 'EU', rank: 1 });
    // منطقة هي دولة أصلًا: لا تتغيّر
    expect(intlArea(card('24', 'Google Play US', 'Google Play USD 10 US', { region: 'US' }))).toMatchObject({ code: 'US' });
    // null: الاسم كما كان قبل قراءة الدولة (لمقارنة ما كتبه الاستيراد القديم)
    expect(intlNames(hn, null).nameAr).toBe('رصيد ستيم بعملات دولية 2$ (دول محددة)');
    // الخطة تحمل المنطقة الصحيحة لتُكتب في metadata.area
    expect(intlPlan([hn], new Set(), 5).offers[0].area).toMatchObject({ code: 'HN' });
  });
});
