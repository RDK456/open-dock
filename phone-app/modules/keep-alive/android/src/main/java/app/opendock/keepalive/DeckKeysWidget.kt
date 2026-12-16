package app.opendock.keepalive

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.RemoteViews
import android.widget.Toast
import org.json.JSONArray

/** Six keys from the PC deck's open page, on the home screen. Tapping the title reads them again. */
class DeckKeysWidget : AppWidgetProvider() {
  private val slots = intArrayOf(R.id.opendock_key_0, R.id.opendock_key_1, R.id.opendock_key_2, R.id.opendock_key_3, R.id.opendock_key_4, R.id.opendock_key_5)

  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = background(context) { draw(context) }

  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      PRESS -> {
        val id = intent.data?.lastPathSegment ?: return
        background(context) {
          val problem = PcLink.post(context, "key?id=${PcLink.encode(id)}")
          if (problem != null) Handler(Looper.getMainLooper()).post { Toast.makeText(context, problem, Toast.LENGTH_SHORT).show() }
        }
      }
      REFRESH -> background(context) { draw(context) }
      else -> super.onReceive(context, intent)
    }
  }

  private fun background(context: Context, work: () -> Unit) {
    val pending = goAsync()
    Thread {
      try { work() } finally { pending?.finish() }
    }.start()
  }

  private fun intent(context: Context, action: String, data: Uri): PendingIntent =
    PendingIntent.getBroadcast(context, 0, Intent(context, DeckKeysWidget::class.java).setAction(action).setData(data), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

  private fun draw(context: Context) {
    val views = RemoteViews(context.packageName, R.layout.opendock_widget)
    val answer = PcLink.json(context, "keys")
    val keys = try { answer?.let { JSONArray(it) } } catch (_: Exception) { null }
    views.setTextViewText(R.id.opendock_widget_title, when {
      !PcLink.paired(context) -> "Connect Open Dock to your PC"
      keys == null -> "Can't reach your PC. Tap to retry"
      keys.length() == 0 -> "No keys on this page. Tap to refresh"
      else -> PcLink.name(context) ?: "Open Dock"
    })
    views.setOnClickPendingIntent(R.id.opendock_widget_title, intent(context, REFRESH, Uri.parse("opendock-widget://refresh")))
    slots.forEachIndexed { index, slot ->
      val key = if (keys != null && index < keys.length()) keys.optJSONObject(index) else null
      if (key == null) {
        views.setViewVisibility(slot, View.INVISIBLE)
      } else {
        views.setViewVisibility(slot, View.VISIBLE)
        views.setTextViewText(slot, key.optString("label"))
        views.setOnClickPendingIntent(slot, intent(context, PRESS, Uri.Builder().scheme("opendock-widget").authority("key").appendPath(key.optString("id")).build()))
      }
    }
    val manager = AppWidgetManager.getInstance(context)
    manager.updateAppWidget(ComponentName(context, DeckKeysWidget::class.java), views)
  }

  companion object {
    const val PRESS = "app.opendock.keepalive.WIDGET_PRESS"
    const val REFRESH = "app.opendock.keepalive.WIDGET_REFRESH"
  }
}
