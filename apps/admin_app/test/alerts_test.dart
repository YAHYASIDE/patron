import 'dart:convert';
import 'dart:math';
import 'dart:ui' as ui;

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:patron_admin/alerts/alert_center.dart';
import 'package:patron_admin/alerts/alert_platform.dart';
import 'package:patron_admin/alerts/alert_rules.dart';
import 'package:patron_admin/alerts/touch_feedback.dart';
import 'package:patron_admin/api/api_client.dart';
import 'package:patron_admin/api/models.dart';
import 'package:patron_admin/app.dart';
import 'package:patron_admin/auth/biometric.dart';
import 'package:patron_admin/auth/session.dart';
import 'package:patron_admin/auth/token_store.dart';
import 'package:patron_admin/bank/bank_sync.dart';
import 'package:patron_admin/bank/listener_channel.dart';
import 'package:patron_admin/bank/notice_queue.dart';
import 'package:patron_admin/screens/settings_screen.dart';
import 'package:patron_admin/settings.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// منصة تنبيهات وهمية تسجّل ما طُلب منها.
class RecordingAlerts implements AlertPlatform {
  final calls = <String>[];
  final notified = <Map<String, Object>>[];
  NotifyPermission perm = NotifyPermission.granted;

  @override
  bool get supported => true;
  @override
  Future<PlayResult> play({required bool urgent}) async {
    calls.add('play:${urgent ? 'urgent' : 'normal'}');
    return PlayResult.played;
  }

  @override
  Future<void> vibrate({required bool urgent}) async => calls.add('vibrate:${urgent ? 'urgent' : 'normal'}');
  @override
  Future<void> click() async => calls.add('click');
  @override
  Future<void> notify({
    required int id,
    required String channel,
    required String title,
    required String body,
    int count = 1,
  }) async {
    calls.add('notify:$channel');
    notified.add({'id': id, 'channel': channel, 'title': title, 'body': body, 'count': count});
  }

  @override
  Future<void> cancel(int id) async => calls.add('cancel:$id');
  @override
  Future<NotifyPermission> permission() async => perm;
  @override
  Future<NotifyPermission> requestPermission() async {
    calls.add('request');
    return perm = NotifyPermission.granted;
  }

  @override
  Future<void> openSettings() async => calls.add('settings');
}

StaffNotice notice(String id,
        {StaffPriority priority = StaffPriority.normal, String type = 'order.new', int remind = 0, bool read = false}) =>
    StaffNotice(
      id: id,
      type: type,
      priority: priority,
      title: 'عنوان $id',
      body: 'نص $id',
      link: '/orders/$id',
      createdAt: DateTime(2026, 12, 18, 10),
      readAt: read ? DateTime(2026, 12, 18, 11) : null,
      remindCount: remind,
    );

StaffNoticePage page(List<StaffNotice> data) =>
    StaffNoticePage(data: data, unread: data.where((n) => n.unread).length, open: data.length);

Future<AppSettings> freshSettings([Map<String, Object> initial = const {}]) async {
  SharedPreferences.setMockInitialValues(initial);
  return AppSettings(await SharedPreferences.getInstance());
}

ApiClient fakeApi({List<String>? opened}) => ApiClient(
      httpClient: MockClient((req) async {
        if (req.url.path.endsWith('/read')) opened?.add(req.url.path);
        return http.Response(jsonEncode({'data': [], 'unread': 0, 'open': 0}), 200,
            headers: {'content-type': 'application/json'});
      }),
      baseUrl: () => 'https://api.test/api/v1',
      tokens: MemoryTokenStore(TokenPair(accessToken: 'a-${Random().nextInt(99)}', refreshToken: 'r')),
    );

