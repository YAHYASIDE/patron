import 'dart:async';

import 'package:flutter/foundation.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../settings.dart';
import 'alert_platform.dart';
import 'alert_rules.dart';

/// ما يصل إلى الواجهة لتعرض شريطًا واضحًا فيه العنوان وزر «افتح».
class AlertArrival {
  const AlertArrival({
    required this.notice,
    required this.count,
    required this.level,
    required this.reminder,
    required this.fromPoll,
  });

  /// أهم تنبيه بين الجديدة (العاجل أولًا ثم الأحدث).
  final StaffNotice notice;

  /// كم تنبيهًا جديدًا وصل معه.
  final int count;
  final AlertLevel level;

  /// إعادة تنبيه لعاجل لم يُفتح بعد.
  final bool reminder;

  /// جاء من الفحص الدوري (لا من تحديث يدوي للرئيسية).
  final bool fromPoll;
}

class _Pending {
  _Pending(this.notice, this.next);

  StaffNotice notice;
  DateTime next;
  int count = 0;
}

/// يراقب تنبيهات الفريق والتطبيق مفتوح: يفحص الخادم كل دقيقة، ينبّه بالصوت
/// والاهتزاز وشريط داخل التطبيق، أو بإشعار في شريط الهاتف إن كان التطبيق في
/// الخلفية، ويعيد تنبيه العاجل غير المفتوح كل 3 دقائق حتى 5 مرات.
///
/// لا يوجد دفع من الخادم (FCM): حين يُغلق التطبيق تمامًا لا يصل شيء حتى يُفتح.
class AlertCenter extends ChangeNotifier {
  AlertCenter({
    required this._settings,
    required this._api,
    required this.platform,
    required this._openUrl,
    bool Function()? canPoll,
    DateTime Function()? clock,
    this.pollEvery = const Duration(seconds: 60),
  })  : _canPoll = canPoll ?? (() => true),
        _clock = clock ?? DateTime.now;

  final AppSettings _settings;
  final ApiClient _api;
  final AlertPlatform platform;
  final Future<bool> Function(Uri uri) _openUrl;
  final bool Function() _canPoll;
  final DateTime Function() _clock;
  final Duration pollEvery;

  final _arrivals = StreamController<AlertArrival>.broadcast();
  final _pending = <String, _Pending>{};
  Timer? _timer;
  bool _polling = false;

  /// التطبيق ظاهر على الشاشة (يحدّثه app.dart من دورة حياة التطبيق).
  bool foreground = true;

  StaffNoticePage? _latest;
  StaffNoticePage? get latest => _latest;

  /// عدد غير المقروء، لشارة تبويب الرئيسية.
  int get unread => _latest?.unread ?? 0;

  Stream<AlertArrival> get arrivals => _arrivals.stream;

  bool get muted => _settings.isMuted(_clock());

  /// العاجلة التي تنتظر إعادة التنبيه (للاختبارات والعرض).
  int get pendingRealerts => _pending.length;

  void start() {
    _timer ??= Timer.periodic(pollEvery, (_) => tick());
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
  }

  /// فحص دوري واحد: يجلب التنبيهات ثم يعيد تنبيه العاجل المستحق.
  Future<void> tick() async {
    await poll();
    await checkRealerts();
  }

  Future<void> poll() async {
    if (_polling || !_canPoll()) return;
    _polling = true;
    try {
      await ingest(await _api.staffNotifications(), fromPoll: true);
    } on Object {
      // الشبكة أو الخادم: نعيد المحاولة في الفحص القادم بصمت.
    } finally {
      _polling = false;
    }
  }

