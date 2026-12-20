import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:patron_mobile/main.dart';

void main() {
  test('تحويل بيانات الكتالوج وعرض حالة التسليم الحقيقية', () {
    final page = CatalogPage.fromJson({
      'data': [
        {
          'sku': 'TEST-1',
          'nameAr': 'بطاقة تجريبية',
          'sellPrice': '15',
          'currency': 'MRU',
          'inStock': true,
          'deferredDelivery': true,
          'deferredMinutes': 60,
          'category': {'nameAr': 'البطاقات'},
        },
      ],
      'meta': {'pages': 2, 'total': 25},
    });
    expect(page.pages, 2);
    expect(page.total, 25);
    expect(page.products.single.priceLabel, '15 أوقية');
    expect(page.products.single.statusLabel, 'يُسلّم خلال 60 دقيقة');
    expect(page.products.single.link, endsWith('/products/TEST-1'));
  });

  testWidgets('عرض الكتالوج والبحث والتنقل دون طلبات حقيقية', (tester) async {
    final calls = <String>[];
    Future<CatalogPage> load({required String search, required String currency, required int page}) async {
      calls.add('$currency:$page:$search');
      return CatalogPage(products: [
        CatalogProduct(
          sku: 'TEST-$page',
          name: search.isEmpty ? 'بطاقة تجريبية $page' : 'نتيجة $search',
          price: '15',
          currency: currency,
          available: true,
        ),
      ], pages: 2, total: 25);
    }

    await tester.pumpWidget(PatronApp(loadProducts: load));
    await tester.pumpAndSettle();
    expect(find.text('بطاقة تجريبية 1'), findsOneWidget);
    expect(find.text('15 أوقية'), findsOneWidget);
    expect(find.text('متوفر'), findsOneWidget);
    expect(calls.last, 'MRU:1:');
    await tester.tap(find.text('التالي'));
    await tester.pumpAndSettle();
    expect(find.text('بطاقة تجريبية 2'), findsOneWidget);
    expect(calls.last, 'MRU:2:');
    await tester.enterText(find.byKey(const ValueKey('catalog-search')), 'Steam');
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pumpAndSettle();
    expect(find.text('نتيجة Steam'), findsOneWidget);
    expect(calls.last, 'MRU:1:Steam');
    await tester.tap(find.text('نتيجة Steam'));
    await tester.pumpAndSettle();
    expect(find.text('نسخ رابط المنتج'), findsOneWidget);
  });

  testWidgets('تظهر حالة الخطأ ويمكن إعادة التحميل', (tester) async {
    var attempts = 0;
    Future<CatalogPage> load({required String search, required String currency, required int page}) async {
      attempts++;
      if (attempts == 1) throw StateError('synthetic network error');
      return const CatalogPage(products: [], pages: 0, total: 0);
    }

    await tester.pumpWidget(PatronApp(loadProducts: load));
    await tester.pumpAndSettle();
    expect(find.text('إعادة المحاولة'), findsOneWidget);
    await tester.tap(find.text('إعادة المحاولة'));
    await tester.pumpAndSettle();
    expect(find.text('لا توجد منتجات مطابقة.'), findsOneWidget);
    expect(attempts, 2);
  });
}