void main() {
  group('الأولوية ← القناة', () {
    test('HIGH وURGENT عاجلان، NORMAL وLOW عاديان', () {
      expect(levelFor(notice('a', priority: StaffPriority.urgent)), AlertLevel.urgent);
      expect(levelFor(notice('b', priority: StaffPriority.high)), AlertLevel.urgent);
      expect(levelFor(notice('c', priority: StaffPriority.normal)), AlertLevel.normal);
      expect(levelFor(notice('d', priority: StaffPriority.low, type: 'support.message')), AlertLevel.normal);
    });

    test('الأنواع المالية والحرجة عاجلة حتى بأولوية عادية', () {
      for (final t in ['payment.pending', 'wallet.topup', 'refund.pending', 'order.failed', 'backup.failed', 'db.size']) {
        expect(levelFor(notice(t, type: t)), AlertLevel.urgent, reason: t);
      }
      expect(levelFor(notice('x', type: 'order.new')), AlertLevel.normal);
      expect(levelFor(notice('y', type: 'system.error')), AlertLevel.normal);
    });

    test('القناة: عاجل/عادي، والصامتة أثناء الكتم أو بعد إطفاء الأصوات', () {
      expect(channelFor(AlertLevel.urgent, soundsOn: true, muted: false), AlertChannels.urgent);
      expect(channelFor(AlertLevel.normal, soundsOn: true, muted: false), AlertChannels.normal);
      expect(channelFor(AlertLevel.urgent, soundsOn: true, muted: true), AlertChannels.silent);
      expect(channelFor(AlertLevel.urgent, soundsOn: false, muted: false), AlertChannels.silent);
      // معرّفات جديدة لا تتكرر (أندرويد لا يغيّر صوت قناة قائمة).
      expect({AlertChannels.urgent, AlertChannels.normal, AlertChannels.silent}.length, 3);
    });

    test('الجديد غير المقروء فقط، العاجل أولًا', () {
      final p = page([
        notice('n1'),
        notice('u1', priority: StaffPriority.urgent),
        notice('r1', read: true),
        notice('old'),
      ]);
      final fresh = freshNotices(p, {seenKey(notice('old'))});
      expect(fresh.map((n) => n.id), ['u1', 'n1']);
    });
  });

  group('حفظ الإعدادات', () {
    test('المفاتيح الثلاثة مفعّلة افتراضيًا وتبقى بعد إعادة الفتح', () async {
      final s = await freshSettings();
      expect(s.touchSounds, isTrue);
      expect(s.alertSounds, isTrue);
      expect(s.vibration, isTrue);
      await s.setTouchSounds(false);
      await s.setAlertSounds(false);
      await s.setVibration(false);
      final again = AppSettings(await SharedPreferences.getInstance());
      expect(again.touchSounds, isFalse);
      expect(again.alertSounds, isFalse);
      expect(again.vibration, isFalse);
    });

    test('الكتم المؤقت ساعة واحدة ثم ينتهي وحده', () async {
      final s = await freshSettings();
      final now = DateTime(2026, 12, 18, 14);
      expect(s.isMuted(now), isFalse);
      await s.muteForAnHour(now);
      expect(s.isMuted(now.add(const Duration(minutes: 59))), isTrue);
      expect(s.isMuted(now.add(const Duration(minutes: 61))), isFalse);
      await s.unmute();
      expect(s.isMuted(now), isFalse);
    });

    test('الخروج يمسح ما رآه التطبيق من تنبيهات', () async {
      final s = await freshSettings();
      await s.saveSeenNotices(['a#0']);
      expect(s.seenNotices, {'a#0'});
      await s.clearHomeSnapshot();
      expect(s.seenNotices, isNull);
    });
  });

  group('مركز التنبيهات', () {
    late AppSettings settings;
    late RecordingAlerts platform;
    late DateTime now;
    late AlertCenter center;
    late List<AlertArrival> arrivals;
    late List<String> opened;

    setUp(() async {
      settings = await freshSettings();
      platform = RecordingAlerts();
      now = DateTime(2026, 12, 18, 12);
      opened = [];
      center = AlertCenter(
        settings: settings,
        api: fakeApi(opened: opened),
        platform: platform,
        openUrl: (_) async => true,
        clock: () => now,
      );
      arrivals = [];
      center.arrivals.listen(arrivals.add);
    });

    tearDown(() => center.dispose());

    test('أول تحميل لا يرنّ، والجديد بعده يرنّ ويظهر الشريط', () async {
      await center.ingest(page([notice('old', priority: StaffPriority.urgent)]));
      await pumpEventQueue();
      expect(platform.calls, isEmpty);
      expect(arrivals, isEmpty);

      await center.ingest(page([notice('old', priority: StaffPriority.urgent), notice('new', type: 'payment.pending')]));
      await pumpEventQueue();
      expect(platform.calls, ['play:urgent', 'vibrate:urgent']);
      expect(arrivals.single.notice.id, 'new');
      expect(arrivals.single.level, AlertLevel.urgent);
      expect(center.unread, 2);

      // الصفحة نفسها مرة أخرى: لا تكرار.
      platform.calls.clear();
      await center.ingest(page([notice('old', priority: StaffPriority.urgent), notice('new', type: 'payment.pending')]));
      expect(platform.calls, isEmpty);
    });

    test('العادي بنغمة هادئة، والمفاتيح المطفأة تُحترم', () async {
      await center.ingest(page([]));
      await center.ingest(page([notice('n1')]));
      expect(platform.calls, ['play:normal', 'vibrate:normal']);

      platform.calls.clear();
      await settings.setAlertSounds(false);
      await center.ingest(page([notice('n1'), notice('n2')]));
      expect(platform.calls, ['vibrate:normal']);

      platform.calls.clear();
      await settings.setVibration(false);
      await center.ingest(page([notice('n1'), notice('n2'), notice('n3')]));
      expect(platform.calls, isEmpty);
      await pumpEventQueue();
      expect(arrivals.length, 3); // الشريط يظهر دائمًا
    });

    test('في الخلفية: إشعار في شريط الهاتف على القناة المناسبة', () async {
      center.foreground = false;
      await center.ingest(page([]));
      await center.ingest(page([notice('u1', priority: StaffPriority.high), notice('n1')]));
      expect(platform.calls, ['notify:${AlertChannels.urgent}']);
      expect(platform.notified.single['title'], 'عنوان u1');
      expect(platform.notified.single['count'], 2);
      expect('${platform.notified.single['body']}', contains('+1'));

      await center.ingest(page([notice('u1', priority: StaffPriority.high), notice('n1'), notice('n2')]));
      expect(platform.calls.last, 'notify:${AlertChannels.normal}');

      await center.muteForAnHour();
      await center.ingest(page([notice('n3', priority: StaffPriority.urgent)]));
      expect(platform.calls.last, 'notify:${AlertChannels.silent}');
    });

    test('العاجل غير المفتوح يُعاد كل 3 دقائق حتى 5 مرات', () async {
      await center.ingest(page([]));
      await center.ingest(page([notice('u1', priority: StaffPriority.urgent)]));
      platform.calls.clear();

      now = now.add(const Duration(minutes: 2));
      await center.checkRealerts();
      expect(platform.calls, isEmpty); // لم يحن الوقت

      for (var i = 0; i < 7; i++) {
        now = now.add(Realert.every);
        await center.checkRealerts();
      }
      expect(platform.calls.where((c) => c == 'play:urgent').length, Realert.max);
      expect(center.pendingRealerts, 0);
      await pumpEventQueue();
      expect(arrivals.where((a) => a.reminder).length, Realert.max);
    });

    test('العادي لا يُعاد، والكتم يؤجل الإعادة بلا عدّ', () async {
      await center.ingest(page([]));
      await center.ingest(page([notice('n1'), notice('u1', priority: StaffPriority.urgent)]));
      expect(center.pendingRealerts, 1);
      platform.calls.clear();

      await center.muteForAnHour();
      now = now.add(const Duration(minutes: 30));
      await center.checkRealerts();
      expect(platform.calls, isEmpty);

      now = now.add(const Duration(minutes: 31)); // انتهى الكتم
      await center.checkRealerts();
      expect(platform.calls, ['play:urgent', 'vibrate:urgent']);
      expect(center.pendingRealerts, 1);
    });

    test('فتح التنبيه أو قراءته في اللوحة يوقف الإعادة', () async {
      await center.ingest(page([]));
      final u1 = notice('u1', priority: StaffPriority.urgent);
      await center.ingest(page([u1, notice('u2', priority: StaffPriority.urgent)]));
      expect(center.pendingRealerts, 2);

      await center.open(u1);
      expect(center.pendingRealerts, 1);
      expect(opened.single, contains('u1'));
      expect(platform.calls, contains('cancel:${notificationId('u1')}'));

      // u2 قرأه موظف آخر من لوحة التحكم.
      await center.ingest(page([notice('u2', priority: StaffPriority.urgent, read: true)]));
      expect(center.pendingRealerts, 0);
    });

    test('تذكير من الخادم (remindCount) ينبّه من جديد', () async {
      await center.ingest(page([notice('n1')]));
      await center.ingest(page([notice('n1', remind: 1)]));
      expect(platform.calls, ['play:normal', 'vibrate:normal']);
    });

    test('«جرّب الصوت» يعمل أثناء الكتم', () async {
      await center.muteForAnHour();
      expect(await center.test(AlertLevel.urgent), PlayResult.played);
      expect(platform.calls, ['vibrate:urgent', 'play:urgent']);
    });

    test('رقم الإشعار ثابت لكل تنبيه', () {
      expect(notificationId('abc'), notificationId('abc'));
      expect(notificationId('abc'), isNot(notificationId('abd')));
      expect(notificationId('x' * 500), greaterThanOrEqualTo(0));
    });
  });

  group('أصوات اللمس', () {
    final click = SystemChannels.platform.codec
        .encodeMethodCall(const MethodCall('SystemSound.play', 'SystemSoundType.click'));
    final haptic = SystemChannels.platform.codec
        .encodeMethodCall(const MethodCall('HapticFeedback.vibrate', 'HapticFeedbackType.selectionClick'));

    test('يلتقط نقرة اللمس وحدها', () {
      expect(TouchSoundMessenger.isTapClick(SystemChannels.platform.name, click), isTrue);
      expect(TouchSoundMessenger.isTapClick(SystemChannels.platform.name, haptic), isFalse);
      expect(TouchSoundMessenger.isTapClick('patron/alerts', click), isFalse);
    });

    test('مفعّل: نقرة مضمونة؛ مطفأ: صمت؛ والرسائل الأخرى تمر', () async {
      final inner = _RecordingMessenger();
      var touchOn = true;
      var clicks = 0;
      TouchFeedback.enabled = () => touchOn;
      TouchFeedback.click = () async => clicks++;
      addTearDown(() {
        TouchFeedback.enabled = () => true;
        TouchFeedback.click = null;
      });
      final m = TouchSoundMessenger(inner, TouchFeedback.handleTap);

      await m.send(SystemChannels.platform.name, click);
      expect(clicks, 1);
      expect(inner.sent, isNot(contains('SystemSound.play')));

      touchOn = false;
      await m.send(SystemChannels.platform.name, click);
      expect(clicks, 1);
      expect(inner.sent, isNot(contains('SystemSound.play')));

      await m.send('patron/alerts', click);
      expect(inner.sent, ['patron/alerts']);

      // بلا جسر (غير أندرويد) ومفعّل: تمر نقرة النظام كما هي.
      touchOn = true;
      TouchFeedback.click = null;
      await m.send(SystemChannels.platform.name, click);
      expect(inner.sent.last, 'SystemSound.play');
    });
  });

  group('الواجهة', () {
    testWidgets('شاشة الإعدادات: المفاتيح تُحفظ وزرا «جرّب الصوت» يعملان على هاتف 360', (tester) async {
      tester.view.physicalSize = const Size(360 * 3, 1600 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final platform = RecordingAlerts()..perm = NotifyPermission.denied;
      final services = await _services(platform);
      await tester.pumpWidget(Services(
        services: services,
        child: const MaterialApp(locale: Locale('ar'), home: Directionality(textDirection: TextDirection.rtl, child: SettingsScreen())),
      ));
      await tester.pumpAndSettle();

      expect(find.text('أصوات الإشعارات'), findsOneWidget);
      expect(find.text('الاهتزاز'), findsOneWidget);
      expect(find.text('أصوات اللمس'), findsOneWidget);
      expect(find.text('كتم مؤقت لمدة ساعة'), findsOneWidget);
      expect(find.text('جرّب الصوت'), findsNWidgets(2));
      expect(find.text('الإشعارات غير مسموح بها'), findsOneWidget);

      await tester.tap(find.widgetWithText(SwitchListTile, 'أصوات اللمس'));
      await tester.pumpAndSettle();
      expect(services.settings.touchSounds, isFalse);
      expect((await SharedPreferences.getInstance()).getBool('settings.touchSounds'), isFalse);

      await tester.tap(find.text('جرّب الصوت').first);
      await tester.pumpAndSettle();
      expect(platform.calls, containsAll(['play:urgent', 'vibrate:urgent']));

      await tester.tap(find.text('اكتم'));
      await tester.pumpAndSettle();
      expect(services.alerts.muted, isTrue);
      expect(find.text('إلغاء الكتم'), findsOneWidget);

      await tester.tap(find.text('الإشعارات غير مسموح بها'));
      await tester.pumpAndSettle();
      expect(platform.calls, contains('request'));
      expect(find.text('الإشعارات غير مسموح بها'), findsNothing);
      expect(tester.takeException(), isNull);
    });

    testWidgets('شارة الرئيسية تعرض عدد غير المقروء، وشريط «افتح» للجديد', (tester) async {
      final platform = RecordingAlerts();
      final services = await _services(platform, signedIn: true);
      await services.settings.setNotificationPermissionAsked();
      await tester.pumpWidget(PatronAdminApp(services: services));
      await services.session.init();
      await tester.pumpAndSettle();
      expect(services.session.state, SessionState.signedIn);

      // التحميل الأول خط أساس: شارة بلا رنين.
      expect(find.text('1'), findsWidgets);
      expect(platform.calls.where((c) => c.startsWith('play')), isEmpty);

      await services.alerts.ingest(page([
        notice('n1'),
        notice('u9', priority: StaffPriority.urgent, type: 'backup.failed'),
      ]));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 750));
      expect(platform.calls, contains('play:urgent'));
      expect(find.text('عنوان u9'), findsWidgets);
      expect(find.text('افتح'), findsOneWidget);
      expect(find.descendant(of: find.byType(NavigationBar), matching: find.text('2')), findsOneWidget);

      await tester.tap(find.text('افتح'));
      await tester.pump();
      expect(services.alerts.pendingRealerts, 0);
      services.alerts.stop();
      await tester.pumpWidget(const SizedBox());
    });
  });
}

