package app.opendock.keepalive

import android.app.Notification
import android.app.RemoteInput
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/** Forwards notifications to the paired PC, when turned on, and sends back what is typed as a reply there. */
class PcNotificationListener : NotificationListenerService() {
  private val sender = Executors.newSingleThreadExecutor()
  private val replyable = ConcurrentHashMap<String, Pair<Long, Notification.Action>>()
  private var poller: Thread? = null
  // Apps re-post a notification many times without changing what it says.
  private val lastSent = ConcurrentHashMap<String, String>()

  override fun onNotificationRemoved(removed: StatusBarNotification) {
    lastSent.remove(removed.key)
  }

  override fun onNotificationPosted(posted: StatusBarNotification) {
    if (!enabled(this) || !PcLink.paired(this) || posted.packageName == packageName || posted.isOngoing) return
    val notification = posted.notification
    if (notification.flags and Notification.FLAG_GROUP_SUMMARY != 0 || notification.visibility == Notification.VISIBILITY_SECRET) return
    val title = notification.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
    val text = notification.extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty()
    if (title.isBlank() && text.isBlank()) return
    val action = notification.actions?.firstOrNull { action -> action.remoteInputs?.any { it.allowFreeFormInput } == true }
    if (action != null) replyable[posted.key] = System.currentTimeMillis() to action
    val content = "$title\n$text"
    if (lastSent.put(posted.key, content) == content) return
    val app = try {
      packageManager.getApplicationLabel(packageManager.getApplicationInfo(posted.packageName, 0)).toString()
    } catch (_: Exception) {
      posted.packageName
    }
    val body = JSONObject().put("key", posted.key).put("app", app).put("title", title.take(200)).put("text", text.take(1000)).put("canReply", action != null).toString()
    sender.execute { PcLink.json(this, "notification", body) }
    if (action != null) listenForReplies()
  }

  // Waits on the PC for replies only while a message from the last 10 minutes can take one.
  @Synchronized
  private fun listenForReplies() {
    if (poller?.isAlive == true) return
    poller = Thread {
      while (enabled(this)) {
        replyable.entries.removeAll { System.currentTimeMillis() - it.value.first > 10 * 60_000 }
        if (replyable.isEmpty()) break
        val answer = PcLink.json(this, "replies")
        if (answer == null) { Thread.sleep(5_000); continue }
        val list = try { JSONArray(answer) } catch (_: Exception) { JSONArray() }
        for (i in 0 until list.length()) {
          val reply = list.getJSONObject(i)
          replyable[reply.getString("key")]?.let { send(it.second, reply.getString("text")) }
        }
      }
    }.also { it.start() }
  }

  private fun send(action: Notification.Action, text: String) {
    val inputs = action.remoteInputs ?: return
    val intent = Intent()
    val values = Bundle()
    inputs.filter { it.allowFreeFormInput }.forEach { values.putCharSequence(it.resultKey, text) }
    RemoteInput.addResultsToIntent(inputs, intent, values)
    try { action.actionIntent.send(this, 0, intent) } catch (_: Exception) { /* the app withdrew it */ }
  }

  companion object {
    private fun prefs(context: Context) = context.getSharedPreferences("opendock-pc-notifications", Context.MODE_PRIVATE)

    fun enabled(context: Context) = prefs(context).getBoolean("enabled", false)

    fun setEnabled(context: Context, on: Boolean) = prefs(context).edit().putBoolean("enabled", on).apply()

    fun allowed(context: Context): Boolean {
      val own = ComponentName(context, PcNotificationListener::class.java)
      return Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners")
        ?.split(':')?.any { ComponentName.unflattenFromString(it) == own } == true
    }
  }
}
