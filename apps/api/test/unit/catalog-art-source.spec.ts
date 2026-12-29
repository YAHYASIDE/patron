import { reloadlyLogo } from '../../src/modules/providers/reloadly-art';
import { isGeneratedArt, resolveCatalogArt, steamAppId } from '../../src/modules/catalog/catalog-art-source';

describe('مصادر الصور الحقيقية', () => {
  const generated = '/art/pc-key.svg';
  it('يبحث في دليل Steam بالأسماء المطابقة ويحافظ على رقم الجزء', () => {
    expect(steamAppId('Cyberpunk 2077')).toBe(1091500);
    expect(steamAppId('Witcher 3 غير موجود')).toBeNull();
    expect(steamAppId('Half-Life 2')).toBe(220);
    expect(steamAppId('')).toBeNull();
    expect(steamAppId('     ™  ')).toBeNull();
    expect(steamAppId('Portal 2')).not.toBe(steamAppId('Portal'));
  });
  it('يصلح فئات المنتجات والمجموعة نفسها باستعمال الاسم الإنجليزي الدقيق', () => {
    expect(resolveCatalogArt({ nameEn: 'Cyberpunk 2077 — Steam key', imageUrl: generated, sku: 'KEY-STEAM-1' }))
      .toBe('https://cdn.akamai.steamstatic.com/steam/apps/1091500/header.jpg');
    expect(resolveCatalogArt({ nameEn: 'unknown', metadata: { cardBrand: { en: 'Hogwarts Legacy' } } }, 'pc-keys'))
      .toBe('https://cdn.akamai.steamstatic.com/steam/apps/990080/header.jpg');
    expect(resolveCatalogArt({ nameEn: 'Cyberpunk 2077', imageUrl: generated }, 'intl-cards')).toBe(generated);
    expect(resolveCatalogArt({ nameEn: 'Cyberpunk 2078', imageUrl: generated }, 'pc-keys')).toBe(generated);
  });
  it('يفضّل الصورة الأصلية من المورّد عندما تتطابق العلامة', () => {
    expect(resolveCatalogArt({ game: { nameEn: 'PUBG Mobile' }, nameEn: 'PUBG Mobile 60 UC' }, 'games'))
      .toBe('https://gamesdrop.io/uploads/pubg_mobile_topup_85494690da.png');
    expect(resolveCatalogArt({ nameEn: 'Hollow Knight' }, 'pc-keys')).toContain('shared.akamai.steamstatic.com');
    expect(resolveCatalogArt({ nameEn: 'Hollow Knight Silksong غير موجود' }, 'pc-keys')).toBeNull();
    expect(resolveCatalogArt({ nameEn: 'PUBG Mobile' }, 'mobile-topup')).toContain('gamesdrop.io');
    expect(resolveCatalogArt({ nameEn: 'PUBG Mobile 2' }, 'games')).toBeNull();
  });
  it('يحترم الصور الموجودة ولا يغير السجلات أو أنواع البيانات الغريبة', () => {
    for (const existing of ['/uploads/owner.webp', 'https://example.com/brand.png']) {
      expect(isGeneratedArt(existing)).toBe(false);
      expect(resolveCatalogArt({ nameEn: 'Cyberpunk 2077', imageUrl: existing }, 'pc-keys')).toBe(existing);
    }
    expect(isGeneratedArt('https://store.example/art/sup-gift.svg')).toBe(true);
    expect(resolveCatalogArt({ imageUrl: generated, metadata: [] })).toBe(generated);
    expect(resolveCatalogArt({ nameEn: 'toString', metadata: 'invalid' }, 'games')).toBeNull();
  });
});

describe('صور Reloadly من المصدر', () => {
  // لا تُجرى أي عملية شبكة أو شراء في الاختبار.
  const gift = 'https://cdn.reloadly.com/giftcards/5daa2b8b-b1ad-4ca6-a34d-a7ce3c14dfaf.jpg';
  const operator = 'https://s3.amazonaws.com/rld-operator/76827a06-2b87-4408-877c-c454e1574bc4-size-3.png';
  it('لا يقبل إلا رابط الصورة الموثقة من CDN المورد', () => {
    expect(reloadlyLogo([gift], 'gift')).toBe(gift);
    expect(reloadlyLogo([operator], 'airtime')).toBe(operator);
    expect(reloadlyLogo([gift], 'airtime')).toBeNull();
    expect(reloadlyLogo(['https://cdn.reloadly.com.evil.test/giftcards/img.png'], 'gift')).toBeNull();
    expect(reloadlyLogo(['https://cdn.reloadly.com/giftcards/img.png?token=secret'], 'gift')).toBeNull();
    expect(reloadlyLogo(null, 'gift')).toBeNull();
  });
});
