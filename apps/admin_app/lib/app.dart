import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import 'alerts/alert_center.dart';
import 'alerts/alert_platform.dart';
import 'api/api_client.dart';
import 'auth/session.dart';
import 'bank/bank_sync.dart';
import 'screens/lock_screen.dart';
import 'screens/login_screen.dart';
import 'screens/shell.dart';
import 'settings.dart';
import 'theme.dart';

/// Everything the screens need, built once in main() (or by a test).
class AppServices {
  AppServices({
    required this.settings,
    required this.api,
    required this.session,
    required this.bank,
    Future<bool> Function(Uri uri)? openUrl,
    AlertCenter Function(Future<bool> Function(Uri uri) openUrl)? alerts,
  }) : openUrl = openUrl ?? _launch {
    this.alerts = alerts?.call(this.openUrl) ??
        AlertCenter(
          settings: settings,
          api: api,
          platform: const NoAlertPlatform(),
          openUrl: this.openUrl,
          canPoll: () => session.state == SessionState.signedIn,
        );
  }

  final AppSettings settings;
  final ApiClient api;
  final SessionController session;
  final BankSync bank;

  /// تنبيهات الفريق: الفحص الدوري، الأصوات، الشريط، والشارة.
  late final AlertCenter alerts;

  /// Opens a dashboard page in the browser.
  final Future<bool> Function(Uri uri) openUrl;

  static Future<bool> _launch(Uri uri) => launchUrl(uri, mode: LaunchMode.externalApplication);
}

class Services extends InheritedWidget {
  const Services({super.key, required this.services, required super.child});

  final AppServices services;

  static AppServices of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<Services>()!.services;

  @override
  bool updateShouldNotify(Services oldWidget) => services != oldWidget.services;
}

class PatronAdminApp extends StatefulWidget {
  const PatronAdminApp({super.key, required this.services});

  final AppServices services;

  @override
  State<PatronAdminApp> createState() => _PatronAdminAppState();
}

class _PatronAdminAppState extends State<PatronAdminApp> with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final s = widget.services;
    if (state == AppLifecycleState.paused) {
      s.session.didEnterBackground();
      // في الخلفية يصل التنبيه إشعارًا في شريط الهاتف بدل الشريط داخل التطبيق.
      s.alerts.foreground = false;
    }
    if (state == AppLifecycleState.resumed) {
      s.alerts.foreground = true;
      s.session.didResume();
      // Back from Android's notification-access screen, or a while away.
      s.bank.refreshState();
      if (s.session.state == SessionState.signedIn) {
        s.bank.sync();
        s.alerts.poll();
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Services(
      services: widget.services,
      child: MaterialApp(
        title: 'Patron الإدارة',
        debugShowCheckedModeBanner: false,
        theme: buildTheme(Brightness.light),
        darkTheme: buildTheme(Brightness.dark),
        // Arabic first; the layout is right-to-left.
        locale: const Locale('ar'),
        supportedLocales: const [Locale('ar'), Locale('en'), Locale('fr')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        home: ListenableBuilder(
          listenable: widget.services.session,
          builder: (context, _) => switch (widget.services.session.state) {
            SessionState.loading => const _Splash(),
            SessionState.signedOut => const LoginScreen(),
            SessionState.locked => const LockScreen(),
            SessionState.signedIn => const Shell(),
          },
        ),
      ),
    );
  }
}

/// Same colour as Android's launch screen (res/drawable*/launch_background.xml),
/// so opening the app goes straight from the icon to the brand, with no white flash.
class _Splash extends StatelessWidget {
  const _Splash();

  @override
  Widget build(BuildContext context) => const Scaffold(
        backgroundColor: Brand.teal,
        body: Center(
          child: Text('patron',
              style: TextStyle(color: Colors.white, fontSize: 34, fontWeight: FontWeight.w800, letterSpacing: 1)),
        ),
      );
}
