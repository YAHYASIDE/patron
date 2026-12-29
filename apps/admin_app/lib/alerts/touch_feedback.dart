import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

/// «أصوات اللمس»: كل زر وقائمة وتبويب في Flutter يطلب عند اللمس نقرة النظام
/// (Feedback.forTap ← SystemSound.play(click)). على أندرويد لا تُسمع هذه النقرة إلا إن
/// كانت «أصوات اللمس» مفعّلة في إعدادات الهاتف، وكثيرًا ما تكون مطفأة.
///
/// هذا الوسيط يلتقط ذلك الطلب وحده: إن كان المفتاح مفعّلًا يُشغّل نقرة مضمونة
/// واهتزازًا خفيفًا، وإن كان مطفأً يُسكتها. بقية الرسائل تمر كما هي.
class TouchSoundMessenger implements BinaryMessenger {
  TouchSoundMessenger(this._inner, this._onTap);

  final BinaryMessenger _inner;

  /// يعيد true إن تولّى اللمسة (فلا تُرسل نقرة النظام الأصلية).
  final bool Function() _onTap;

  static bool isTapClick(String channel, ByteData? message) {
    if (channel != SystemChannels.platform.name || message == null) return false;
    try {
      final call = SystemChannels.platform.codec.decodeMethodCall(message);
      return call.method == 'SystemSound.play' && call.arguments == SystemSoundType.click.toString();
    } on Object {
      return false;
    }
  }

  @override
  Future<ByteData?>? send(String channel, ByteData? message) {
    if (isTapClick(channel, message) && _onTap()) {
      return Future<ByteData?>.value(SystemChannels.platform.codec.encodeSuccessEnvelope(null));
    }
    return _inner.send(channel, message);
  }

  @override
  void setMessageHandler(String channel, MessageHandler? handler) => _inner.setMessageHandler(channel, handler);

  @override
  // ignore: deprecated_member_use
  Future<void> handlePlatformMessage(String channel, ByteData? data, ui.PlatformMessageResponseCallback? callback) =>
      // ignore: deprecated_member_use
      _inner.handlePlatformMessage(channel, data, callback);
}

/// ما يقرره التطبيق عند كل لمسة؛ يضبطه main() بعد تحميل الإعدادات.
abstract final class TouchFeedback {
  /// مفتاح «أصوات اللمس».
  static bool Function() enabled = () => true;

  /// النقرة المضمونة (أندرويد)؛ null يعني ترك نقرة النظام كما هي.
  static Future<void> Function()? click;

  static bool handleTap() {
    if (!enabled()) return true; // مطفأ: لا صوت ولا اهتزاز
    final play = click;
    if (play == null) return false;
    unawaited(HapticFeedback.selectionClick());
    unawaited(play());
    return true;
  }
}

/// ربط Flutter مع وسيط أصوات اللمس. يُنشأ مرة واحدة في أول main().
class PatronBinding extends WidgetsFlutterBinding {
  @override
  BinaryMessenger createBinaryMessenger() => TouchSoundMessenger(super.createBinaryMessenger(), TouchFeedback.handleTap);
}