class _RecordingMessenger implements BinaryMessenger {
  final sent = <String>[];

  @override
  Future<ByteData?>? send(String channel, ByteData? message) {
    if (channel == SystemChannels.platform.name && message != null) {
      sent.add(SystemChannels.platform.codec.decodeMethodCall(message).method);
    } else {
      sent.add(channel);
    }
    return Future.value(null);
  }

  @override
  void setMessageHandler(String channel, MessageHandler? handler) {}

  @override
  Future<void> handlePlatformMessage(String channel, ByteData? data, ui.PlatformMessageResponseCallback? callback) async {}
}

class _NoBiometric implements BiometricGate {
  @override
  Future<bool> isAvailable() async => false;
  @override
  Future<bool> authenticate(String reason) async => false;
}

class _NoListener implements BankListenerPlatform {
  @override
  bool get supported => false;
  @override
  Future<bool> isAccessGranted() async => false;
  @override
  Future<void> openAccessSettings() async {}
  @override
  Future<ListenerConfig> getConfig() async => const ListenerConfig(enabled: false, packages: {});
  @override
  Future<void> setConfig(ListenerConfig config) async {}
  @override
  Future<List<CapturedNotice>> fetchPending() async => const [];
  @override
  Future<void> ack(List<String> ids) async {}
  @override
  Future<int> droppedCount() async => 0;
  @override
  Future<List<AppInfo>> describeApps(List<String> packages) async => const [];
  @override
  Future<List<AppInfo>> suggestApps() async => const [];
  @override
  Stream<void> get events => const Stream<void>.empty();
}

