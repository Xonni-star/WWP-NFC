package com.wachtwerk.timetracking.update

import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Environment
import androidx.core.content.FileProvider
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

/**
 * Update-Prüfung der Terminal-App (Stufe 1).
 *
 * Ablauf:
 *  1. Die Homepage stellt eine kleine Versionsdatei bereit
 *     (downloads/terminal-version.json mit versionCode, apkUrl, sha256).
 *  2. Beim Start vergleicht die App ihren eigenen versionCode damit.
 *  3. Ist eine neuere Version vorhanden, wird die APK heruntergeladen, die
 *     SHA-256-Prüfsumme kontrolliert und der Android-Installationsdialog
 *     geöffnet. Der Mitarbeiter bestätigt die Installation.
 *
 * Eine lautlose Installation ist ohne Device-Owner-Rechte nicht möglich;
 * deshalb bleibt die Bestätigung durch den Anwender nötig.
 */
object UpdateChecker {
    // Abfrage der Versionsdatei; die Adresse zeigt auf die Firmen-Homepage.
    const val VERSION_URL = "https://alfasecuritysoft.de/downloads/terminal-version.json"

    // Dateiname im Download-Ordner der App. Bewusst versionsspezifisch:
    // Der frühere feste Name "wachtwerk-terminal.apk" kollidierte mit einer
    // bereits vorhandenen Datei; der DownloadManager legte dann eine Datei
    // mit Suffix an, während der Empfänger weiter die alte Datei prüfte.
    // Mit dem Versionscode im Namen ist die Zieldatei eindeutig und ein
    // alter Rest mit derselben Version wird vor dem Download entfernt.
    internal fun downloadFileName(versionCode: Int): String = "wachtwerk-terminal-$versionCode.apk"

    // Ergebnis der Prüfung: null = keine Prüfung möglich, false = aktuell,
    // true = Update heruntergeladen und Installation angeboten.
    fun checkOnStart(context: Context, onResult: (String) -> Unit) {
        val owner = context as androidx.lifecycle.LifecycleOwner
        owner.lifecycleScope.launch(Dispatchers.IO) {
            val message = try {
                val info = fetchVersionInfo()
                val installed = installedVersionCode(context)
                if (info.versionCode <= installed) {
                    "Terminal ist aktuell (${info.versionName})."
                } else {
                    downloadAndInstall(context, info)
                    "Update ${info.versionName} wird heruntergeladen …"
                }
            } catch (error: Exception) {
                // Ohne Internet oder bei Serverfehlern normal weiterarbeiten.
                "Update-Prüfung nicht möglich: ${error.message ?: "unbekannter Fehler"}"
            }
            withContext(Dispatchers.Main) { onResult(message) }
        }
    }

    private data class VersionInfo(
        val versionCode: Int,
        val versionName: String,
        val apkUrl: String,
        val sha256: String
    )

    private fun fetchVersionInfo(): VersionInfo {
        val connection = Uri.parse(VERSION_URL).let { java.net.URL(it.toString()).openConnection() }
        connection.connectTimeout = 10_000
        connection.readTimeout = 10_000
        val text = connection.getInputStream().bufferedReader().use { it.readText() }
        val json = JSONObject(text)
        return VersionInfo(
            versionCode = json.getInt("versionCode"),
            versionName = json.optString("versionName"),
            apkUrl = json.getString("apkUrl"),
            sha256 = json.optString("sha256").lowercase()
        )
    }

    private fun installedVersionCode(context: Context): Int {
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        @Suppress("DEPRECATION")
        return info.versionCode
    }

    // Lädt die APK über den DownloadManager und öffnet danach den
    // Installationsdialog (nach Prüfung der Prüfsumme).
    private fun downloadAndInstall(context: Context, info: VersionInfo) {
        val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        val downloadDir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
        val fileName = downloadFileName(info.versionCode)
        val target = File(downloadDir, fileName)
        // Rest eines früheren Versuchs mit derselben Version entfernen, damit
        // der DownloadManager nicht erneut ein Suffix anhängt und der
        // Empfänger anschließend genau diese Datei prüfen kann.
        if (target.exists()) target.delete()
        val request = DownloadManager.Request(Uri.parse(info.apkUrl))
            .setTitle("Wachtwerk Terminal")
            .setDescription("Update ${info.versionName}")
            .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, fileName)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        val id = manager.enqueue(request)
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(receiverContext: Context, intent: Intent) {
                if (intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1) != id) return
                val pending = goAsync()
                // Prüfsumme und Installation dürfen den UI-Thread nicht blockieren.
                CoroutineScope(Dispatchers.IO).launch {
                    try {
                        val file = File(downloadDir, fileName)
                        if (!file.exists()) {
                            // Der Download ist noch nicht fertig oder fehlgeschlagen.
                        } else if (sha256(file) != info.sha256) {
                            // Abweichende Datei nicht installieren; Rest entfernen.
                            file.delete()
                        } else {
                            withContext(Dispatchers.Main) { installApk(context, file) }
                        }
                    } finally {
                        pending.finish()
                    }
                }
                context.unregisterReceiver(this)
            }
        }
        context.registerReceiver(receiver, IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE),
            Context.RECEIVER_EXPORTED)
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(8192)
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    // Installation über den Systemdialog (kein lautloses Installieren möglich).
    private fun installApk(context: Context, file: File) {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", file)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }
}
