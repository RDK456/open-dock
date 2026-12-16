package app.opendock.keepalive

import android.app.Activity
import android.view.KeyEvent
import android.view.Window

/** While on, the activity's volume buttons are reported instead of changing the phone's volume. */
object VolumeKeys {
  private class Intercept(val inner: Window.Callback, val onKey: (Boolean) -> Unit) : Window.Callback by inner {
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
      val up = event.keyCode == KeyEvent.KEYCODE_VOLUME_UP
      if (!up && event.keyCode != KeyEvent.KEYCODE_VOLUME_DOWN) return inner.dispatchKeyEvent(event)
      if (event.action == KeyEvent.ACTION_DOWN) onKey(up)
      return true
    }
  }

  fun set(activity: Activity, on: Boolean, onKey: (Boolean) -> Unit) = activity.runOnUiThread {
    val window = activity.window
    val current = window.callback
    if (on && current !is Intercept) window.callback = Intercept(current, onKey)
    if (!on && current is Intercept) window.callback = current.inner
  }
}
