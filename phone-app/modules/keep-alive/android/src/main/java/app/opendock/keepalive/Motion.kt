package app.opendock.keepalive

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager

/**
 * The accelerometer, in g, at the pace the app needs. expo-sensors asks Android for either its fastest rate, which made a
 * phone stop reporting altogether and costs battery, or five readings a second, too few to feel a shake.
 */
class Motion(private val send: (Map<String, Double>) -> Unit) : SensorEventListener {
  private var ms = 0

  fun setPace(context: Context, next: Int) {
    if (next == ms) return
    pause(context)
    ms = next
    resume(context)
  }

  fun resume(context: Context) {
    if (ms <= 0) return
    val sensors = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    // Android refuses anything quicker than 5 ms without a permission.
    sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)?.let { sensors.registerListener(this, it, maxOf(5, ms) * 1000) }
  }

  fun pause(context: Context) = (context.getSystemService(Context.SENSOR_SERVICE) as SensorManager).unregisterListener(this)

  override fun onSensorChanged(event: SensorEvent) {
    val (x, y, z) = event.values.map { (it / SensorManager.GRAVITY_EARTH).toDouble() }
    send(mapOf("x" to x, "y" to y, "z" to z))
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
}
