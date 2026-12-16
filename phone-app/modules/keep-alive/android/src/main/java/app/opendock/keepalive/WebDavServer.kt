package app.opendock.keepalive

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Just enough WebDAV for apps that sync one file: GET, HEAD and PUT with strong ETags and If-Match, plus MKCOL.
 * A request path is stored under its SHA-256, so no path a client sends can reach outside [dir].
 */
class WebDavServer(private val dir: File, port: Int, private val owner: String, private val password: () -> String, private val changePassword: () -> String) {
  private val history = File(dir, "versions")
  private val accountsFile = File(dir, "accounts.json")
  private var accounts = JSONObject()
  private var lastStamp = 0L
  private val socket = ServerSocket()
  private val workers = Executors.newFixedThreadPool(8)
  private val lock = Any()
  private val etags = HashMap<String, String>()
  private val status = ThreadLocal<Int>()
  private class Event(var time: Long, val from: String, val method: String, val path: String, val status: Int, var count: Int)
  // shortcut: the log lives in memory and starts empty after a restart; write it to a file if history must survive.
  private val events = ArrayDeque<Event>()

  // Repeats of the same request (a PC polls HEAD every 15 s) count up on one line.
  private fun record(from: String, method: String, path: String, code: Int) = synchronized(events) {
    val now = System.currentTimeMillis()
    val same = events.take(8).firstOrNull { it.from == from && it.method == method && it.path == path && it.status == code }
    if (same != null) { events.remove(same); same.time = now; same.count++; events.addFirst(same) }
    else { events.addFirst(Event(now, from, method, path, code, 1)); if (events.size > 500) events.removeLast() }
  }

