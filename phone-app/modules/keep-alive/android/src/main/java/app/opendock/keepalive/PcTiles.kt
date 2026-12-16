package app.opendock.keepalive

import android.os.Handler
import android.os.Looper
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.widget.Toast

/** A Quick Settings tile that asks the paired PC to do one thing. */
abstract class PcTile(private val run: String, private val done: String) : TileService() {
  override fun onStartListening() {
    qsTile?.apply { state = if (PcLink.paired(this@PcTile)) Tile.STATE_INACTIVE else Tile.STATE_UNAVAILABLE; updateTile() }
  }

  override fun onClick() {
    // Anyone can reach Quick Settings on a locked phone. Locking the PC is safe there; sound and microphone are not.
    if (isLocked && run != "lock") return unlockAndRun { send() }
    send()
  }

  private fun send() {
    val context = applicationContext
    Thread {
      val message = PcLink.post(context, "action?run=$run") ?: done
      Handler(Looper.getMainLooper()).post { Toast.makeText(context, message, Toast.LENGTH_SHORT).show() }
    }.start()
  }
}

class LockPcTile : PcTile("lock", "PC locked")
class MutePcTile : PcTile("mute", "PC sound toggled")
class MicPcTile : PcTile("mic", "PC microphone toggled")
