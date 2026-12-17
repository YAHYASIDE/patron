import { supplierBrand, supplierNames } from '../../src/bootstrap/supplier-names';
import { areaOf } from '../../src/bootstrap/supplier-names';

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
});
