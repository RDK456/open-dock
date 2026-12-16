package app.opendock.keepalive

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.widget.Toast

/** "Send to PC" in the share sheet. It always asks first: any app can open an exported activity. */
class ShareToPcActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Only other apps' content: a file:// path or our own provider could name Open Dock's private files.
    val files = streams().filter { it.scheme == "content" && it.authority?.startsWith(packageName) != true }
    val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.takeIf { files.isEmpty() && it.isNotBlank() }
    if (files.isEmpty() && text == null) return done("There is nothing to send.")
    if (!PcLink.paired(this)) return done("Connect Open Dock to your PC first.")
    val what = when {
      text != null -> "this text"
      files.size == 1 -> nameOf(files[0])
      else -> "${files.size} files"
    }
    AlertDialog.Builder(this)
      .setTitle("Send to ${PcLink.name(this) ?: "your PC"}?")
      .setMessage("$what\n\nIt is saved in Downloads\\Open Dock.")
      .setNegativeButton("Cancel") { _, _ -> finish() }
      .setOnCancelListener { finish() }
      .setPositiveButton("Send") { _, _ -> send(files, text) }
      .show()
  }

  @Suppress("DEPRECATION")
  private fun streams(): List<Uri> = when (intent.action) {
    Intent.ACTION_SEND -> listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
    Intent.ACTION_SEND_MULTIPLE -> intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
    else -> emptyList()
  }

  private fun nameOf(uri: Uri): String = try {
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    }
  } catch (_: Exception) {
    null
  } ?: uri.lastPathSegment ?: "file"

  private fun send(files: List<Uri>, text: String?) {
    Toast.makeText(this, "Sending to your PC…", Toast.LENGTH_SHORT).show()
    // The activity stays until the upload ends: the permission to read the shared files is tied to it.
    Thread {
      var error: String? = null
      if (text != null) error = PcLink.post(this, "file?name=shared-text.txt", text.byteInputStream())
      for (uri in files) {
        error = try {
          contentResolver.openInputStream(uri)?.use { PcLink.post(this, "file?name=${PcLink.encode(nameOf(uri))}", it) }
            ?: "Could not read that file."
        } catch (_: Exception) {
          "Could not read that file."
        }
        if (error != null) break
      }
      runOnUiThread { done(error ?: "Sent to your PC.") }
    }.start()
  }

  private fun done(message: String) {
    Toast.makeText(applicationContext, message, Toast.LENGTH_LONG).show()
    finish()
  }
}
