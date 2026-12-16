package app.opendock.keepalive

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Handler
import android.os.Looper

/** "Find my phone": plays the alarm sound, which is heard on silent too, until stopped or for 30 seconds. */
object PhoneRinger {
  private var player: MediaPlayer? = null
  private val handler = Handler(Looper.getMainLooper())

  @Synchronized
  fun start(context: Context) {
    stop()
    val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
      ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE) ?: return
    player = try {
      MediaPlayer().apply {
        setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
        setDataSource(context.applicationContext, sound)
        isLooping = true
        prepare()
        start()
      }
    } catch (_: Exception) {
      null
    }
    handler.postDelayed(::stop, 30_000)
  }

  @Synchronized
  fun stop() {
    handler.removeCallbacksAndMessages(null)
    player?.release()
    player = null
  }
}
