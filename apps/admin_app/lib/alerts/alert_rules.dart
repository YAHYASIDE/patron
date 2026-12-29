import '../api/models.dart';

/// درجة التنبيه: «عاجل» بنغمة قوية واهتزاز طويل، و«عادي» بنغمة هادئة.
enum AlertLevel { urgent, normal }

/// معرّفات قنوات أندرويد (مطابقة لـ StaffAlerts.kt). جديدة ومرقّمة لأن أندرويد لا
/// يغيّر صوت قناة بعد إنشائها: أي تغيير في النغمة يحتاج v2.
abstract final class AlertChannels {
  static const urgent = 'patron_staff_urgent_v1';
  static const normal = 'patron_staff_normal_v1';
  static const silent = 'patron_staff_silent_v1';
}

/// أنواع تُعامل كعاجلة حتى لو أرسلها الخادم بأولوية أدنى: مال ينتظر المراجعة،
/// شحن محفظة، فشل مورّد، استرجاع، قاعدة البيانات والنسخ الاحتياطي.
const _urgentTypePrefixes = [
  'payment.',
  'wallet.',
  'topup',
  'refund.',
  'order.failed',
  'supplier.order_failed',
  'backup.',
  'db.',
  'database.',
  'usdt.',
];

/// HIGH وURGENT عاجلان، وكذلك الأنواع المالية والحرجة أعلاه؛ الباقي عادي.
AlertLevel levelFor(StaffNotice n) {
  if (n.priority == StaffPriority.urgent || n.priority == StaffPriority.high) return AlertLevel.urgent;
  final type = n.type.toLowerCase();
  return _urgentTypePrefixes.any(type.startsWith) ? AlertLevel.urgent : AlertLevel.normal;
}

/// قناة الإشعار في شريط الهاتف: الصامتة أثناء الكتم أو إن أطفأ المالك أصوات الإشعارات.
String channelFor(AlertLevel level, {required bool soundsOn, required bool muted}) {
  if (!soundsOn || muted) return AlertChannels.silent;
  return level == AlertLevel.urgent ? AlertChannels.urgent : AlertChannels.normal;
}

/// مفتاح «رأيته»: يتغير مع كل تذكير من الخادم، فالتذكير ينبّه من جديد.
String seenKey(StaffNotice n) => '${n.id}#${n.remindCount}';

/// التنبيهات غير المقروءة التي لم يرها التطبيق بعد، العاجل أولًا ثم الأحدث.
List<StaffNotice> freshNotices(StaffNoticePage page, Set<String> seen) {
  final fresh = page.data.where((n) => n.unread && n.id.isNotEmpty && !seen.contains(seenKey(n))).toList();
  fresh.sort((a, b) {
    final byLevel = levelFor(a).index.compareTo(levelFor(b).index);
    if (byLevel != 0) return byLevel;
    final at = a.createdAt, bt = b.createdAt;
    if (at == null || bt == null) return 0;
    return bt.compareTo(at);
  });
  return fresh;
}

/// إعادة تنبيه العاجل غير المفتوح: كل [every]، حتى [max] مرات.
abstract final class Realert {
  static const every = Duration(minutes: 3);
  static const max = 5;
}
