package app.opendock.keepalive

import java.net.HttpURLConnection
import java.net.URL
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509TrustManager

/**
 * The encrypted link to the PC. No authority signs the PC's certificate; its name holds a code made from the
 * pairing key and the certificate's own public key, which only a PC that has the pairing key can make
 * (phone_link.rs on the PC). So this phone accepts exactly the PC it was paired with. Plain Java, no Android.
 */
object PcTls {
  /** In the error of a connection to a PC that does not have this pairing key. */
  const val UNPAIRED = "opendock-unpaired"

  /** `proof` in the PC's phone_link.rs must match this. */
  fun proof(pairingKey: String, publicKey: ByteArray): String {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(pairingKey.toByteArray(), "HmacSHA256"))
    mac.update("opendock-link-1".toByteArray())
    return mac.doFinal(publicKey).joinToString("") { "%02x".format(it) }
  }

  fun vouches(certificate: X509Certificate, pairingKey: String): Boolean {
    // A name can hold several codes: one for the pairing key, one for a guest's.
    val codes = certificate.subjectX500Principal.getName("RFC2253").split(',').map { it.substringAfter('=') }
    return pairingKey.length == 64 && proof(pairingKey, certificate.publicKey.encoded) in codes
  }

  /** Trusts only the PC that holds the key `pairingKey` returns at that moment. */
  class Trust(private val pairingKey: () -> String) : X509TrustManager {
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
      if (chain.isEmpty() || !vouches(chain[0], pairingKey())) throw CertificateException(UNPAIRED)
    }
    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw CertificateException("not a server")
    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
  }

  /** Only while pairing by PIN, before there is a key to check with: [pair] checks the certificate afterwards. */
  private class Remember : X509TrustManager {
    var seen: X509Certificate? = null
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) { seen = chain[0] }
    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw CertificateException("not a server")
    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
  }

  /** The PC has no host name to check; [Trust] is what identifies it. */
  val anyName = HostnameVerifier { _, _ -> true }

  fun sockets(trust: X509TrustManager): SSLSocketFactory =
    SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }.socketFactory

  fun open(url: String, trust: X509TrustManager): HttpURLConnection =
    (URL(url).openConnection() as HttpsURLConnection).apply {
      sslSocketFactory = sockets(trust)
      hostnameVerifier = anyName
      instanceFollowRedirects = false
    }

  /**
   * Trades the PIN for the pairing key over an encrypted connection, so nobody listening gets the key.
   * Returns the key, "wrong_pin", or null when the PC has no encrypted link (or did not answer).
   */
  fun pair(host: String, port: Int, pin: String): String? {
    val trust = Remember()
    var connection: HttpURLConnection? = null
    return try {
      connection = open("https://$host:$port/pair", trust)
      connection.connectTimeout = 5_000
      connection.readTimeout = 6_000
      connection.requestMethod = "POST"
      connection.doOutput = true
      connection.setRequestProperty("Content-Type", "application/json")
      connection.outputStream.use { it.write("{\"pin\":\"${pin.filter(Char::isDigit)}\"}".toByteArray()) }
      if (connection.responseCode == 403) return "wrong_pin"
      val reply = connection.inputStream.use { it.readBytes().decodeToString() }
      val key = Regex("\"token\"\\s*:\\s*\"([0-9a-fA-F]{64})\"").find(reply)?.groupValues?.get(1) ?: return null
      // The PC that answered must be the one the key belongs to.
      key.takeIf { trust.seen?.let { seen -> vouches(seen, key) } == true }
    } catch (_: Exception) {
      null
    } finally {
      connection?.disconnect()
    }
  }
}
