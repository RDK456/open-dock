package app.opendock.keepalive

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.io.File
import java.net.Inet4Address
import java.net.NetworkInterface
import java.security.SecureRandom

/** The WebDAV server's saved switch and sign-in, in app-private preferences. */
object WebDavSettings {
  const val PORT = 39480
  const val USERNAME = "opendock"
  @Volatile var error: String? = null
  @Volatile var running = false

  private fun prefs(context: Context) = context.getSharedPreferences("opendock-webdav", Context.MODE_PRIVATE)

  fun enabled(context: Context) = prefs(context).getBoolean("enabled", true)

  @Synchronized
  fun password(context: Context): String {
    return prefs(context).getString("password", null) ?: newPassword(context)
  }

  @Synchronized
  fun newPassword(context: Context): String {
    val made = randomPassword()
    prefs(context).edit().putString("password", made).commit()
    return made
  }

  fun randomPassword(): String {
    val letters = "abcdefghjkmnpqrstuvwxyz23456789"
    val random = SecureRandom()
    return String(CharArray(16) { letters[random.nextInt(letters.length)] })
  }

  fun set(context: Context, on: Boolean) {
    prefs(context).edit().putBoolean("enabled", on).commit()
    error = null
    if (on) return start(context)
    jobs(context).cancel(JOB)
    context.stopService(Intent(context, WebDavService::class.java))
  }

  private const val JOB = 4022
  private fun jobs(context: Context) = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler

  fun start(context: Context) {
    // Android gives up on a boot start that times out and may kill the service later; this tries again every 15 min.
    if (jobs(context).getPendingJob(JOB) == null) {
      jobs(context).schedule(
        JobInfo.Builder(JOB, ComponentName(context, WebDavJob::class.java)).setPeriodic(15 * 60_000L).setPersisted(true).build(),
      )
    }
    try {
      ContextCompat.startForegroundService(context, Intent(context, WebDavService::class.java))
    } catch (refused: Exception) {
      error = "Android did not let the server start. Open the app and try again."
    }
  }

  fun addresses(): List<String> = try {
    NetworkInterface.getNetworkInterfaces().toList()
      .filter { it.isUp && !it.isLoopback && !it.name.startsWith("rmnet") && !it.name.startsWith("dummy") }
      .flatMap { it.inetAddresses.toList() }
      .filterIsInstance<Inet4Address>()
      .map { "http://${it.hostAddress}:$PORT" }
  } catch (_: Exception) {
    emptyList()
  }
}

/** Keeps the WebDAV server running with the app closed. START_STICKY: Android brings it back if it kills it. */
class WebDavService : Service() {
  private var server: WebDavServer? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(CHANNEL, "WebDAV server", NotificationManager.IMPORTANCE_LOW).apply {
          description = "Shown while the WebDAV server is on"
          setShowBadge(false)
        },
      )
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val notification = NotificationCompat.Builder(this, CHANNEL)
      .setContentTitle("WebDAV server is on")
      .setContentText("Port ${WebDavSettings.PORT}. Turn it off in Open Dock, Settings, WebDAV.")
      .setSmallIcon(applicationInfo.icon)
      .setOngoing(true)
      .setSilent(true)
      .setContentIntent(open)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .build()
    try {
      val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE else 0
      ServiceCompat.startForeground(this, 4022, notification, type)
    } catch (refused: Exception) {
      WebDavSettings.error = "Android did not let the server start. Open the app and try again."
      stopSelf()
      return START_NOT_STICKY
    }
    if (!WebDavSettings.enabled(this)) {
      stopSelf()
      return START_NOT_STICKY
    }
    if (server == null) {
      try {
        server = WebDavServer(File(filesDir, "webdav"), WebDavSettings.PORT, WebDavSettings.USERNAME, { WebDavSettings.password(this) }, { WebDavSettings.newPassword(this) })
      } catch (failed: Exception) {
        WebDavSettings.error = "Could not open port ${WebDavSettings.PORT}: ${failed.message}"
        stopSelf()
        return START_NOT_STICKY
      }
      // Without these the CPU sleeps and Wi-Fi drops packets once the screen is off.
      wakeLock = (getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OpenDock::WebDav")
        .apply { setReferenceCounted(false); acquire() }
      @Suppress("DEPRECATION")
      wifiLock = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
        .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "OpenDock::WebDav")
        .apply { setReferenceCounted(false); acquire() }
    }
    WebDavSettings.error = null
    WebDavSettings.running = true
    return START_STICKY
  }

  override fun onDestroy() {
    WebDavSettings.running = false
    server?.close()
    server = null
    wakeLock?.release()
    wifiLock?.release()
    wakeLock = null
    wifiLock = null
    super.onDestroy()
  }

  companion object {
    const val CHANNEL = "opendock-webdav"
  }
}

/** The watchdog: starts the server if it is meant to be on and is not. */
class WebDavJob : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    if (WebDavSettings.enabled(this) && !WebDavSettings.running) WebDavSettings.start(this)
    return false
  }

  override fun onStopJob(params: JobParameters) = false
}

/** Starts the server again after a reboot or an app update, if it was on. */
class WebDavBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    if (WebDavSettings.enabled(context)) WebDavSettings.start(context)
  }
}
