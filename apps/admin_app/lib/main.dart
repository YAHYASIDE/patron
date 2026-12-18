import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:http/http.dart' as http;

import 'alerts/alert_center.dart';
import 'alerts/alert_platform.dart';
import 'alerts/touch_feedback.dart';

import 'api/api_client.dart';
import 'app.dart';
import 'auth/biometric.dart';
import 'auth/session.dart';
import 'auth/token_store.dart';
import 'bank/bank_sync.dart';
import 'bank/listener_channel.dart';
import 'bank/notice_queue.dart';
import 'settings.dart';

Future<void> main() async {
  // بدل WidgetsFlutterBinding.ensureInitialized(): الربط نفسه مع وسيط أصوات اللمس.
  PatronBinding();

  final settings = await AppSettings.load();
  final alertsPlatform = MethodChannelAlerts();
  TouchFeedback.enabled = () => settings.touchSounds;
  if (alertsPlatform.supported) TouchFeedback.click = alertsPlatform.click;
  final api = ApiClient(
    httpClient: http.Client(),
    baseUrl: () => settings.apiUrl,
    tokens: SecureTokenStore(),
  );
  // Start waking the server now: it overlaps the fingerprint prompt.
  unawaited(api.wake());
  final session = SessionController(api: api, biometric: LocalAuthGate(), settings: settings);
  final bank = BankSync(
    platform: MethodChannelBankListener(),
    api: api,
    queue: NoticeQueue(
      store: PrefsQueueStore(),
      send: BankSync.senderFor(api, () => settings.deviceId),
    ),
    deviceId: () => settings.deviceId,
    canUpload: () => session.state == SessionState.signedIn,
  );

  final services = AppServices(
    settings: settings,
    api: api,
    session: session,
    bank: bank,
    alerts: (openUrl) => AlertCenter(
      settings: settings,
      api: api,
      platform: alertsPlatform,
      openUrl: openUrl,
      canPoll: () => session.state == SessionState.signedIn,
    ),
  );
  runApp(PatronAdminApp(services: services));
  await session.init();
}