Future<AppServices> _services(AlertPlatform platform, {bool signedIn = false}) async {
  final settings = await freshSettings();
  final api = ApiClient(
    httpClient: MockClient((req) async {
      final path = req.url.path;
      final body = path.endsWith('/admin/orders/attention')
          ? {
              'total': 0,
              'failed': {'count': 0, 'items': []},
              'lateDelivery': {'count': 0, 'items': []},
              'waitingTransfers': {'count': 0, 'items': []},
              'duplicatePayments': {'count': 0, 'items': []},
            }
          : path.endsWith('/admin/staff-notifications')
              ? {
                  'data': [
                    {'id': 'n1', 'type': 'order.new', 'priority': 'NORMAL', 'title': 'عنوان n1', 'body': 'نص n1'},
                  ],
                  'unread': 1,
                  'open': 1,
                }
              : <String, Object>{};
      return http.Response(jsonEncode(body), 200, headers: {'content-type': 'application/json; charset=utf-8'});
    }),
    baseUrl: () => 'https://api.test/api/v1',
    tokens: MemoryTokenStore(signedIn ? TokenPair(accessToken: 'a-${Random().nextInt(99)}', refreshToken: 'r') : null),
  );
  final session = SessionController(api: api, biometric: _NoBiometric(), settings: settings);
  final bank = BankSync(
    platform: _NoListener(),
    api: api,
    queue: NoticeQueue(store: MemoryQueueStore(), send: BankSync.senderFor(api, () => 'android-test')),
    deviceId: () => 'android-test',
    canUpload: () => false,
  );
  return AppServices(
    settings: settings,
    api: api,
    session: session,
    bank: bank,
    openUrl: (_) async => true,
    alerts: (openUrl) => AlertCenter(
      settings: settings,
      api: api,
      platform: platform,
      openUrl: openUrl,
      canPoll: () => session.state == SessionState.signedIn,
    ),
  );
}
