package mr.patron.patron_mobile

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "mr.patron/store")
            .setMethodCallHandler { call, result ->
                if (call.method != "openTool") {
                    result.notImplemented()
                    return@setMethodCallHandler
                }
                val destination = Uri.parse(call.arguments as? String ?: "")
                // الوجهتان من إعداد بناء التطبيق، ولا يُمرّر لهما أي محتوى من البحث أو الصور.
                if (destination.scheme != "https" || destination.host.isNullOrBlank() ||
                    destination.userInfo != null || destination.path != "/products" ||
                    destination.query !in setOf("photo=1", "guide=1") || destination.fragment != null) {
                    result.success(false)
                    return@setMethodCallHandler
                }
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, destination).addCategory(Intent.CATEGORY_BROWSABLE))
                    result.success(true)
                } catch (_: ActivityNotFoundException) {
                    result.success(false)
                } catch (_: SecurityException) {
                    result.success(false)
                }
            }
    }
}
