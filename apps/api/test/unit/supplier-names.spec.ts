import { supplierBrand, supplierNames } from '../../src/bootstrap/supplier-names';
import { areaOf, countryInName } from '../../src/bootstrap/supplier-names';

/** أسماء منتجات المورّد بالعربية على أمثلة من كتالوجه الحقيقي. */
describe('supplierNames', () => {
  const ar = (label: string, offer: string) => supplierNames(supplierBrand(label), label, offer).nameAr;

  it('reads the brand by prefix, longest first', () => {
    expect(supplierBrand('Steam Wallet - PHP')?.slug).toBe('steam-wallet');
    expect(supplierBrand('Nobody Sells This')).toBeNull();
  });

  it('money: dollars as 10$, other currencies by their Arabic name', () => {
    expect(ar('Steam Wallet', 'Steam Wallet AED 100 Gift Card - Steam - Global')).toBe('رصيد ستيم بعملات دولية 100 درهم إماراتي');
    expect(ar('Roblox Game eCard', 'Roblox Game eCard $25 - Other - Global')).toBe('بطاقة روبلوكس 25$');
  });

  it('units come before money, so two packs never share a name', () => {
    expect(ar('PUBG Mobile', '720 UC (GLOBAL)')).toBe('ببجي موبايل 720 شدة');
  });

  it('an unknown brand keeps its own name and the offer text', () => {
    expect(supplierNames(null, 'Steam', '$20 (US)')).toEqual({ nameAr: 'Steam 20$', nameEn: 'Steam $20' });
  });

  it('activation areas: global, Europe and the rest of the world first, then each country by its code (for its flag)', () => {
    expect(areaOf(null)).toEqual({ code: 'GLOBAL', ar: 'عالمي', en: 'Global', rank: 0 });
    expect(areaOf('GLB')).toMatchObject({ code: 'GLOBAL', rank: 0 });
    expect(areaOf('EU')).toMatchObject({ code: 'EU', ar: 'أوروبا', rank: 1 });
    expect(areaOf('Rest of World')).toMatchObject({ code: 'ROW', rank: 2 });
    expect(areaOf('RU/CIS')).toMatchObject({ code: 'CIS', rank: 3 });
    expect(areaOf('AU')).toEqual({ code: 'AU', ar: 'أستراليا', en: 'Australia', rank: 5 });
    expect(areaOf('United States')).toMatchObject({ code: 'US', ar: 'الولايات المتحدة', rank: 5 });
    expect(areaOf('Turkey')).toMatchObject({ code: 'TR', rank: 5 });
    // المناطق الواسعة لا تأخذ رمز دولة: NA ناميبيا وME الجبل الأسود
    expect(areaOf('North America')).toMatchObject({ code: 'NAMERICA', rank: 3 });
    expect(areaOf('NA')).toMatchObject({ code: 'NAMERICA', rank: 3 });
    expect(areaOf('Middle East')).toMatchObject({ code: 'MIDEAST', rank: 3 });
    expect(areaOf('Namibia')).toMatchObject({ code: 'NA', rank: 5 });
    expect(areaOf('Other / custom restrictions')).toMatchObject({ code: 'OTHER', ar: 'دول محددة', rank: 9 });
    expect(areaOf('Atlantis Islands')).toMatchObject({ code: 'ATLANTIS-ISLANDS', ar: 'Atlantis Islands', rank: 8 });
  });
  // أسماء عروض حقيقية من كتالوج GamesDrop: الدولة في الاسم والمنطقة «Other» أو قارة
  it('reads the country the supplier writes in the offer name', () => {
    const code = (name: string) => countryInName(name)?.code ?? null;
    expect(countryInName('Steam Wallet USD 2 Gift Card HN - Steam - Other')).toEqual({ code: 'HN', ar: 'هندوراس', en: 'Honduras', rank: 5 });
    expect(countryInName('Steam Wallet USD 10 Gift Card MA - Steam - Africa')).toMatchObject({ code: 'MA', ar: 'المغرب' });
    expect(countryInName('Steam Wallet USD 10 Gift Card DZ - Steam - Africa')).toMatchObject({ code: 'DZ', ar: 'الجزائر' });
    expect(countryInName('Steam Wallet USD 10 Gift Card EG - Steam - Africa')).toMatchObject({ code: 'EG', ar: 'مصر' });
    expect(countryInName('Steam Wallet NOK 500 Gift Card NO - Steam - Europe')).toMatchObject({ code: 'NO', ar: 'النرويج' });
    expect(countryInName('Steam Wallet CHF 5 Gift Card CH - Steam - Europe')).toMatchObject({ code: 'CH', ar: 'سويسرا' });
    expect(countryInName('Steam Wallet EUR 10 Gift Card BE - Steam - Europe')).toMatchObject({ code: 'BE', ar: 'بلجيكا' });
    // أشكال أخرى: الرمز قبل «Activation Code» أو «Key» أو «Gift Card»، واختصارات ثلاثية
    expect(code('Steam Wallet Card C$50 CA Activation Code - Steam - Other')).toBe('CA');
    expect(code('Nintendo eShop Prepaid Card MXN 200 MX Key - Nintendo - Other')).toBe('MX');
    expect(code('Uber R$100 BR Gift Card - Other - Other')).toBe('BR');
    expect(code('Steam Wallet GBP 5 Gift Card UK  - Steam - Europe')).toBe('GB');
    expect(code('Amazon 250 AED Gift Card UAE - Other - Asia')).toBe('AE');
    expect(code('PlayStation Network Card $10 QAT - PlayStation - Asia')).toBe('QA');
    expect(code('PlayStation Network Card $60 KUW - PlayStation - Other')).toBe('KW');
    expect(code('Xbox Live US $10')).toBe('US');
    // آخر رمز يغلب كلمات تشبه الرموز: «Rakuten TV» و«EA Play» و«PC»
    expect(code('Rakuten TV GBP 10 Gift Card UK - Other - Europe')).toBe('GB');
    expect(code('Fortnite CHF 50 PC Epic Games Gift Card CH - Epic Games - Europe')).toBe('CH');
    expect(code('EA Play $15 Gift Card US - EA App - Other')).toBe('US');
    // بلا دولة: تبقى المنطقة الواسعة
    expect(code('Steam Wallet EUR 6 Gift Card EU - Steam - Europe')).toBeNull();
    expect(code('Roblox Game eCard $25 NA - Other - Other')).toBeNull();
    expect(code('PlayStation Network Card 30 CHF - PlayStation - Other')).toBeNull();
    expect(code('Razer Gold PIN 10 USD')).toBeNull();
    expect(code('PUBG Mobile 1500 + 300 UC')).toBeNull();
    expect(code('EA Play $15 Gift Card')).toBeNull();
    expect(code('Vodafone 10 GB Data')).toBeNull();
    expect(code('Rewarble Temu $10 Gift Card - Other - Other')).toBeNull();
  });
});
