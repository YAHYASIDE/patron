// التخطيط على أصغر هاتف وبأكبر خط: أي محتوى مقصوص يُفشل الاختبار.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:patron_admin/api/api_client.dart';
import 'package:patron_admin/api/models.dart';
import 'package:patron_admin/app.dart';
import 'package:patron_admin/auth/session.dart';
import 'package:patron_admin/auth/token_store.dart';

import 'widget_test.dart' show FakeBiometric, buildServices, fakeApi;

http.Response _json(Object body) =>
    http.Response(jsonEncode(body), 200, headers: {'content-type': 'application/json; charset=utf-8'});

Future<http.Response> _longApi(http.Request req) async {
  final path = req.url.path;
  if (path.endsWith('/admin/orders/attention')) {
    Map<String, Object> group(int count) => {
          'count': count,
          'items': [
            {
              'id': 'o$count',
              'orderNumber': 'PTN-20261226-000123',
              'total': '12345678',
              'currency': 'MRU',
              'minutes': 4000,
              'customer': 'محمد الأمين ولد سيدي محمد ولد الشيخ أحمد',
              'error': 'Provider returned an unexpected response',
            },
          ],
        };
    return _json({'total': 127, 'failed': group(57), 'lateDelivery': group(41), 'waitingTransfers': group(29), 'duplicatePayments': group(1)});
  }
  if (path.endsWith('/admin/bank-notices')) {
    return _json([
      {
        'id': 'b1',
        'sourceApp': 'com.example.very.long.bank.application.name',
        'text': 'Vous avez reçu 12345678 MRU de 22000001. Ref: TX1001',
        'amount': '12345678',
        'currency': 'MRU',
        'reference': 'TX1001-ABCDEFGHIJKLMNOP',
        'sender': '22000001',
        'confidence': 80,
        'status': 'NEW',
        'postedAt': '2026-12-01T10:00:00Z',
      },
    ]);
  }
  return fakeApi(req);
}

Future<AppServices> _services({bool locked = false}) async {
  final base = await buildServices(biometric: FakeBiometric(available: locked, succeed: false));
  final api = ApiClient(
    httpClient: MockClient(_longApi),
    baseUrl: () => 'https://api.test/api/v1',
    tokens: MemoryTokenStore(const TokenPair(accessToken: 'a', refreshToken: 'r')),
  );
  final session = SessionController(api: api, biometric: FakeBiometric(available: locked, succeed: false), settings: base.settings);
  return AppServices(settings: base.settings, api: api, session: session, bank: base.bank, openUrl: (_) async => true);
}

void _phone(WidgetTester tester, Size size, double textScale) {
  tester.view.physicalSize = size * 2;
  tester.view.devicePixelRatio = 2;
  tester.platformDispatcher.textScaleFactorTestValue = textScale;
  addTearDown(tester.view.reset);
  addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
}

void main() {
  for (final scale in [1.0, 1.3, 2.0]) {
    testWidgets('home and bank notices fit a 320 px phone at text x$scale', (tester) async {
      _phone(tester, const Size(320, 640), scale);
      final services = await _services();
      await tester.pumpWidget(PatronAdminApp(services: services));
      await services.session.init();
      await tester.pumpAndSettle();
      for (var i = 0; i < 8; i++) {
        await tester.drag(find.byType(Scrollable).first, const Offset(0, -350));
        await tester.pumpAndSettle();
      }
      await tester.tap(find.text('إشعارات البنك').last);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('long labels are not broken on a 320 px phone at text x2', (tester) async {
    _phone(tester, const Size(320, 640), 2.0);
    final services = await _services();
    await tester.pumpWidget(PatronAdminApp(services: services));
    await services.session.init();
    await tester.pumpAndSettle();
    final number = find.text('PTN-20261226-000123').first;
    await tester.scrollUntilVisible(number, 200, scrollable: find.byType(Scrollable).first);
    // سطر واحد: ارتفاع النص لا يتجاوز سطرًا بالخط المكبّر
    expect(tester.getSize(number).height, lessThan(48));

    await tester.tap(find.text('الإعدادات').last);
    await tester.pumpAndSettle();
    final title = find.text('نغمة «عاجل»');
    await tester.scrollUntilVisible(title, 200, scrollable: find.byType(Scrollable).last);
    final button = find.text('جرّب الصوت').first;
    expect(tester.getTopLeft(button).dy, greaterThan(tester.getBottomLeft(title).dy - 1));
    expect(tester.takeException(), isNull);
  });

  testWidgets('lock screen fits a landscape phone at large text', (tester) async {
    _phone(tester, const Size(740, 360), 2.0);
    final services = await _services(locked: true);
    await tester.pumpWidget(PatronAdminApp(services: services));
    await services.session.init();
    await tester.pumpAndSettle();
    expect(find.text('التطبيق مقفل'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
