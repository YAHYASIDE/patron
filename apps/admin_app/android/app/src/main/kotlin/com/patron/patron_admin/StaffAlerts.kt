package com.patron.patron_admin

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings

/**
 * تنبيهات الفريق على أندرويد (الجسر في lib/alerts/alert_platform.dart):
 * قنوات الإشعارات، النغمتان الأصليتان في res/raw، الاهتزاز، ونقرة اللمس.
 *
 * معرّفات القنوات جديدة ومرقّمة (v1): أندرويد لا يسمح بتغيير صوت قناة بعد إنشائها،
 * فأي تغيير لاحق في الصوت يحتاج معرّفًا جديدًا (v2) وحذف القديم.
 */
object StaffAlerts {
    const val URGENT = "patron_staff_urgent_v1"
    const val NORMAL = "patron_staff_normal_v1"
    const val SILENT = "patron_staff_silent_v1"

    /** نمط اهتزاز قوي للعاجل، وقصير للعادي (بالمللي ثانية: انتظار، اهتزاز، ...). */
    val URGENT_PATTERN = longArrayOf(0, 450, 150, 450, 150, 900)
    val NORMAL_PATTERN = longArrayOf(0, 200)

    private var player: MediaPlayer? = null

    fun soundUri(context: Context, urgent: Boolean): Uri {
        // نشير إلى المعرّف الرقمي R.raw.* حتى لا يحذف مصغّر الموارد الملف في نسخة الإصدار.
        val id = if (urgent) R.raw.patron_alert_urgent else R.raw.patron_alert_normal
        return Uri.parse("android.resource://${context.packageName}/$id")
    }

    private fun notificationAudio(): AudioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()

    /** تُنشأ مرة واحدة؛ إعادة الإنشاء بالمعرّف نفسه لا تغيّر الصوت ولا إعدادات المالك. */
    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        val urgent = NotificationChannel(URGENT, "عاجل", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "إيصالات دفع للمراجعة، شحن محفظة، طلبات مورّد فاشلة، استرجاع، تنبيهات قاعدة البيانات والنسخ الاحتياطي"
            setSound(soundUri(context, true), notificationAudio())
            enableVibration(true)
            vibrationPattern = URGENT_PATTERN
            enableLights(true)
            lightColor = Color.RED
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            setShowBadge(true)
        }
        val normal = NotificationChannel(NORMAL, "عادي", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "بقية تنبيهات الفريق"
            setSound(soundUri(context, false), notificationAudio())
            enableVibration(true)
            vibrationPattern = NORMAL_PATTERN
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            setShowBadge(true)
        }
        val silent = NotificationChannel(SILENT, "صامت (أثناء الكتم)", NotificationManager.IMPORTANCE_LOW).apply {
            description = "تنبيهات تصل أثناء الكتم المؤقت أو بعد إيقاف أصوات الإشعارات"
            setSound(null, null)
            enableVibration(false)
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            setShowBadge(true)
        }
        nm.createNotificationChannels(listOf(urgent, normal, silent))
    }

    fun canPost(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return false
        val nm = context.getSystemService(NotificationManager::class.java) ?: return false
        return nm.areNotificationsEnabled()
    }

    /** إشعار في شريط الهاتف. المحتوى يُخفى على شاشة القفل ويظهر بدله نص عام. */
    fun post(context: Context, id: Int, channel: String, title: String, body: String, count: Int) {
        if (!canPost(context)) return
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        val urgent = channel == URGENT
        val open = PendingIntent.getActivity(
            context,
            0,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val color = if (urgent) Color.rgb(0xB9, 0x1C, 0x1C) else Color.rgb(0x0D, 0x6D, 0x64)
        val publicVersion = builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_patron)
            .setColor(color)
            .setContentTitle(if (urgent) "تنبيه عاجل من Patron" else "تنبيه جديد من Patron")
            .setContentText("افتح التطبيق لعرض التفاصيل")
            .build()
        val b = builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_patron)
            .setColor(color)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
            .setWhen(System.currentTimeMillis())
            .setShowWhen(true)
        if (count > 1) b.setNumber(count)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) legacyAlert(context, b, channel)
        nm.notify(id, b.build())
    }

    private fun builder(context: Context, channel: String): Notification.Builder =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, channel)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }

    /** قبل أندرويد 8 لا توجد قنوات: الصوت والاهتزاز والأولوية تُضبط على الإشعار نفسه. */
    @Suppress("DEPRECATION")
    private fun legacyAlert(context: Context, b: Notification.Builder, channel: String) {
        when (channel) {
            URGENT -> b.setPriority(Notification.PRIORITY_MAX)
                .setSound(soundUri(context, true), notificationAudio())
                .setVibrate(URGENT_PATTERN)
                .setLights(Color.RED, 800, 800)
            NORMAL -> b.setPriority(Notification.PRIORITY_DEFAULT)
                .setSound(soundUri(context, false), notificationAudio())
                .setVibrate(NORMAL_PATTERN)
            else -> b.setPriority(Notification.PRIORITY_LOW)
        }
    }

    fun cancel(context: Context, id: Int) {
        context.getSystemService(NotificationManager::class.java)?.cancel(id)
    }

    /**
     * تشغيل النغمة داخل التطبيق. يحترم وضع الهاتف: لا صوت في الصامت أو الاهتزاز.
     * يعيد "played" أو "silent" أو "vibrate".
     */
    fun play(context: Context, urgent: Boolean): String {
        val audio = context.getSystemService(AudioManager::class.java)
        when (audio?.ringerMode) {
            AudioManager.RINGER_MODE_SILENT -> return "silent"
            AudioManager.RINGER_MODE_VIBRATE -> return "vibrate"
        }
        player?.release()
        val p = MediaPlayer()
        player = p
        p.setAudioAttributes(notificationAudio())
        p.setDataSource(context, soundUri(context, urgent))
        p.setOnPreparedListener { it.start() }
        p.setOnCompletionListener {
            it.release()
            if (player === it) player = null
        }
        p.setOnErrorListener { mp, _, _ ->
            mp.release()
            if (player === mp) player = null
            true
        }
        p.prepareAsync()
        return "played"
    }

    fun vibrate(context: Context, urgent: Boolean) {
        val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
        if (vibrator == null || !vibrator.hasVibrator()) return
        val pattern = if (urgent) URGENT_PATTERN else NORMAL_PATTERN
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1))
        } else {
            @Suppress("DEPRECATION")
            vibrator.vibrate(pattern, -1)
        }
    }

    /**
     * نقرة اللمس. نسخة playSoundEffect بمستوى صوت تعمل حتى لو كانت «أصوات اللمس» في
     * إعدادات أندرويد مطفأة، فمفتاح التطبيق هو الذي يقرر. الوضع الصامت يكتمها.
     */
    fun click(context: Context) {
        context.getSystemService(AudioManager::class.java)?.playSoundEffect(AudioManager.FX_KEY_CLICK, -1f)
    }

    /** يفتح إعدادات إشعارات التطبيق (حين رفض المالك الإذن سابقًا). */
    fun openSettings(context: Context) {
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
        }
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}
