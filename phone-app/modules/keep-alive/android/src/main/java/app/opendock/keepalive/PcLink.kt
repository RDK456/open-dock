package app.opendock.keepalive

import android.content.Context
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/** The paired PC, copied from the app so the share sheet and the tiles can reach it while the app is closed. */
object PcLink {
  private fun prefs(context: Context) = context.getSharedPreferences("opendock-pc-link", Context.MODE_PRIVATE)

  fun set(context: Context, host: String, port: Int, token: String, name: String, secure: Boolean) {
    prefs(context).edit().putString("host", host).putInt("port", port).putString("token", token).putString("name", name).putBoolean("secure", secure).apply()
  }

  fun clear(context: Context) = prefs(context).edit().clear().apply()

  fun name(context: Context): String? =
    prefs(context).takeIf { it.contains("token") }?.getString("name", null)?.ifEmpty { null }

  fun paired(context: Context) = prefs(context).contains("token")

  /** Encrypted once the app has been connected to this PC that way; it never goes back to plain. */
  private fun open(context: Context, token: String, path: String): HttpURLConnection {
    val saved = prefs(context)
    val host = saved.getString("host", "")!!.let { if (it.contains(':') && !it.startsWith("[")) "[$it]" else it }
    val address = "$host:${saved.getInt("port", 0)}/phone/$path"
    return if (saved.getBoolean("secure", false)) PcTls.open("https://$address", PcTls.Trust { token }) else URL("http://$address").openConnection() as HttpURLConnection
  }

  /** POSTs to the PC and returns null on success, or a sentence saying what went wrong. Call off the main thread. */
  fun post(context: Context, path: String, body: InputStream? = null): String? {
    val saved = prefs(context)
    val token = saved.getString("token", null) ?: return "Connect Open Dock to your PC first."
    var connection: HttpURLConnection? = null
    return try {
      connection = open(context, token, path)
      connection.requestMethod = "POST"
      connection.connectTimeout = 5_000
      connection.readTimeout = 30_000
      connection.instanceFollowRedirects = false
      connection.setRequestProperty("Authorization", "Bearer $token")
      connection.doOutput = true
      if (body == null) connection.setFixedLengthStreamingMode(0) else connection.setChunkedStreamingMode(64 * 1024)
      connection.outputStream.use { out -> body?.copyTo(out, 64 * 1024) }
      when (connection.responseCode) {
        in 200..299 -> null
        401 -> "Pair with your PC again."
        404 -> "Update Open Dock on your PC."
        413 -> "That file is over 2 GB."
        507 -> "Your PC could not save it. Check its free space."
        else -> "Your PC could not do that."
      }
    } catch (_: Exception) {
      "Can't reach your PC. Is Open Dock running, on the same Wi-Fi?"
    } finally {
      connection?.disconnect()
    }
  }

  /** A small JSON request to the PC. Returns the response body, or null if it failed. Call off the main thread. */
  fun json(context: Context, path: String, body: String? = null): String? {
    val saved = prefs(context)
    val token = saved.getString("token", null) ?: return null
    var connection: HttpURLConnection? = null
    return try {
      connection = open(context, token, path)
      connection.connectTimeout = 5_000
      connection.readTimeout = 35_000
      connection.instanceFollowRedirects = false
      connection.setRequestProperty("Authorization", "Bearer $token")
      if (body != null) {
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(body.toByteArray()) }
      }
      if (connection.responseCode in 200..299) connection.inputStream.use { it.readBytes().decodeToString() } else null
    } catch (_: Exception) {
      null
    } finally {
      connection?.disconnect()
    }
  }

  fun encode(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
}
