import 'package:material_ui/material_ui.dart';

import '../alerts/alert_platform.dart';
import '../alerts/alert_rules.dart';
import '../app.dart';
import '../settings.dart';
import 'bank_reading_screen.dart';
import 'home_screen.dart' show muteEndText;

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  bool? _biometricAvailable;
  NotifyPermission? _permission;

  /// العودة من إعدادات أندرويد: نعيد قراءة حالة إذن الإشعارات.
  AppLifecycleListener? _life;

  @override
  void dispose() {
    _life?.dispose();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    _life = AppLifecycleListener(onResume: () {
      if (mounted) _refreshPermission(Services.of(context).alerts.platform);
    });
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final s = Services.of(context);
      final ok = await s.session.biometricAvailable();
      if (mounted) setState(() => _biometricAvailable = ok);
      await _refreshPermission(s.alerts.platform);
    });
  }

  Future<void> _refreshPermission(AlertPlatform platform) async {
    if (!platform.supported) return;
    try {
      final p = await platform.permission();
      if (mounted) setState(() => _permission = p);
    } on Object {
      // الجسر غير متاح: نخفي السطر
    }
  }

  Future<void> _fixPermission() async {
    final platform = Services.of(context).alerts.platform;
    if (_permission == NotifyPermission.denied) {
      final p = await platform.requestPermission();
      if (mounted) setState(() => _permission = p);
      if (p == NotifyPermission.granted) return;
    }
    // رُفض سابقًا أو أُطفئ من أندرويد: النظام لا يعيد السؤال، فنفتح إعدادات إشعارات التطبيق.
    await platform.openSettings();
  }

  Future<void> _tryTone(AlertLevel level) async {
    final s = Services.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final r = await s.alerts.test(level);
    final text = switch (r) {
      PlayResult.played => null,
      PlayResult.silent => 'الهاتف على الوضع الصامت: ارفع وضع الرنين لتسمع النغمة.',
      PlayResult.vibrate => 'الهاتف على وضع الاهتزاز: ارفع وضع الرنين لتسمع النغمة.',
      PlayResult.unsupported => 'تجربة النغمة متاحة على أندرويد فقط.',
    };
    if (text != null) messenger.showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> _confirmLogout() async {
    final s = Services.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('تسجيل الخروج؟'),
        content: const Text('ستحتاج إلى البريد وكلمة المرور للدخول مجددا. الإشعارات غير المرسلة تبقى في القائمة.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('إلغاء')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('خروج')),
        ],
      ),
    );
    if (ok == true) await s.session.logout();
  }

  /// مع الخط الكبير ينزل الزر تحت الاسم حتى لا تنكسر الكلمة.
  Widget _toneTile(Icon icon, String title, AlertLevel level) {
    final large = MediaQuery.textScalerOf(context).scale(10) > 11.5;
    final button = OutlinedButton.icon(
      onPressed: () => _tryTone(level),
      icon: const Icon(Icons.play_arrow),
      label: const Text('جرّب الصوت'),
    );
    return ListTile(
      leading: icon,
      title: Text(title),
      subtitle: large ? Align(alignment: AlignmentDirectional.centerStart, child: button) : null,
      trailing: large ? null : button,
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = Services.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('الإعدادات')),
      body: ListenableBuilder(
        listenable: s.settings,
        builder: (context, _) => ListView(
          children: [
            const _Header('الأمان'),
            SwitchListTile(
              secondary: const Icon(Icons.fingerprint),
              title: const Text('قفل التطبيق بالبصمة'),
              subtitle: Text(_biometricAvailable == false
                  ? 'هذا الهاتف لا يدعم البصمة أو قفل الشاشة.'
                  : 'يطلب البصمة عند فتح التطبيق وبعد البقاء في الخلفية المدة المختارة أدناه.'),
              value: s.settings.biometricLock && _biometricAvailable != false,
              onChanged: _biometricAvailable == false ? null : s.settings.setBiometricLock,
            ),
            if (s.settings.biometricLock && _biometricAvailable != false)
              ListTile(
                leading: const Icon(Icons.timer_outlined),
                title: const Text('اطلب البصمة مجددا بعد'),
                trailing: DropdownButton<int>(
                  value: s.settings.relockMinutes,
                  underline: const SizedBox.shrink(),
                  onChanged: (m) => m == null ? null : s.settings.setRelockMinutes(m),
                  items: [
                    for (final m in AppSettings.relockChoices)
                      DropdownMenuItem(value: m, child: Text(relockLabel(m))),
                  ],
                ),
              ),
            ListTile(
              leading: const Icon(Icons.logout),
              title: const Text('تسجيل الخروج'),
              onTap: _confirmLogout,
            ),
            const _Header('الأصوات والتنبيهات'),
            if (_permission != null && _permission != NotifyPermission.granted)
              ListTile(
                leading: const Icon(Icons.notifications_off_outlined, color: Colors.red),
                title: const Text('الإشعارات غير مسموح بها'),
                subtitle: const Text('لن يصلك تنبيه والتطبيق في الخلفية. اضغط للسماح.'),
                onTap: _fixPermission,
              ),
            SwitchListTile(
              secondary: const Icon(Icons.notifications_active_outlined),
              title: const Text('أصوات الإشعارات'),
              subtitle: const Text('نغمة قوية للعاجل (إيصالات الدفع، الشحن، فشل المورّد، الاسترجاع، النسخ الاحتياطي) ونغمة هادئة للباقي.'),
              value: s.settings.alertSounds,
              onChanged: s.settings.setAlertSounds,
            ),
            SwitchListTile(
              secondary: const Icon(Icons.vibration),
              title: const Text('الاهتزاز'),
              subtitle: const Text('اهتزاز طويل للعاجل وقصير للعادي والتطبيق مفتوح.'),
              value: s.settings.vibration,
              onChanged: s.settings.setVibration,
            ),
            SwitchListTile(
              secondary: const Icon(Icons.touch_app_outlined),
              title: const Text('أصوات اللمس'),
              subtitle: const Text('نقرة خفيفة واهتزاز بسيط عند لمس الأزرار والقوائم.'),
              value: s.settings.touchSounds,
              onChanged: s.settings.setTouchSounds,
            ),
            ListTile(
              leading: Icon(s.alerts.muted ? Icons.notifications_off : Icons.timer_outlined),
              title: const Text('كتم مؤقت لمدة ساعة'),
              subtitle: Text(s.alerts.muted
                  ? 'مكتوم حتى ${muteEndText(s.settings.mutedUntil)}. التنبيهات تظهر بلا صوت.'
                  : 'يوقف الأصوات والاهتزاز وإعادة التنبيه ساعة واحدة.'),
              trailing: s.alerts.muted
                  ? TextButton(onPressed: s.alerts.unmute, child: const Text('إلغاء الكتم'))
                  : TextButton(onPressed: s.alerts.muteForAnHour, child: const Text('اكتم')),
            ),
            _toneTile(const Icon(Icons.priority_high, color: Colors.red), 'نغمة «عاجل»', AlertLevel.urgent),
            _toneTile(const Icon(Icons.notifications_none), 'نغمة «عادي»', AlertLevel.normal),
            if (s.alerts.platform.supported)
              ListTile(
                leading: const Icon(Icons.tune),
                title: const Text('إعدادات إشعارات النظام'),
                subtitle: const Text('قناتا «عاجل» و«عادي» في أندرويد: الصوت، الاهتزاز، الظهور فوق الشاشة.'),
                onTap: () => s.alerts.platform.openSettings(),
              ),
            if (s.bank.supported) ...[
              const _Header('إشعارات البنك'),
              ListTile(
                leading: const Icon(Icons.account_balance_outlined),
                title: const Text('قراءة إشعارات البنك (اختياري)'),
                subtitle: const Text('الإذن، التطبيقات المختارة، قائمة الإرسال'),
                onTap: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(builder: (_) => const BankReadingScreen()),
                ),
              ),
            ],
            const _Header('الخادم'),
            ListTile(
              leading: const Icon(Icons.dns_outlined),
              title: const Text('عناوين الخادم ولوحة التحكم'),
              subtitle: Text(s.settings.apiUrl, textDirection: TextDirection.ltr),
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute<void>(builder: (_) => const ServerSettingsScreen()),
              ),
            ),
            ListTile(
              leading: const Icon(Icons.open_in_browser),
              title: const Text('فتح لوحة التحكم'),
              onTap: () => s.openUrl(s.settings.dashboardLink('/')),
            ),
          ],
        ),
      ),
    );
  }
}

