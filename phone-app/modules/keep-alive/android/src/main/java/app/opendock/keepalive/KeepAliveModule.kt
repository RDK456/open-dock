package app.opendock.keepalive

import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.facebook.react.modules.network.CustomClientBuilder
import com.facebook.react.modules.websocket.WebSocketModule
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class KeepAliveModule : Module() {
  @Volatile private var socketKey = ""
  private val motion = Motion { sendEvent("onMotion", it) }

  override fun definition() = ModuleDefinition {
    Name("KeepAlive")

    OnCreate {
      // The app's only encrypted WebSockets go to the PC.
      WebSocketModule.setCustomClientBuilder(CustomClientBuilder { builder ->
        val trust = PcTls.Trust { socketKey }
        builder.sslSocketFactory(PcTls.sockets(trust), trust).hostnameVerifier(PcTls.anyName)
      })
      // The WebDAV server is meant to be running whenever the phone is, unless it was switched off.
      appContext.reactContext?.let { if (WebDavSettings.enabled(it) && !WebDavSettings.running) WebDavSettings.start(it) }
    }

    Function("start") { title: String, text: String, microphone: Boolean ->
      val context = appContext.reactContext ?: return@Function
      val intent = Intent(context, KeepAliveService::class.java)
        .putExtra(KeepAliveService.TITLE, title)
        .putExtra(KeepAliveService.TEXT, text)
        .putExtra(KeepAliveService.MICROPHONE, microphone)
      // Android 12+ throws when the app is not in front (a state change can race the effect); that must not kill the app.
      try { ContextCompat.startForegroundService(context, intent) } catch (error: Exception) { }
    }

    // Back on the deck sends the app behind others instead of closing it, so the connection keeps going.
    Function("moveToBack") {
      appContext.currentActivity?.moveTaskToBack(true)
      Unit
    }

    Function("isIgnoringBatteryOptimizations") {
      val context = appContext.reactContext
      context != null && (context.getSystemService(android.content.Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(context.packageName)
    }

    // Android's own prompt to let Open Dock run without battery limits (phone makers' cleaners respect it too).
    Function("requestIgnoreBatteryOptimizations") {
      val activity = appContext.currentActivity
      activity?.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${activity.packageName}")))
      Unit
    }

    Function("canDrawOverlays") {
      appContext.reactContext?.let { Settings.canDrawOverlays(it) } ?: false
    }

    // Android's screen for "Display over other apps", which the voice island needs.
    Function("requestOverlayPermission") {
      val activity = appContext.currentActivity
      activity?.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${activity.packageName}")))
      Unit
    }

    Function("showIsland") { state: String, text: String ->
      appContext.reactContext?.let { IslandOverlay.show(it, state, text) }
      Unit
    }

    Function("hideIsland") {
      appContext.reactContext?.let { IslandOverlay.hide(it) }
      Unit
    }

    Function("stop") {
      appContext.reactContext?.let { context -> context.stopService(Intent(context, KeepAliveService::class.java)) }
      Unit
    }

    Function("webDavStatus") {
      val context = appContext.reactContext ?: throw IllegalStateException("no app context")
      // On but not running: the app was force-stopped, or Android never restarted the service.
      if (WebDavSettings.enabled(context) && !WebDavSettings.running && WebDavSettings.error == null) WebDavSettings.start(context)
      mapOf(
        "enabled" to WebDavSettings.enabled(context),
        "running" to WebDavSettings.running,
        "error" to WebDavSettings.error,
        "addresses" to WebDavSettings.addresses(),
        "local" to "http://127.0.0.1:${WebDavSettings.PORT}",
        "username" to WebDavSettings.USERNAME,
        "password" to WebDavSettings.password(context),
      )
    }

    // The pairing key of the PC the next encrypted WebSocket must belong to.
    Function("setSocketKey") { key: String -> socketKey = key }

    AsyncFunction("pairEncrypted") { host: String, port: Int, pin: String -> PcTls.pair(host, port, pin) }

    Function("setPcLink") { host: String, port: Int, token: String, name: String, secure: Boolean ->
      appContext.reactContext?.let { if (token.isEmpty()) PcLink.clear(it) else PcLink.set(it, host, port, token, name, secure) }
      Unit
    }

    Function("setRinging") { on: Boolean ->
      appContext.reactContext?.let { if (on) PhoneRinger.start(it) else PhoneRinger.stop() }
      Unit
    }

    Function("notificationsToPc") {
      val context = appContext.reactContext ?: throw IllegalStateException("no app context")
      mapOf("enabled" to PcNotificationListener.enabled(context), "allowed" to PcNotificationListener.allowed(context))
    }

    Function("setNotificationsToPc") { on: Boolean ->
      val context = appContext.reactContext ?: throw IllegalStateException("no app context")
      PcNotificationListener.setEnabled(context, on)
      if (on && !PcNotificationListener.allowed(context)) {
        context.startActivity(android.content.Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS").addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    }

    Events("onVolumeKey", "onMotion")

    // How often to read the phone's movement, in ms; 0 stops it. It also rests while the app is in the background.
    Function("setMotionPace") { ms: Int ->
      appContext.reactContext?.let { motion.setPace(it, ms) }
      Unit
    }
    OnActivityEntersBackground { appContext.reactContext?.let { motion.pause(it) } }
    OnActivityEntersForeground { appContext.reactContext?.let { motion.pause(it); motion.resume(it) } }
    OnDestroy { appContext.reactContext?.let { motion.pause(it) } }

    Function("setVolumeKeys") { on: Boolean ->
      appContext.currentActivity?.let { VolumeKeys.set(it, on) { up -> sendEvent("onVolumeKey", mapOf("up" to up)) } }
      Unit
    }

    Function("pcAction") { run: String ->
      val context = appContext.reactContext
      if (context != null) Thread { PcLink.post(context, "action?run=$run") }.start()
      Unit
    }

    Function("setWebDav") { on: Boolean ->
      appContext.reactContext?.let { WebDavSettings.set(it, on) }
      Unit
    }

    // Delta updates (see DeltaPatch): the installed APK's SHA-256, and the new APK rebuilt from it and a patch.
    AsyncFunction("installedApkSha256") {
      val context = appContext.reactContext ?: throw IllegalStateException("no app context")
      DeltaPatch.sha256(java.io.File(context.applicationInfo.sourceDir))
    }

    AsyncFunction("applyApkPatch") { patchPath: String, outPath: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("no app context")
      DeltaPatch.apply(java.io.File(context.applicationInfo.sourceDir), java.io.File(patchPath.removePrefix("file://")), java.io.File(outPath.removePrefix("file://")))
    }
  }
}