  /// يستقبل صفحة تنبيهات (من الفحص الدوري أو من تحميل الرئيسية) وينبّه بالجديد.
  Future<void> ingest(StaffNoticePage page, {bool fromPoll = false}) async {
    _latest = page;
    // ما قُرئ أو أُغلق لم يعد يحتاج إعادة تنبيه.
    _pending.removeWhere((id, _) => !page.data.any((n) => n.id == id && n.unread));
    notifyListeners();

    final seen = _settings.seenNotices;
    final keys = page.data.map(seenKey).toList();
    if (seen == null) {
      // أول تحميل على هذا الهاتف: ما كان موجودًا قبل التثبيت لا يرنّ.
      await _settings.saveSeenNotices(keys);
      return;
    }
    final fresh = freshNotices(page, seen);
    if (fresh.isEmpty) return;
    await _settings.saveSeenNotices([...seen.where((k) => !keys.contains(k)), ...keys]);

    final now = _clock();
    for (final n in fresh) {
      if (levelFor(n) == AlertLevel.urgent) _pending[n.id] = _Pending(n, now.add(Realert.every));
    }
    await _announce(fresh.first, count: fresh.length, reminder: false, fromPoll: fromPoll);
  }

  /// يعيد تنبيه العاجل غير المفتوح. أثناء الكتم لا يرنّ ولا تُحسب المرة.
  Future<void> checkRealerts() async {
    if (_pending.isEmpty || muted) return;
    final now = _clock();
    final due = _pending.values.where((p) => !now.isBefore(p.next)).toList();
    if (due.isEmpty) return;
    for (final p in due) {
      p.count++;
      p.next = now.add(Realert.every);
      if (p.count >= Realert.max) _pending.remove(p.notice.id);
    }
    await _announce(due.first.notice, count: due.length, reminder: true, fromPoll: true);
  }

  /// فتح تنبيه: يُعلَّم مقروءًا، تتوقف إعادة تنبيهه، ويُفتح في لوحة التحكم.
  Future<void> open(StaffNotice n) async {
    opened(n.id);
    if (n.unread) {
      try {
        await _api.markNotificationRead(n.id);
      } on ApiException {
        // فتح الرابط يفيد على أي حال؛ تختفي النقطة في التحديث القادم.
      }
    }
    await _openUrl(_settings.dashboardLink(n.link));
  }

  /// فتحه المالك من الرئيسية أو من الشريط: لا إعادة تنبيه ولا إشعار باقٍ في الشريط.
  void opened(String id) {
    _pending.remove(id);
    unawaited(platform.cancel(notificationId(id)));
  }

  Future<void> muteForAnHour() => _settings.muteForAnHour(_clock());
  Future<void> unmute() => _settings.unmute();

  /// «جرّب الصوت» في الإعدادات: يرنّ ويهتز حسب المفاتيح، متجاهلًا الكتم المؤقت.
  Future<PlayResult> test(AlertLevel level) async {
    final urgent = level == AlertLevel.urgent;
    if (_settings.vibration) unawaited(platform.vibrate(urgent: urgent));
    return platform.play(urgent: urgent);
  }

  Future<void> _announce(StaffNotice top,
      {required int count, required bool reminder, required bool fromPoll}) async {
    final level = levelFor(top);
    final urgent = level == AlertLevel.urgent;
    final quiet = muted;
    try {
      if (foreground) {
        if (_settings.alertSounds && !quiet) await platform.play(urgent: urgent);
        if (_settings.vibration && !quiet) await platform.vibrate(urgent: urgent);
      } else {
        final extra = count > 1 ? '\n+${count - 1} تنبيهات أخرى' : '';
        await platform.notify(
          id: notificationId(top.id),
          channel: channelFor(level, soundsOn: _settings.alertSounds, muted: quiet),
          title: reminder ? 'تذكير: ${top.title}' : top.title,
          body: '${top.body}$extra'.trim(),
          count: count,
        );
      }
    } on Object {
      // فشل الصوت أو الإشعار لا يمنع الشريط داخل التطبيق.
    }
    if (!_arrivals.isClosed) {
      _arrivals.add(AlertArrival(notice: top, count: count, level: level, reminder: reminder, fromPoll: fromPoll));
    }
  }

  @override
  void dispose() {
    stop();
    _arrivals.close();
    super.dispose();
  }
}

/// رقم ثابت للإشعار من معرّف التنبيه (لا يعتمد على hashCode الذي قد يتغير بين التشغيلات).
int notificationId(String id) {
  var h = 17;
  for (final c in id.codeUnits) {
    h = (h * 31 + c) & 0x3fffffff;
  }
  return h;
}