class _Header extends StatelessWidget {
  const _Header(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(16, 20, 16, 4),
        child: Text(text,
            style: Theme.of(context).textTheme.labelLarge?.copyWith(color: Theme.of(context).colorScheme.primary)),
      );
}

/// API and dashboard addresses. Reachable from the login screen too, so a
/// self-hosted shop can point the app at its own server before signing in.
class ServerSettingsScreen extends StatefulWidget {
  const ServerSettingsScreen({super.key});

  @override
  State<ServerSettingsScreen> createState() => _ServerSettingsScreenState();
}

class _ServerSettingsScreenState extends State<ServerSettingsScreen> {
  final _form = GlobalKey<FormState>();
  late final TextEditingController _api;
  late final TextEditingController _dashboard;
  bool _init = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_init) return;
    _init = true;
    final settings = Services.of(context).settings;
    _api = TextEditingController(text: settings.apiUrl);
    _dashboard = TextEditingController(text: settings.dashboardUrl);
  }

  @override
  void dispose() {
    _api.dispose();
    _dashboard.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    final settings = Services.of(context).settings;
    await settings.setApiUrl(_api.text);
    await settings.setDashboardUrl(_dashboard.text);
    if (mounted) Navigator.of(context).pop();
  }

  void _reset() {
    _api.text = AppSettings.defaultApiUrl;
    _dashboard.text = AppSettings.defaultDashboardUrl;
  }

  String? _validate(String? v) => AppSettings.isValidUrl(v ?? '') ? null : 'عنوان https صالح مطلوب';

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('الخادم')),
      body: Form(
        key: _form,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            TextFormField(
              controller: _api,
              textDirection: TextDirection.ltr,
              keyboardType: TextInputType.url,
              decoration: const InputDecoration(labelText: 'عنوان واجهة API', helperText: 'ينتهي عادة بـ /api/v1'),
              validator: _validate,
            ),
            const SizedBox(height: 16),
            TextFormField(
              controller: _dashboard,
              textDirection: TextDirection.ltr,
              keyboardType: TextInputType.url,
              decoration: const InputDecoration(labelText: 'عنوان لوحة التحكم'),
              validator: _validate,
            ),
            const SizedBox(height: 24),
            FilledButton(onPressed: _save, child: const Text('حفظ')),
            TextButton(onPressed: _reset, child: const Text('العناوين الافتراضية')),
          ],
        ),
      ),
    );
  }
}

/// "5 دقائق", "30 دقيقة", "ساعتين" for the relock choice.
String relockLabel(int minutes) => switch (minutes) {
      5 => '5 دقائق',
      30 => '30 دقيقة',
      120 => 'ساعتين',
      _ => '$minutes دقيقة',
    };
