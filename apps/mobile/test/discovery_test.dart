import 'package:flutter_test/flutter_test.dart';
import 'package:patron_mobile/main.dart';

void main() {
  test('الأغلفة المحلية تغطي الفئات الثماني', () {
    const names = ['PUBG', 'Ooredoo Tunisia', 'هدية', 'Mastercard', 'شاهد', 'أنغامي', 'Amazon', 'STAR NET'];
    for (var i = 0; i < names.length; i++) {
      final item = CatalogProduct(
        sku: 'PN-$i',
        name: names[i],
        price: '0',
        currency: 'MRU',
        available: false,
      );
      expect(coverFor(item), i);
    }
  });

  test('رصيد ستيم يأخذ غلاف ألعاب', () {
    const steam = CatalogProduct(sku: 'GC-STEAM', name: 'رصيد ستيم', price: '1', currency: 'MRU', available: true);
    expect(coverFor(steam), 0);
  });

  test('روابط الصور المسموحة ومسارات أدوات المتجر', () {
    for (final value in [
      null,
      '',
      'http://example.test/p.png',
      '//example.test/p.png',
      'data:image/png,abc',
      '/art/generic.svg',
    ]) {
      expect(catalogImage(value), isNull);
    }
    expect(catalogImage('/images/game.webp')?.host, Uri.parse(storeBase).host);
    expect(catalogImage('/uploads/cover.jpg')?.host, Uri.parse(apiBase).host);
    expect(StoreTool.guide.link, endsWith('/products?guide=1'));
    expect(StoreTool.photo.link, endsWith('/products?photo=1'));
  });

  test('رابط رصيد الهاتف يقود إلى شبكة البلد المختارة', () {
    final product = CatalogProduct.fromJson({
      'sku': 'SIM-216',
      'nameEn': 'Ooredoo Tunisia',
      'sellPrice': '20',
      'currency': 'MRU',
      'category': {'slug': 'intl-airtime'},
      'metadata': {
        'cardBrand': {'key': 'tn'},
        'area': {'code': 'OP45'},
      },
    });
    expect(product.link, endsWith('/airtime?c=tn&op=OP45'));
  });
}
