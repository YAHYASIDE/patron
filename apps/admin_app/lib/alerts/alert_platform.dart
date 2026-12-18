import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// حالة إذن الإشعارات: مسموح، أو يمكن طلبه، أو مطفأ من إعدادات أندرويد.
enum NotifyPermission { granted, denied, blocked }

/// نتيجة تشغيل النغمة داخل التطبيق.
enum PlayResult { played, silent, vibrate, unsupported }

/// الجسر إلى StaffAlerts.kt. أندرويد وحده ينفذه؛ في غيره [supported] خطأ والصوت
/// يقتصر على ما يتيحه Flutter.
abstract class AlertPlatform {
  bool get supported;
  Future<PlayResult> play({required bool urgent});
  Future<void> vibrate({required bool urgent});
  Future<void> click();
  Future<void> notify({
    required int id,
    required String channel,
    required String title,
    required String body,
    int count = 1,
  });
  Future<void> cancel(int id);
  Future<NotifyPermission> permission();
  Future<NotifyPermission> requestPermission();
  Future<void> openSettings();
}

class MethodChannelAlerts implements AlertPlatform {
  static const _methods = MethodChannel('patron/alerts');

  @override
  bool get supported => !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  @override
  Future<PlayResult> play({required bool urgent}) async {
    if (!supported) return PlayResult.unsupported;
    final r = await _methods.invokeMethod<String>('play', {'urgent': urgent});
    return switch (r) {
      'played' => PlayResult.played,
      'silent' => PlayResult.silent,
      'vibrate' => PlayResult.vibrate,
      _ => PlayResult.unsupported,
    };
  }

  @override
  Future<void> vibrate({required bool urgent}) async {
    if (supported) await _methods.invokeMethod<void>('vibrate', {'urgent': urgent});
  }

  @override
  Future<void> click() async {
    if (supported) await _methods.invokeMethod<void>('click');
  }

  @override
  Future<void> notify({
    required int id,
    required String channel,
    required String title,
    required String body,
    int count = 1,
  }) async {
    if (!supported) return;
    await _methods.invokeMethod<void>('notify', {
      'id': id,
      'channel': channel,
      'title': title,
      'body': body,
      'count': count,
    });
  }

  @override
  Future<void> cancel(int id) async {
    if (supported) await _methods.invokeMethod<void>('cancel', {'id': id});
  }

  @override
  Future<NotifyPermission> permission() async =>
      supported ? _perm(await _methods.invokeMethod<String>('permission')) : NotifyPermission.granted;

  @override
  Future<NotifyPermission> requestPermission() async =>
      supported ? _perm(await _methods.invokeMethod<String>('requestPermission')) : NotifyPermission.granted;

  @override
  Future<void> openSettings() async {
    if (supported) await _methods.invokeMethod<void>('openSettings');
  }

  static NotifyPermission _perm(String? v) => switch (v) {
        'granted' => NotifyPermission.granted,
        'denied' => NotifyPermission.denied,
        _ => NotifyPermission.blocked,
      };
}

/// للاختبارات وللمنصات التي لا جسر لها: لا شيء يحدث.
class NoAlertPlatform implements AlertPlatform {
  const NoAlertPlatform();

  @override
  bool get supported => false;
  @override
  Future<PlayResult> play({required bool urgent}) async => PlayResult.unsupported;
  @override
  Future<void> vibrate({required bool urgent}) async {}
  @override
  Future<void> click() async {}
  @override
  Future<void> notify({
    required int id,
    required String channel,
    required String title,
    required String body,
    int count = 1,
  }) async {}
  @override
  Future<void> cancel(int id) async {}
  @override
  Future<NotifyPermission> permission() async => NotifyPermission.granted;
  @override
  Future<NotifyPermission> requestPermission() async => NotifyPermission.granted;
  @override
  Future<void> openSettings() async {}
}