  private fun log(output: OutputStream) {
    val list = JSONArray()
    synchronized(events) {
      for (e in events) list.put(JSONObject().put("time", e.time).put("from", e.from).put("method", e.method).put("path", e.path).put("status", e.status).put("count", e.count))
    }
    val body = list.toString().toByteArray()
    output.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray())
    output.write(body)
  }

  init {
    history.mkdirs()
    if (accountsFile.isFile) accounts = JSONObject(accountsFile.readText())
    dir.listFiles { file -> file.name.endsWith(".tmp") }?.forEach { it.delete() }
    socket.reuseAddress = true
    socket.bind(InetSocketAddress(port))
    Thread({
      while (!socket.isClosed) {
        val client = try { socket.accept() } catch (_: Exception) { Thread.sleep(200); continue }
        try { workers.execute { serve(client) } } catch (_: Exception) { client.close() }
      }
    }, "OpenDock-WebDAV").start()
  }

  fun close() {
    socket.close()
    workers.shutdownNow()
  }

  private fun serve(client: Socket) {
    try {
      client.use {
        it.soTimeout = 30_000
        val input = BufferedInputStream(it.getInputStream())
        val output = it.getOutputStream().buffered()
        handle(input, output, it.inetAddress?.hostAddress ?: "")
        output.flush()
        // Closing with unread bytes resets the connection, and the client would never see a 401 or 412.
        it.shutdownOutput()
        it.soTimeout = 2_000
        val rest = ByteArray(1 shl 14)
        var drained = 0L
        while (drained < MAX) {
          val n = input.read(rest)
          if (n < 0) break
          drained += n
        }
      }
    } catch (_: Exception) {
      // A client that hung up or sent nonsense; the next one is unaffected.
    }
  }

  private fun line(input: InputStream): String {
    val out = StringBuilder()
    while (true) {
      val c = input.read()
      if (c < 0 || c == '\n'.code) return out.toString().trimEnd('\r')
      require(out.length < 8192)
      out.append(c.toChar())
    }
  }

  private fun handle(input: InputStream, output: OutputStream, from: String) {
    val request = line(input).split(' ')
    if (request.size < 3) return reply(output, "400 Bad Request")
    val (method, target) = request
    val headers = HashMap<String, String>()
    while (true) {
      val header = line(input)
      if (header.isEmpty()) break
      require(headers.size < 100)
      val colon = header.indexOf(':')
      if (colon > 0) headers[header.substring(0, colon).trim().lowercase()] = header.substring(colon + 1).trim()
    }

    status.set(0)
    try {
      respond(method, target, headers, from, input, output)
    } finally {
      if (target != LOG_PATH || status.get() == 401) record(from, method.take(16), target.take(200), status.get() ?: 0)
    }
  }

  private fun respond(method: String, target: String, headers: Map<String, String>, from: String, input: InputStream, output: OutputStream) {
    val given = headers["authorization"]
      ?.takeIf { it.startsWith("Basic ", ignoreCase = true) }
      ?.let { try { Base64.decode(it.substring(6).trim(), Base64.DEFAULT) } catch (_: IllegalArgumentException) { null } }
    val user = given?.let { signedIn(String(it)) }
      ?: return reply(output, "401 Unauthorized", "WWW-Authenticate: Basic realm=\"Open Dock WebDAV\"\r\n")

    if (target.startsWith("/.opendock/")) {
      if (user != owner) return reply(output, "403 Forbidden")
      if (method == "GET" && target == LOG_PATH) return log(output)
      // The log may be read from the PC; anything that changes the server is for the phone itself.
      if (from != "127.0.0.1" && from != "::1") return reply(output, "403 Forbidden")
      return manage(method, target.removePrefix("/.opendock/"), output)
    }

    val path = target.substringBefore('?').trimEnd('/')
    // An app login gets its own files: its name is part of the key.
    val key = if (user == owner) path else "$user\u0000$path"
    val file = File(dir, hex(MessageDigest.getInstance("SHA-256").digest(key.toByteArray())))
    if (method == "PUT") File(dir, "${file.name}.path").let { if (!it.exists()) it.writeText(if (user == owner) path else "$user: $path") }
    when (method) {
      "OPTIONS" -> reply(output, "200 OK", "DAV: 1\r\nAllow: OPTIONS, GET, HEAD, PUT, MKCOL\r\n")
      "MKCOL" -> reply(output, "201 Created")
      "GET", "HEAD" -> get(method == "HEAD", file, headers, output)
      "PUT" -> put(file, headers, input, output)
      else -> reply(output, "405 Method Not Allowed", "Allow: OPTIONS, GET, HEAD, PUT, MKCOL\r\n")
    }
  }

  private fun signedIn(given: String): String? {
    val user = given.substringBefore(':')
    val secret = if (user == owner) password() else synchronized(lock) { accounts.optString(user) }
    if (secret.isEmpty()) return null
    return if (MessageDigest.isEqual(given.toByteArray(), "$user:$secret".toByteArray())) user else null
  }

  private fun json(output: OutputStream, value: JSONObject) {
    val body = value.toString().toByteArray()
    status.set(200)
    output.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray())
    output.write(body)
  }

  private fun manage(method: String, target: String, output: OutputStream) {
    val route = "$method ${target.substringBefore('?')}"
    val value = target.substringAfter('=', "")
    when (route) {
      "GET state" -> json(output, state())
      "POST password" -> json(output, JSONObject().put("password", changePassword()))
      "POST restore" -> if (restore(value)) json(output, JSONObject()) else reply(output, "404 Not Found")
      "POST accounts" -> {
        val made = synchronized(lock) {
          if (!value.matches(Regex("[A-Za-z0-9_-]{1,32}")) || value == owner || accounts.has(value)) null
          else WebDavSettings.randomPassword().also { accounts.put(value, it); saveAccounts() }
        }
        if (made == null) reply(output, "400 Bad Request") else json(output, JSONObject().put("password", made))
      }
      "POST accounts/remove" -> {
        synchronized(lock) { accounts.remove(value); saveAccounts() }
        json(output, JSONObject())
      }
      else -> reply(output, "404 Not Found")
    }
  }

  // Only called while holding [lock].
  private fun saveAccounts() {
    val temp = File(dir, "accounts.tmp")
    temp.writeText(accounts.toString())
    check(temp.renameTo(accountsFile))
  }

  private fun state(): JSONObject = synchronized(lock) {
    val versions = JSONArray()
    val kept = history.listFiles().orEmpty().sortedByDescending { it.name.substringAfter('.') }
    for (version in kept) {
      val name = File(dir, "${version.name.substringBefore('.')}.path").takeIf { it.isFile }?.readText() ?: "Unknown file"
      versions.put(JSONObject().put("id", version.name).put("path", name).put("size", version.length()).put("time", version.name.substringAfter('.').toLong()))
    }
    val list = JSONArray()
    for (name in accounts.keys()) list.put(JSONObject().put("name", name).put("password", accounts.getString(name)))
    JSONObject().put("bytes", dir.walkTopDown().filter { it.isFile }.sumOf { it.length() }).put("accounts", list).put("versions", versions)
  }

  // Only called while holding [lock]. Copies what [file] holds now into the history and drops all but the last 10.
  private fun keepVersion(file: File) {
    lastStamp = maxOf(System.currentTimeMillis(), lastStamp + 1)
    file.copyTo(File(history, "${file.name}.$lastStamp"))
    history.listFiles { old -> old.name.startsWith("${file.name}.") }.orEmpty()
      .sortedByDescending { it.name }.drop(10).forEach { it.delete() }
  }

  private fun restore(id: String): Boolean = synchronized(lock) {
    if (!id.matches(Regex("[0-9a-f]{64}\\.[0-9]+"))) return false
    val version = File(history, id)
    if (!version.isFile) return false
    val temp = version.copyTo(File(dir, "${UUID.randomUUID()}.tmp"))
    val file = File(dir, id.substringBefore('.'))
    if (file.isFile) keepVersion(file)
    etags.remove(file.name)
    temp.renameTo(file).also { temp.delete() }
  }

  private fun get(head: Boolean, file: File, headers: Map<String, String>, output: OutputStream) {
    var body: FileInputStream? = null
    var etag = ""
    var size = 0L
    // Opened under the lock: a PUT that renames over the file later leaves this stream on the old bytes.
    synchronized(lock) {
      if (file.isFile) {
        etag = etagOf(file)
        size = file.length()
        body = FileInputStream(file)
      }
    }
    val stream = body ?: return reply(output, "404 Not Found")
    stream.use {
      val common = "ETag: \"$etag\"\r\nCache-Control: no-store, no-transform\r\n"
      val known = headers["if-none-match"]
      if (known != null && (known.trim() == "*" || known.split(',').any { tag -> bare(tag) == etag })) {
        return reply(output, "304 Not Modified", common)
      }
      status.set(200)
      output.write("HTTP/1.1 200 OK\r\n${common}Content-Type: application/octet-stream\r\nContent-Length: $size\r\nConnection: close\r\n\r\n".toByteArray())
      if (!head) it.copyTo(output)
    }
  }

  private fun put(file: File, headers: Map<String, String>, input: InputStream, output: OutputStream) {
    val length = headers["content-length"]?.toLongOrNull() ?: return reply(output, "411 Length Required")
    if (length <= 0) return reply(output, "400 Bad Request")
    if (length > MAX) return reply(output, "413 Payload Too Large")
    if (headers["expect"].equals("100-continue", ignoreCase = true)) {
      output.write("HTTP/1.1 100 Continue\r\n\r\n".toByteArray())
      output.flush()
    }
    val temp = File(dir, "${UUID.randomUUID()}.tmp")
    try {
      val digest = MessageDigest.getInstance("SHA-256")
      FileOutputStream(temp).use { sink ->
        val buffer = ByteArray(1 shl 16)
        var left = length
        while (left > 0) {
          val n = input.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
          if (n < 0) return reply(output, "400 Bad Request")
          sink.write(buffer, 0, n)
          digest.update(buffer, 0, n)
          left -= n
        }
        sink.fd.sync()
      }
      val etag = hex(digest.digest())
      val saved = synchronized(lock) {
        val current = if (file.isFile) etagOf(file) else null
        val match = headers["if-match"]
        val stale = match != null && (current == null || (match.trim() != "*" && match.split(',').none { bare(it) == current }))
        val taken = headers["if-none-match"]?.trim() == "*" && current != null
        if (stale || taken) null
        else {
          if (current != null && current != etag) keepVersion(file)
          if (temp.renameTo(file)) { etags[file.name] = etag; true } else false
        }
      }
      when (saved) {
        null -> reply(output, "412 Precondition Failed")
        true -> reply(output, "201 Created", "ETag: \"$etag\"\r\n")
        false -> reply(output, "507 Insufficient Storage")
      }
    } finally {
      temp.delete()
    }
  }

  // Only called while holding [lock].
  private fun etagOf(file: File): String = etags.getOrPut(file.name) { DeltaPatch.sha256(file) }

  // Some clients send the ETag back without its quotes.
  private fun bare(tag: String) = tag.trim().removePrefix("W/").trim('"')

  private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }

  private fun reply(output: OutputStream, status: String, extra: String = "") {
    this.status.set(status.take(3).toInt())
    val length = if (status.startsWith("304")) "" else "Content-Length: 0\r\n"
    output.write("HTTP/1.1 $status\r\n$extra${length}Connection: close\r\n\r\n".toByteArray())
  }

  private companion object {
    const val MAX = 100L * 1024 * 1024
    const val LOG_PATH = "/.opendock/log"
  }
}
