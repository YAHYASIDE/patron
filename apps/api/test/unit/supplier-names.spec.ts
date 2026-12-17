import { supplierBrand, supplierNames } from '../../src/bootstrap/supplier-names';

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
});
