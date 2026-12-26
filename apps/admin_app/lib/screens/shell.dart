import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../alerts/alert_center.dart';
import '../alerts/alert_platform.dart';
import '../alerts/alert_rules.dart';
import '../app.dart';
import '../theme.dart';
import 'bank_notices_screen.dart';
import 'home_screen.dart';
import 'settings_screen.dart';

/// Signed-in frame: home, bank notices, settings.
class Shell extends StatefulWidget {
  const Shell({super.key});

  @override
  State<Shell> createState() => _ShellState();
}

class _ShellState extends State<Shell> {
  int _index = 0;
  StreamSubscription<AlertArrival>? _arrivals;
  AlertCenter? _alerts;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final s = Services.of(context);
      // Loads the queue and uploads anything the listener collected meanwhile.
      s.bank.start();
      // تنبيهات الفريق: فحص دوري كل دقيقة ما دام التطبيق مفتوحًا وشريط واضح عند الجديد.
      _alerts = s.alerts..start();
      _arrivals = s.alerts.arrivals.listen(_showArrival);
      _askNotificationPermission();
    });
  }

  @override
  void dispose() {
    _arrivals?.cancel();
    _alerts?.stop();
    super.dispose();
  }

  /// أندرويد 13+: نشرح بالعربية أولًا ثم نطلب الإذن، مرة واحدة فقط بعد الدخول.
  Future<void> _askNotificationPermission() async {
    final s = Services.of(context);
    final platform = s.alerts.platform;
    if (!platform.supported || s.settings.notificationPermissionAsked) return;
    if (await platform.permission() == NotifyPermission.granted || !mounted) return;
    await s.settings.setNotificationPermissionAsked();
    if (!mounted) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        icon: const Icon(Icons.notifications_active_outlined),
        title: const Text('السماح بالإشعارات'),
        content: const Text(
          'ليصلك تنبيه بصوت واضح حين يرسل زبون إيصال دفع، أو يُطلب شحن محفظة، أو يفشل طلب عند المورّد، '
          'أو يُطلب استرجاع، أو تتعطل النسخة الاحتياطية، حتى والتطبيق في الخلفية.\n\n'
          'سيطلب أندرويد الإذن الآن. يمكنك تغييره لاحقًا من الإعدادات.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('لاحقًا')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('متابعة')),
        ],
      ),
    );
    if (ok == true) await platform.requestPermission();
  }

  void _showArrival(AlertArrival a) {
    if (!mounted) return;
    final s = Services.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final urgent = a.level == AlertLevel.urgent;
    final color = urgent ? Brand.bad : priorityColor(a.notice.priority);
    final label = a.reminder ? 'تذكير' : (urgent ? 'عاجل' : 'تنبيه جديد');
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(
        behavior: SnackBarBehavior.floating,
        backgroundColor: color,
        duration: Duration(seconds: urgent ? 12 : 6),
        showCloseIcon: true,
        closeIconColor: Colors.white,
        content: Row(
          children: [
            Icon(urgent ? Icons.notification_important : Icons.notifications_active, color: Colors.white),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('$label${a.count > 1 ? ' (${a.count})' : ''}',
                      style: const TextStyle(color: Colors.white70, fontSize: 12, fontWeight: FontWeight.w700)),
                  Text(a.notice.title,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w800)),
                  if (a.notice.body.isNotEmpty)
                    Text(a.notice.body,
                        maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white)),
                ],
              ),
            ),
          ],
        ),
        action: SnackBarAction(
          label: 'افتح',
          textColor: Colors.white,
          onPressed: () => s.alerts.open(a.notice),
        ),
      ));
  }

  @override
  Widget build(BuildContext context) {
    final alerts = Services.of(context).alerts;
    return Scaffold(
      body: IndexedStack(
        index: _index,
        children: const [HomeScreen(), BankNoticesScreen(), SettingsScreen()],
      ),
      bottomNavigationBar: ListenableBuilder(
        listenable: alerts,
        // عدّاد التنبيهات مع الخط الكبير كان يغطي الأيقونة
        builder: (context, _) => MediaQuery.withClampedTextScaling(
          maxScaleFactor: 1.3,
          child: NavigationBar(
            selectedIndex: _index,
            onDestinationSelected: (i) => setState(() => _index = i),
            destinations: [
              NavigationDestination(
                icon: Badge.count(
                  count: alerts.unread,
                  isLabelVisible: alerts.unread > 0,
                  backgroundColor: Brand.bad,
                  child: const Icon(Icons.dashboard_outlined),
                ),
                selectedIcon: Badge.count(
                  count: alerts.unread,
                  isLabelVisible: alerts.unread > 0,
                  backgroundColor: Brand.bad,
                  child: const Icon(Icons.dashboard),
                ),
                label: 'الرئيسية',
              ),
              const NavigationDestination(
                  icon: Icon(Icons.account_balance_outlined),
                  selectedIcon: Icon(Icons.account_balance),
                  label: 'إشعارات البنك'),
              const NavigationDestination(
                  icon: Icon(Icons.settings_outlined), selectedIcon: Icon(Icons.settings), label: 'الإعدادات'),
            ],
          ),
        ),
      ),
    );
  }
}
