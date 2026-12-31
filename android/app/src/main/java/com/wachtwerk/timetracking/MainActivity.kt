package com.wachtwerk.timetracking

import android.app.admin.DevicePolicyManager
import android.Manifest
import android.animation.ObjectAnimator
import android.animation.PropertyValuesHolder
import android.animation.ValueAnimator
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.media.ToneGenerator
import android.net.Uri
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.os.Bundle
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.view.WindowManager
import android.view.animation.AccelerateDecelerateInterpolator
import android.view.animation.DecelerateInterpolator
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AlertDialog
import androidx.core.content.ContextCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.lifecycleScope
import com.wachtwerk.timetracking.api.TimeTrackingApi
import com.wachtwerk.timetracking.auth.AuthSession
import com.wachtwerk.timetracking.nfc.AdminIdentifier
import com.wachtwerk.timetracking.nfc.AdminIdentification
import com.wachtwerk.timetracking.nfc.AdminScanAction
import com.wachtwerk.timetracking.nfc.adminScanAction
import com.wachtwerk.timetracking.nfc.NfcReader
import com.wachtwerk.timetracking.nfc.ScanLock
import com.wachtwerk.timetracking.nfc.ScanPolicy
import com.wachtwerk.timetracking.nfc.SecureTagReader
import com.wachtwerk.timetracking.offline.DeviceStorage
import com.wachtwerk.timetracking.offline.ConflictExport
import com.wachtwerk.timetracking.offline.EnqueueResult
import com.wachtwerk.timetracking.offline.PendingOperation
import com.wachtwerk.timetracking.offline.StorageLevel
import com.wachtwerk.timetracking.offline.SyncQueue
import com.wachtwerk.timetracking.offline.SyncScheduler
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlin.coroutines.resume
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

class MainActivity : AppCompatActivity() {
    private var nfcAdapter: NfcAdapter? = null
    private lateinit var auth: AuthSession
    private lateinit var deviceIdentity: com.wachtwerk.timetracking.auth.DeviceIdentity
    private var terminalReady = false
    private var deviceInfoUpdated = false
    private var pendingRequestedAction: String? = null
    private var nfcPulse: ObjectAnimator? = null
    // Pausen-Erinnerung: Der Server meldet, ob eine Pause über 30 Minuten
    // offen ist. Solange das zutrifft, ertönt alle 60 Sekunden ein Warnsignal.
    private var breakOverdue = false
    private var breakOverdueMinutes = 0
    private var breakReminderTone: ToneGenerator? = null
    private var lastBreakToneAt = 0L
    // Verhindert doppelte Statusabfragen: nur im Vordergrund und höchstens
    // einmal pro Minute.
    private var terminalResumed = false
    private var lastStatusRefreshAt = 0L
    // Schutz gegen Doppelbuchungen: Sperre wird vor der ersten Netzwerkanfrage
    // gesetzt und in finally freigegeben (Erfolg, Fehler, Abbruch, Timeout).
    private val scanLock = ScanLock(MIN_SCAN_INTERVAL_MS)
    // Asynchrone Administratorerkennung; blockiert nie den Main-Thread.
    private val adminIdentifier = AdminIdentifier(
        identifyTag = { tagId ->
            TimeTrackingApi(this@MainActivity).adminIdentify(tagId)
        }
    )
    private var adminSession: String? = null
    private var adminSessionExpiresAt = 0L
    // Blendet die zuletzt angezeigten eigenen Zeiten nach 5 Sekunden wieder aus.
    private val todayTimesHide = Runnable {
        findViewById<TextView>(R.id.todayTimesText).apply {
            text = ""
            visibility = View.GONE
        }
    }
    private val clockHandler = Handler(Looper.getMainLooper())
    private val clockRunnable = object : Runnable {
        override fun run() {
            findViewById<TextView>(R.id.clockText).text =
                LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm:ss"))
            findViewById<TextView>(R.id.dateText).text =
                LocalDate.now().format(DateTimeFormatter.ofPattern("EEEE, dd.MM.yyyy", Locale.GERMAN))
            // Die Pausen-Erinnerung hängt an der Servermeldung, nicht an der
            // Handy-Uhr: hier wird nur geprüft, ob der zuletzt gemeldete
            // Überzug noch gilt, und dann erneut gewarnt.
            if (breakOverdue && terminalReady) playBreakReminderTone()
            // Ohne regelmäßige Nachfrage beim Server würde eine begonnene
            // Pause nie als überfällig erkannt, solange niemand einen Ausweis
            // scannt. Deshalb wird der Status im Vordergrund einmal pro Minute
            // erneuert – der Server bleibt die maßgebliche Uhr.
            val now = System.currentTimeMillis()
            if (terminalResumed && now - lastStatusRefreshAt >= 60_000 && auth.deviceId().isNotBlank()) {
                lastStatusRefreshAt = now
                refreshTerminalStatus()
            }
            clockHandler.postDelayed(this, 1000)
        }
    }

    private val animationsEnabled: Boolean
        get() = Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f

    private fun securityStatusLabel(status: String): String = when (status) {
        "active" -> "aktiv"
        "pending" -> "ausstehend"
        "approved" -> "freigegeben"
        "blocked" -> "gesperrt"
        "revoked" -> "widerrufen"
        else -> status
    }

    // ---- Offline-Warteschlange: Einreihung und Konfliktverwaltung (P1) ----

    private suspend fun queueOfflineBooking(operationId: String, payload: JSONObject): EnqueueResult {
        val result = withContext(Dispatchers.IO) {
            SyncQueue.enqueue(this@MainActivity, operationId, payload, auth.deviceId())
        }
        when (result) {
            is EnqueueResult.Stored, is EnqueueResult.Duplicate -> {
                val warning = (result as? EnqueueResult.Stored)?.storageWarning
                    ?: (result as? EnqueueResult.Duplicate)?.storageWarning
                findViewById<TextView>(R.id.statusText).text =
                    "Offline gespeichert – noch kein Serverreceipt." + (warning?.let { " $it" } ?: "")
                SyncScheduler.requestImmediateSync(this@MainActivity)
                showFeedback(
                    getString(R.string.feedback_title_offline),
                    getString(R.string.feedback_detail_offline) + (warning?.let { "\n$it" } ?: ""),
                    R.drawable.ic_feedback_offline,
                    "warning"
                )
            }
            is EnqueueResult.StorageCritical -> {
                // Nichts gespeichert - keine Erfolgsbestätigung.
                findViewById<TextView>(R.id.statusText).text = result.message
                showFeedback(getString(R.string.feedback_title_error), result.message, R.drawable.ic_feedback_error, "danger")
            }
            is EnqueueResult.Failed -> {
                findViewById<TextView>(R.id.statusText).text = result.message
                showFeedback(getString(R.string.feedback_title_error), result.message, R.drawable.ic_feedback_error, "danger")
            }
        }
        return result
    }

    private fun conflictTime(ms: Long?): String =
        if (ms == null || ms <= 0L) "—"
        else DateTimeFormatter.ofPattern("dd.MM.yyyy HH:mm", Locale.GERMANY).withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(ms))

    private fun conflictKind(payloadJson: String): String {
        val obj = runCatching { JSONObject(payloadJson) }.getOrNull() ?: return "?"
        return listOf("action", "type", "operationType", "bookingType")
            .map { obj.optString(it) }.firstOrNull { it.isNotBlank() } ?: "Buchung"
    }

    private fun showConflictManager() {
        lifecycleScope.launch {
            // Offene Buchungen inkl. restaurierter Prüfdaten: Export/Import
            // sind damit immer erreichbar, wenn etwas gesichert werden kann.
            val rows = withContext(Dispatchers.IO) { SyncQueue.open(this@MainActivity) }
            if (rows.isEmpty()) {
                findViewById<TextView>(R.id.statusText).text = "Keine offenen Offline-Buchungen vorhanden."
                return@launch
            }
            val labels = rows.map { op ->
                val statusLabel = when {
                    op.restoredAt != null -> "Wiederhergestellt (Prüfung)"
                    op.status == "conflict" -> "Konflikt"
                    op.status == "rejected" -> "Abgelehnt"
                    op.status == "restored_quarantine" -> "Quarantäne"
                    else -> "Offen"
                }
                val restored = if (op.restoredAt != null) "\nWiederhergestellt am: ${conflictTime(op.restoredAt)}" else ""
                "${conflictTime(op.createdAt)} · ${conflictKind(op.payloadJson)} · Gerät: ${op.deviceId ?: "—"}\n" +
                    "$statusLabel · ${op.errorCode ?: "—"} · ${op.conflictReason ?: "—"}$restored" +
                    (op.resolutionNote?.let { "\nGeprüft (${op.resolvedBy ?: "—"}): $it" } ?: "")
            }.toTypedArray()
            AlertDialog.Builder(this@MainActivity)
                .setTitle("Offene Buchungen (${rows.size})")
                .setItems(labels) { _, which -> showConflictDetail(rows[which]) }
                .setPositiveButton("Verschlüsselt exportieren") { _, _ -> exportEncryptedConflicts() }
                .setNeutralButton("Importieren") { _, _ -> importEncryptedConflicts() }
                .setNegativeButton("Schließen", null)
                .show()
        }
    }

    private fun showConflictDetail(op: PendingOperation) {
        val detail = runCatching { JSONObject(op.payloadJson).toString(2) }.getOrDefault(op.payloadJson)
        val reviewable = op.status in setOf("conflict", "rejected", "restored_quarantine")
        val restoredInfo = if (op.restoredAt != null) {
            "\nWiederhergestellt am: ${conflictTime(op.restoredAt)} (ursprünglich: ${op.originalStatus ?: op.status})"
        } else ""
        val text = "Operation: ${op.operationId}\n" +
            "Status: ${op.status} · Serverstatus: ${op.serverStatus}\n" +
            "Erstellt: ${conflictTime(op.createdAt)} · Letzter Versuch: ${conflictTime(op.lastAttemptAt)}\n" +
            "Geräte-ID: ${op.deviceId ?: "—"} · Sequenz: ${op.sequenceNo}\n" +
            "Fehlercode: ${op.errorCode ?: "—"}\nGrund: ${op.conflictReason ?: "—"}\n" +
            "Receipt: ${op.receiptId ?: "—"}\nServerantwort: ${op.serverResponse ?: "—"}\n" +
            "Geprüft: ${conflictTime(op.resolvedAt)} von ${op.resolvedBy ?: "—"}\nNotiz: ${op.resolutionNote ?: "—"}$restoredInfo\n\n" +
            "Originaldaten:\n$detail"
        val builder = AlertDialog.Builder(this@MainActivity)
            .setTitle("Buchung ${op.operationId}")
            .setMessage(text)
        if (reviewable) {
            builder.setPositiveButton("Als geprüft markieren") { _, _ -> promptReviewNote(op) }
            builder.setNegativeButton("Schließen", null)
        } else {
            builder.setNeutralButton("Schließen", null)
        }
        builder.show()
    }

    private fun promptReviewNote(op: PendingOperation) {
        val input = EditText(this@MainActivity).apply { hint = "Prüfvermerk (Pflicht)" }
        AlertDialog.Builder(this@MainActivity)
            .setTitle("Prüfvermerk")
            .setView(input)
            .setPositiveButton("Speichern") { _, _ ->
                val note = input.text.toString().trim()
                if (note.isBlank()) {
                    findViewById<TextView>(R.id.statusText).text = "Prüfvermerk fehlt – nichts geändert."
                } else {
                    lifecycleScope.launch {
                        val ok = withContext(Dispatchers.IO) {
                            SyncQueue.markReviewed(this@MainActivity, op.operationId, "Terminal", note)
                        }
                        findViewById<TextView>(R.id.statusText).text =
                            if (ok) "Prüfvermerk gespeichert – Buchung bleibt als ${op.status} erhalten."
                            else "Prüfvermerk konnte nicht gespeichert werden."
                        refreshTerminalStatus()
                    }
                }
            }
            .setNegativeButton("Abbrechen", null)
            .show()
    }

    private var pendingEncryptedExport: ByteArray? = null
    private var pendingEncryptedExportName: String? = null

    /**
     * Verschlüsselter Export (v2) mit Passphrase-Bestätigung.
     * Es wird ausschließlich die Chiffratdatei nach außen gegeben; kein
     * Klartext wird tempigelagert oder geteilt.
     */
    private fun exportEncryptedConflicts() {
        askPassphrase("Offene Buchungen verschlüsselt sichern", confirm = true) { passphrase ->
            lifecycleScope.launch {
                try {
                    val bytes = withContext(Dispatchers.IO) {
                        SyncQueue.exportEncryptedBytes(this@MainActivity, deviceId = auth.deviceId(), passphrase = passphrase)
                    }
                    pendingEncryptedExport = bytes
                    pendingEncryptedExportName = "wwp-offline-konflikte-${System.currentTimeMillis()}.wwpnfc"
                    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "application/octet-stream"
                        putExtra(Intent.EXTRA_TITLE, pendingEncryptedExportName)
                    }
                    runCatching { startActivityForResult(intent, REQUEST_EXPORT_BACKUP) }
                        .onFailure {
                            pendingEncryptedExport = null
                            pendingEncryptedExportName = null
                            findViewById<TextView>(R.id.statusText).text =
                                "Export konnte nicht gestartet werden. Lokale Daten wurden nicht verändert."
                        }
                } catch (e: Exception) {
                    // Keine Passphrase und keine Inhalte in der Meldung.
                    findViewById<TextView>(R.id.statusText).text =
                        "Export fehlgeschlagen. Lokale Daten wurden nicht verändert."
                } finally {
                    passphrase.fill('\u0000')
                }
            }
        }
    }

    /** Import einer verschlüsselten Sicherung über die Dateiauswahl. */
    private fun importEncryptedConflicts() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
        }
        runCatching { startActivityForResult(intent, REQUEST_IMPORT_BACKUP) }
            .onFailure { findViewById<TextView>(R.id.statusText).text = "Dateiauswahl nicht verfügbar." }
    }

    /** Passphrase abfragen; bei confirm wird die Eingabe wiederholt. */
    private fun askPassphrase(title: String, confirm: Boolean, onReady: (CharArray) -> Unit) {
        val input = EditText(this@MainActivity).apply {
            hint = "Wiederherstellungsgeheimnis (min. 12 Zeichen)"
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        AlertDialog.Builder(this@MainActivity)
            .setTitle(title)
            .setMessage("Das Geheimnis wird nicht gespeichert und nicht im Klartext exportiert.")
            .setView(input)
            .setPositiveButton("Weiter") { _, _ ->
                val pass = input.text?.toString()?.toCharArray() ?: charArrayOf()
                if (pass.size < 12) {
                    findViewById<TextView>(R.id.statusText).text = "Geheimnis zu kurz (mindestens 12 Zeichen)."
                    pass.fill('\u0000')
                    return@setPositiveButton
                }
                if (!confirm) {
                    onReady(pass)
                    return@setPositiveButton
                }
                val confirmInput = EditText(this@MainActivity).apply {
                    hint = "Geheimnis wiederholen"
                    inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
                }
                AlertDialog.Builder(this@MainActivity)
                    .setTitle("Geheimnis bestätigen")
                    .setView(confirmInput)
                    .setPositiveButton("OK") { _, _ ->
                        val second = confirmInput.text?.toString()?.toCharArray() ?: charArrayOf()
                        val same = pass.contentEquals(second)
                        second.fill('\u0000')
                        if (!same) {
                            findViewById<TextView>(R.id.statusText).text = "Geheimnisse stimmen nicht überein."
                            pass.fill('\u0000')
                        } else {
                            onReady(pass)
                        }
                    }
                    .setNegativeButton("Abbrechen") { _, _ -> pass.fill('\u0000') }
                    .show()
            }
            .setNegativeButton("Abbrechen", null)
            .show()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        when (requestCode) {
            REQUEST_EXPORT_BACKUP -> {
                // Es werden ausschließlich die bereits verschlüsselten Bytes geschrieben.
                val bytes = pendingEncryptedExport
                val uri = data?.data
                pendingEncryptedExport = null
                pendingEncryptedExportName = null
                if (resultCode != RESULT_OK || uri == null || bytes == null) {
                    findViewById<TextView>(R.id.statusText).text = "Export abgebrochen. Lokale Daten wurden nicht verändert."
                    return
                }
                val ok = runCatching {
                    contentResolver.openOutputStream(uri, "wt")?.use { it.write(bytes) } ?: error("no stream")
                }.isSuccess
                findViewById<TextView>(R.id.statusText).text =
                    if (ok) "Verschlüsselter Export (.wwpnfc) gespeichert. Lokale Daten wurden nicht verändert."
                    else "Export konnte nicht geschrieben werden. Lokale Daten wurden nicht verändert."
            }

            REQUEST_IMPORT_BACKUP -> {
                val uri = data?.data
                if (resultCode != RESULT_OK || uri == null) {
                    findViewById<TextView>(R.id.statusText).text = "Import abgebrochen."
                    return
                }
                val raw = runCatching {
                    contentResolver.openInputStream(uri)?.use { String(it.readBytes(), Charsets.UTF_8) }
                }.getOrNull()
                if (raw.isNullOrBlank()) {
                    findViewById<TextView>(R.id.statusText).text = "Importdatei konnte nicht gelesen werden."
                    return
                }
                if (ConflictExport.isLegacyUnencrypted(raw)) {
                    // Altformat v1 ist unverschlüsselt: Import nur nach Integritäts-
                    // prüfung und ausdrücklicher Bestätigung des Nutzers.
                    AlertDialog.Builder(this@MainActivity)
                        .setTitle("Unverschlüsseltes Altformat v1")
                        .setMessage(
                            "Die Datei ist unverschlüsselt (Altformat). Der Import erfolgt nur nach Integritätsprüfung " +
                                "und ausdrücklicher Bestätigung. Importierte Datensätze bleiben Prüfdaten " +
                                "und werden nicht automatisch gesendet oder neu gebucht."
                        )
                        .setPositiveButton("Nach Prüfung importieren") { _, _ ->
                            lifecycleScope.launch {
                                val result = runCatching {
                                    withContext(Dispatchers.IO) {
                                        SyncQueue.restoreExport(
                                            this@MainActivity,
                                            raw,
                                            passphrase = null,
                                            allowLegacyPlaintext = true,
                                            restoredAt = System.currentTimeMillis()
                                        )
                                    }
                                }
                                result.onSuccess { r ->
                                    val total = runCatching { SyncQueue.restoredImportCount(this@MainActivity) }.getOrDefault(-1)
                                    findViewById<TextView>(R.id.statusText).text =
                                        "Wiederherstellung (Altformat): ${r.imported} importiert, ${r.skippedExisting} bereits vorhanden, ${r.skippedNotOpen} nicht offen, ${r.skippedInvalid} ungültig. " +
                                            "Keine automatische Buchung und kein automatischer Sync. Gesamt restauriert: $total."
                                    refreshTerminalStatus()
                                }.onFailure { e ->
                                    findViewById<TextView>(R.id.statusText).text =
                                        "Import abgelehnt: ${e.message ?: "Integritätsprüfung fehlgeschlagen"}"
                                }
                            }
                        }
                        .setNegativeButton("Abbrechen", null)
                        .show()
                    return
                }
                askPassphrase("Verschlüsselten Export wiederherstellen", confirm = true) { passphrase ->
                    lifecycleScope.launch {
                        try {
                            val result = withContext(Dispatchers.IO) {
                                runCatching {
                                    SyncQueue.restoreExport(
                                        this@MainActivity,
                                        raw,
                                        passphrase = passphrase,
                                        allowLegacyPlaintext = false,
                                        restoredAt = System.currentTimeMillis()
                                    )
                                }
                            }
                            result.onSuccess { r ->
                                val total = runCatching { SyncQueue.restoredImportCount(this@MainActivity) }.getOrDefault(-1)
                                findViewById<TextView>(R.id.statusText).text =
                                    "Wiederherstellung: ${r.imported} importiert (Prüfung/Quarantäne), ${r.skippedExisting} bereits vorhanden, " +
                                        "${r.skippedNotOpen} nicht offen, ${r.skippedInvalid} ungültig. Keine automatische Buchung und kein automatischer Sync. " +
                                        "Gesamt restauriert: $total."
                                refreshTerminalStatus()
                            }.onFailure { e ->
                                // Keine Passphrase und keine Payload-Inhalte in der Meldung.
                                findViewById<TextView>(R.id.statusText).text =
                                    "Import abgelehnt: ${e.message ?: "Integritätsprüfung fehlgeschlagen"}"
                            }
                        } finally {
                            passphrase.fill('\u0000')
                        }
                    }
                }
            }
        }
    }

    private fun setChip(textView: TextView, text: String, tone: String) {
        textView.text = text
        val background = when (tone) {
            "success" -> R.drawable.bg_chip_success
            "warning" -> R.drawable.bg_chip_warning
            "danger" -> R.drawable.bg_chip_danger
            else -> R.drawable.bg_chip_neutral
        }
        val textColor = when (tone) {
            "success" -> R.color.wwp_success
            "warning" -> R.color.wwp_warning
            "danger" -> R.color.wwp_danger
            else -> R.color.wwp_text_muted
        }
        textView.setBackgroundResource(background)
        textView.setTextColor(getColor(textColor))
    }

    private fun showFeedback(title: String, detail: String, iconRes: Int, tone: String) {
        findViewById<TextView>(R.id.feedbackTitle).text = title
        findViewById<TextView>(R.id.feedbackDetail).text = detail
        findViewById<ImageView>(R.id.feedbackIcon).setImageResource(iconRes)
        findViewById<ImageView>(R.id.feedbackIcon).imageTintList =
            android.content.res.ColorStateList.valueOf(getColor(
                when (tone) {
                    "success" -> R.color.wwp_success
                    "warning" -> R.color.wwp_warning
                    "danger" -> R.color.wwp_danger
                    else -> R.color.wwp_accent
                }
            ))
        if (animationsEnabled) {
            val card = findViewById<View>(R.id.feedbackTitle).parent.parent as View
            card.alpha = 0f
            card.animate().alpha(1f).setDuration(220).setInterpolator(DecelerateInterpolator()).start()
        }
    }

    private fun startNfcPulse() {
        stopNfcPulse()
        if (!animationsEnabled) return
        val icon = findViewById<ImageView>(R.id.nfcIcon)
        nfcPulse = ObjectAnimator.ofPropertyValuesHolder(
            icon,
            PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 1.06f),
            PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 1.06f),
            PropertyValuesHolder.ofFloat(View.ALPHA, 1f, 0.72f)
        ).apply {
            duration = 1600
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
            interpolator = AccelerateDecelerateInterpolator()
            start()
        }
    }

    private fun stopNfcPulse() {
        nfcPulse?.cancel()
        nfcPulse = null
        findViewById<ImageView>(R.id.nfcIcon).apply {
            scaleX = 1f
            scaleY = 1f
            alpha = 1f
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        applyImmersiveMode()
        playStartSequence()
        auth = AuthSession(this)
        deviceIdentity = com.wachtwerk.timetracking.auth.DeviceIdentity(this, auth)

        val setupPanel = findViewById<LinearLayout>(R.id.setupPanel)
        val terminalPanel = findViewById<LinearLayout>(R.id.terminalPanel)
        val serverUrl = findViewById<EditText>(R.id.serverUrl)
        val connectButton = findViewById<Button>(R.id.connectButton)
        serverUrl.setText(auth.serverUrl())
        findViewById<TextView>(R.id.deviceIdText).text =
            if (auth.deviceId().isBlank()) "Geräte-ID wird bei Registrierung erzeugt."
            else "Geräte-ID: ${auth.deviceId()}"
        findViewById<Button>(R.id.nfcArea).isEnabled = false

        connectButton.setOnClickListener {
            val url = serverUrl.text.toString().trim().trimEnd('/')
            if (!isHttpsUrl(url)) {
                findViewById<TextView>(R.id.setupStatusText).apply {
                    text = "Server-URL muss HTTPS verwenden (https://…)."
                    visibility = View.VISIBLE
                }
                return@setOnClickListener
            }
            auth.setServerUrl(url)
            if (auth.deviceToken().isNotBlank() && auth.deviceId().isNotBlank()) {
                setupPanel.visibility = View.GONE
                findViewById<View>(R.id.setupScroll).visibility = View.GONE
                terminalPanel.visibility = View.VISIBLE
                startTerminal()
                return@setOnClickListener
            }
            connectButton.isEnabled = false
            findViewById<TextView>(R.id.setupStatusText).apply {
                text = "Sichere Geräteidentität wird eingerichtet…"
                visibility = View.VISIBLE
            }
            lifecycleScope.launch {
                try {
                    val result = withContext(Dispatchers.IO) {
                        TimeTrackingApi(this@MainActivity).registerDevice()
                    }
                    setupPanel.visibility = View.GONE
                    findViewById<View>(R.id.setupScroll).visibility = View.GONE
                    terminalPanel.visibility = View.VISIBLE
                    findViewById<TextView>(R.id.deviceIdText).text =
                        "Geräte-ID: ${deviceIdentity.deviceId()}"
                    val device = result.optJSONObject("device")
                    val securityStatus = device?.optString("securityStatus") ?: "pending"
                    auth.setSecurityStatus(securityStatus)
                    findViewById<TextView>(R.id.statusText).text =
                        if (securityStatus == "active") "Gerät aktiv – Serverstatus wird geladen."
                        else "Registrierung eingegangen. Freischaltung durch die Verwaltung erforderlich."
                    startTerminal()
                } catch (error: Exception) {
                    connectButton.isEnabled = true
                    findViewById<TextView>(R.id.setupStatusText).apply {
                        text = "Registrierung fehlgeschlagen: ${error.message ?: "Verbindung prüfen"}"
                        visibility = View.VISIBLE
                    }
                }
            }
        }

        val configured = auth.serverUrl().isNotBlank() &&
            ((auth.enrollmentComplete() && deviceIdentity.hasKeyPair()) ||
                (auth.deviceId().isNotBlank() && auth.deviceToken().isNotBlank()))
        if (configured) {
            setupPanel.visibility = View.GONE
            findViewById<View>(R.id.setupScroll).visibility = View.GONE
            terminalPanel.visibility = View.VISIBLE
            startTerminal()
        } else {
            setupPanel.visibility = View.VISIBLE
            findViewById<View>(R.id.setupScroll).visibility = View.VISIBLE
            terminalPanel.visibility = View.GONE
            // No network round-trip on the setup screen: end the sequence
            // after the first frame is drawn.
            findViewById<View>(R.id.splashOverlay).post { hideStartSequence() }
        }

        nfcAdapter = NfcAdapter.getDefaultAdapter(this)
        if (nfcAdapter == null) {
            findViewById<TextView>(R.id.statusText).text =
                "Dieses Gerät besitzt kein NFC-Modul."
        }

        findViewById<Button>(R.id.checkInButton).setOnClickListener { selectRequestedAction("check_in") }
        findViewById<Button>(R.id.checkOutButton).setOnClickListener { selectRequestedAction("check_out") }
        findViewById<Button>(R.id.breakStartButton).setOnClickListener { selectRequestedAction("break_start") }
        findViewById<Button>(R.id.breakEndButton).setOnClickListener { selectRequestedAction("break_end") }
        findViewById<Button>(R.id.conflictButton).setOnClickListener { showConflictManager() }
    }

    private fun playStartSequence() {
        val overlay = findViewById<View>(R.id.splashOverlay)
        val logo = findViewById<View>(R.id.splashLogoWrap)
        val wordmark = findViewById<View>(R.id.splashWordmark)
        val subtitle = findViewById<View>(R.id.splashSubtitle)
        val progress = findViewById<View>(R.id.splashProgress)
        if (!animationsEnabled) return
        // Phase 1: logo fades in with a gentle scale, then the wordmark and
        // subtitle follow. The sequence never waits: it is decorative only and
        // the overlay is removed as soon as the app is ready.
        logo.alpha = 0f
        logo.scaleX = 0.92f
        logo.scaleY = 0.92f
        wordmark.alpha = 0f
        subtitle.alpha = 0f
        progress.alpha = 0f
        logo.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(420)
            .setInterpolator(DecelerateInterpolator()).start()
        wordmark.animate().alpha(1f).setStartDelay(260).setDuration(320).start()
        subtitle.animate().alpha(1f).setStartDelay(380).setDuration(320).start()
        progress.animate().alpha(1f).setStartDelay(520).setDuration(260).start()
    }

    private fun hideStartSequence() {
        val overlay = findViewById<View>(R.id.splashOverlay)
        if (overlay.visibility != View.VISIBLE) return
        if (!animationsEnabled) {
            overlay.visibility = View.GONE
            return
        }
        overlay.animate().alpha(0f).setDuration(220).withEndAction {
            overlay.visibility = View.GONE
        }.start()
    }

    private fun selectRequestedAction(action: String) {
        if (!terminalReady) {
            findViewById<TextView>(R.id.statusText).text =
                "Zeiterfassung gesperrt: Verwaltung muss dieses Gerät freischalten."
            return
        }
        pendingRequestedAction = if (pendingRequestedAction == action) null else action
        updateActionSelection()
    }

    private fun updateActionSelection() {
        findViewById<TextView>(R.id.pendingActionText).text = when (pendingRequestedAction) {
            "check_in" -> getString(R.string.action_hint_check_in)
            "check_out" -> getString(R.string.action_hint_check_out)
            "break_start" -> "Pause gehen – jetzt Ausweis vorhalten."
            "break_end" -> "Pause beenden (Weiter) – jetzt Ausweis vorhalten."
            else -> getString(R.string.action_hint_auto)
        }
        val enabled = terminalReady
        findViewById<Button>(R.id.checkInButton).apply {
            isEnabled = enabled
            isSelected = pendingRequestedAction == "check_in"
        }
        findViewById<Button>(R.id.checkOutButton).apply {
            isEnabled = enabled
            isSelected = pendingRequestedAction == "check_out"
        }
        findViewById<Button>(R.id.breakStartButton).apply {
            isEnabled = enabled
            isSelected = pendingRequestedAction == "break_start"
        }
        findViewById<Button>(R.id.breakEndButton).apply {
            isEnabled = enabled
            isSelected = pendingRequestedAction == "break_end"
        }
        val tone = when (pendingRequestedAction) {
            "check_in" -> "success"
            "check_out" -> "warning"
            "break_start", "break_end" -> "neutral"
            else -> "neutral"
        }
        val accent = when (tone) {
            "success" -> R.color.wwp_success
            "warning" -> R.color.wwp_orange
            else -> R.color.wwp_text
        }
        findViewById<Button>(R.id.checkInButton).setTextColor(getColor(if (pendingRequestedAction == "check_in") R.color.wwp_success else R.color.wwp_text))
        findViewById<Button>(R.id.checkOutButton).setTextColor(getColor(if (pendingRequestedAction == "check_out") R.color.wwp_orange else R.color.wwp_text))
        findViewById<Button>(R.id.breakStartButton).setTextColor(getColor(if (pendingRequestedAction == "break_start") R.color.wwp_accent else R.color.wwp_text))
        findViewById<Button>(R.id.breakEndButton).setTextColor(getColor(if (pendingRequestedAction == "break_end") R.color.wwp_accent else R.color.wwp_text))
        findViewById<TextView>(R.id.pendingActionText).setTextColor(getColor(accent))
    }

    private fun isHttpsUrl(value: String): Boolean {
        val uri = runCatching { java.net.URI(value) }.getOrNull() ?: return false
        return uri.scheme?.equals("https", ignoreCase = true) == true &&
            !uri.host.isNullOrBlank()
    }

    private fun startTerminal() {
        clockHandler.removeCallbacks(clockRunnable)
        clockHandler.post(clockRunnable)
        startNfcPulse()
        tryLockTask()
        startKeepAlive()
        refreshTerminalStatus()
    }

    /**
     * Hält das Terminal dauerhaft im Vordergrund:
     *  - Vordergrunddienst mit sichtbarer Benachrichtigung, damit Android die
     *    App nicht einfriert oder beendet,
     *  - Bildschirm bleibt im Terminalbetrieb an (das Gerät hängt am Strom),
     *  - Ausnahme vom Akku-Sparmodus, damit auch die Synchronisierung läuft.
     * Alles bleibt sichtbar und vom Anwender abschaltbar.
     */
    private fun startKeepAlive() {
        try {
            ContextCompat.startForegroundService(this, Intent(this, TerminalKeepAliveService::class.java))
        } catch (_: Exception) {
            // Ohne Dienst läuft das Terminal weiter; nur der Hintergrundschutz fehlt.
        }
        // Terminalgeräte hängen am Strom: Bildschirm an lassen, damit das
        // Terminal sofort scanbereit bleibt.
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // Benachrichtigung des Vordergrunddienstes braucht ab Android 13 die
        // Zustimmung des Anwenders.
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
        }
        try {
            val power = getSystemService(Context.POWER_SERVICE) as PowerManager
            if (!power.isIgnoringBatteryOptimizations(packageName)) {
                startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
            }
        } catch (_: Exception) {
            // Der Dialog ist optional; das Terminal funktioniert auch ohne Ausnahme.
        }
    }

    // Spielt das Warnsignal für eine überfällige Pause. Höchstens einmal pro
    // Minute, damit der Ton nicht ständig wiederholt wird.
    private fun playBreakReminderTone() {
        val now = System.currentTimeMillis()
        if (now - lastBreakToneAt < 60_000) return
        lastBreakToneAt = now
        try {
            if (breakReminderTone == null) {
                breakReminderTone = ToneGenerator(AudioManager.STREAM_ALARM, 100)
            }
            // Zwei Töne, damit es sich deutlich von einem NFC-Bestätigungston
            // unterscheidet: hoher Ton, kurze Pause, hoher Ton.
            breakReminderTone?.startTone(ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD, 700)
            clockHandler.postDelayed({
                breakReminderTone?.startTone(ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD, 700)
            }, 900)
        } catch (_: Exception) {
            // Ein Terminal ohne Tonsignal soll trotzdem weiterlaufen; der
            // Hinweistext bleibt sichtbar.
        }
    }

    private fun tryLockTask() {
        val policy = getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        if (policy.isLockTaskPermitted(packageName)) {
            try {
                startLockTask()
            } catch (_: Exception) {
                findViewById<TextView>(R.id.statusText).text =
                    "Kiosk-Modus nicht durch diese Provisionierung freigegeben."
            }
        } else {
            findViewById<TextView>(R.id.statusText).text =
                "Terminal läuft ohne Lock-Task/Device-Owner-Provisionierung."
        }
    }

    private fun refreshTerminalStatus() {
        lifecycleScope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    TimeTrackingApi(this@MainActivity).terminalStatus()
                }
                val site = result.optJSONObject("site")
                val device = result.optJSONObject("device")
                val sync = result.optJSONObject("sync")
                findViewById<TextView>(R.id.objectName).text =
                    site?.optString("name")?.ifBlank { "Objekt nicht verfügbar" }
                        ?: "Objekt nicht verfügbar"
                val serverOnline = result.optString("connection") == "online"
                setChip(findViewById(R.id.connectionText), if (serverOnline) "Server: online" else "Server: offline", if (serverOnline) "success" else "danger")
                // Pausen-Erinnerung: Der Server rechnet die Pausendauer aus
                // seinen eigenen Buchungszeiten; das Terminal übernimmt nur
                // das Ergebnis (überfällig ja/nein und seit wie vielen Minuten).
                val breakInfo = result.optJSONObject("breakReminder")
                breakOverdue = breakInfo?.optBoolean("overdue") == true
                breakOverdueMinutes = breakInfo?.optInt("minutes") ?: 0
                if (breakOverdue) {
                    findViewById<TextView>(R.id.statusText).text =
                        "Pause seit $breakOverdueMinutes Minuten nicht beendet – bitte Pause beenden!"
                    playBreakReminderTone()
                } else if (breakInfo?.optBoolean("stale") == true) {
                    findViewById<TextView>(R.id.statusText).text =
                        "Pause seit $breakOverdueMinutes Minuten offen – bitte Verwaltung informieren."
                }
                val securityStatus = device?.optString("securityStatus")
                    ?.takeIf { it.isNotBlank() && it != "null" }
                    ?: device?.optString("activationStatus")
                    ?: "unknown"
                auth.setSecurityStatus(securityStatus)
                terminalReady = securityStatus == "active"
                findViewById<Button>(R.id.nfcArea).isEnabled = terminalReady
                updateActionSelection()
                if (terminalReady && deviceIdentity.hasKeyPair() && !deviceInfoUpdated) {
                    withContext(Dispatchers.IO) { TimeTrackingApi(this@MainActivity).updateDeviceInfo() }
                    deviceInfoUpdated = true
                }
                setChip(
                    findViewById(R.id.deviceStatusText),
                    "Gerät: ${securityStatusLabel(securityStatus)}",
                    when (securityStatus) {
                        "active" -> "success"
                        "pending", "approved" -> "warning"
                        "blocked", "revoked" -> "danger"
                        else -> "neutral"
                    }
                )
                val localPending = withContext(Dispatchers.IO) {
                    SyncQueue.pendingCount(this@MainActivity)
                }
                val localConflicts = withContext(Dispatchers.IO) {
                    SyncQueue.conflictCount(this@MainActivity)
                }
                val localRejected = withContext(Dispatchers.IO) {
                    SyncQueue.rejectedCount(this@MainActivity)
                }
                val storage = withContext(Dispatchers.IO) {
                    DeviceStorage.assess(this@MainActivity)
                }
                SyncQueue.lastError?.let { reason ->
                    findViewById<TextView>(R.id.statusText).text = "Serverhinweis: $reason"
                }
                val unresolvedCount = localConflicts + localRejected
                setChip(
                    findViewById(R.id.syncText),
                    if (unresolvedCount > 0) "Sync: $localPending wartend · $localConflicts Konf. · $localRejected abgel."
                    else "Sync: $localPending wartend",
                    when {
                        unresolvedCount > 0 -> "danger"
                        localPending > 0 || storage.level == StorageLevel.WARN -> "warning"
                        else -> "success"
                    }
                )
                findViewById<Button>(R.id.conflictButton).visibility =
                    if (unresolvedCount > 0) View.VISIBLE else View.GONE
                if (storage.level == StorageLevel.CRITICAL) {
                    findViewById<TextView>(R.id.statusText).text =
                        "Achtung: ${localConflicts + localRejected} ungeklärte Buchungen. ${storage.message ?: ""}"
                }
                when (securityStatus) {
                    "active" -> if (sync?.optString("status") == "server_connected") {
                        findViewById<TextView>(R.id.statusText).text = "Bereit für NFC-Ausweis."
                    }
                    "pending", "approved" -> findViewById<TextView>(R.id.statusText).text =
                        "Freischaltung durch die Verwaltung erforderlich."
                    "blocked" -> findViewById<TextView>(R.id.statusText).text = "Dieses Gerät wurde gesperrt."
                    "revoked" -> findViewById<TextView>(R.id.statusText).text = "Dieses Gerät wurde dauerhaft widerrufen."
                    else -> findViewById<TextView>(R.id.statusText).text = "Gerätestatus konnte nicht bestätigt werden."
                }
                if (storage.message != null && storage.level != StorageLevel.OK) {
                    findViewById<TextView>(R.id.statusText).text = storage.message
                }
                // First status response is in: the terminal screen is ready.
                hideStartSequence()
            } catch (error: Exception) {
                setChip(findViewById(R.id.connectionText), "Server: offline", "danger")
                // Never leave the start sequence hanging on an error.
                hideStartSequence()
                if (error is TimeTrackingApi.ApiException && error.httpStatus in 401..403) {
                    val status = when (error.errorCode) {
                        "device_pending" -> "pending"
                        "device_approved" -> "approved"
                        "device_revoked" -> "revoked"
                        "device_blocked", "device_suspended" -> "blocked"
                        else -> "unknown"
                    }
                    auth.setSecurityStatus(status)
                    terminalReady = false
                    findViewById<Button>(R.id.nfcArea).isEnabled = false
                    setChip(
                        findViewById(R.id.deviceStatusText),
                        "Gerät: ${securityStatusLabel(status)}",
                        when (status) {
                            "blocked", "revoked" -> "danger"
                            "pending", "approved" -> "warning"
                            else -> "neutral"
                        }
                    )
                    updateActionSelection()
                    findViewById<TextView>(R.id.statusText).text = when (status) {
                        "revoked" -> "Dieses Gerät wurde dauerhaft widerrufen."
                        "blocked" -> "Dieses Gerät wurde gesperrt."
                        "pending", "approved" -> "Freischaltung durch die Verwaltung erforderlich."
                        else -> "Geräteauthentifizierung fehlgeschlagen."
                    }
                } else {
                    terminalReady = auth.securityStatus() == "active"
                    findViewById<Button>(R.id.nfcArea).isEnabled = terminalReady
                    updateActionSelection()
                    findViewById<TextView>(R.id.statusText).text =
                        if (terminalReady) "Server nicht erreichbar; Buchungen bleiben unbestätigt und werden bei Verbindung erneut geprüft."
                        else "Server nicht erreichbar oder Gerät noch nicht freigegeben."
                }
            }
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) applyImmersiveMode()
    }

    @Suppress("DEPRECATION")
    private fun applyImmersiveMode() {
        // Full-screen kiosk presentation; the existing lock-task/device-owner
        // handling stays untouched.
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_FULLSCREEN
            )
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (NfcAdapter.ACTION_TAG_DISCOVERED == intent.action ||
            NfcAdapter.ACTION_TECH_DISCOVERED == intent.action ||
            NfcAdapter.ACTION_NDEF_DISCOVERED == intent.action
        ) {
            val tag = intent.getParcelableExtra<Tag>(NfcAdapter.EXTRA_TAG)
            handleTag(tag)
        }
    }

    override fun onResume() {
        super.onResume()
        terminalResumed = true
        // Reader mode delivers tags straight to this activity. The previous
        // foreground-dispatch PendingIntent is blocked on Android 14+ (BAL) and
        // silently dropped every scan, so no PendingIntent is used at all.
        nfcAdapter?.enableReaderMode(
            this,
            { tag -> runOnUiThread { handleTag(tag) } },
            NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or
                NfcAdapter.FLAG_READER_NFC_F or NfcAdapter.FLAG_READER_NFC_V or
                NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS,
            null
        )
        if (auth.deviceId().isNotBlank()) {
            // Drain a backlog from an offline phase right away instead of
            // waiting for the 15-minute periodic worker.
            com.wachtwerk.timetracking.offline.SyncScheduler.requestImmediateSync(this)
            refreshTerminalStatus()
        }
        // Beim Start nach einer neueren Terminal-Version suchen. Das Ergebnis
        // erscheint in der Statuszeile; die Installation bestätigt der Anwender.
        com.wachtwerk.timetracking.update.UpdateChecker.checkOnStart(this) { message ->
            if (!message.startsWith("Terminal ist aktuell")) {
                findViewById<TextView>(R.id.statusText).text = message
            }
        }
    }

    override fun onPause() {
        terminalResumed = false
        nfcAdapter?.disableReaderMode(this)
        super.onPause()
    }

    override fun onDestroy() {
        clockHandler.removeCallbacks(clockRunnable)
        stopNfcPulse()
        breakReminderTone?.release()
        breakReminderTone = null
        super.onDestroy()
    }

    private fun handleTag(tag: Tag?) {
            if (!terminalReady) {
                findViewById<TextView>(R.id.statusText).text =
                    "Zeiterfassung gesperrt: Verwaltung muss dieses Gerät freischalten."
                return
            }
            // Zuerst den Ausweis lesen.
            val tagId = NfcReader.readTagId(tag)
            if (tagId.isBlank()) {
                findViewById<TextView>(R.id.statusText).text =
                    "NFC-Tag konnte nicht gelesen werden."
                return
            }
            // Die Sperre wird VOR der ersten Netzwerkanfrage gesetzt und in
            // finally freigegeben. So können während einer langsamen
            // Administratorerkennung keine Doppelscans starten.
            val now = System.currentTimeMillis()
            if (!scanLock.tryAcquire(now)) {
                findViewById<TextView>(R.id.statusText).text = "Bitte warten – Buchung wird verarbeitet."
                return
            }

            lifecycleScope.launch {
                try {
                    // Admin-Ausweis UND keine Buchungsart gewählt: PIN-Abfrage für
                    // die Verwaltung. Mit gewählter Buchungsart (Kommen/Gehen/Pause)
                    // bucht derselbe Ausweis ganz normal - der Inhaber ist ja auch
                    // Mitarbeiter.
                    if (pendingRequestedAction == null) {
                        val admin = adminIdentifier.identify(tagId)
                        when (val action = adminScanAction(admin)) {
                            AdminScanAction.ShowAdminPinDialog -> {
                                android.util.Log.d("Wachtwerk", "Scan: tag=$tagId requestedAction=null isAdminTag=true")
                                showAdminPinDialog(tagId)
                                return@launch
                            }
                            AdminScanAction.ContinueBooking -> {
                                android.util.Log.d("Wachtwerk", "Scan: tag=$tagId requestedAction=null isAdminTag=false")
                            }
                            AdminScanAction.ShowUnknown -> {
                                // Kein stiller Fallback auf eine Buchung: Ein
                                // nicht bestätigter Ausweis ist kein Mitarbeiterbeweis.
                                val unknown = admin as AdminIdentification.Unknown
                                findViewById<TextView>(R.id.statusText).text =
                                    "Administratorerkennung nicht bestätigt: ${unknown.message}"
                                showFeedback(
                                    "Administratorerkennung fehlgeschlagen",
                                    unknown.message,
                                    R.drawable.ic_feedback_error,
                                    "danger"
                                )
                                return@launch
                            }
                        }
                    } else {
                        android.util.Log.d("Wachtwerk", "Scan: tag=$tagId requestedAction=$pendingRequestedAction")
                    }

                    // The terminal only books an explicit choice: never let the system
                    // decide between Kommen, Gehen and Pause on its own.
                    if (pendingRequestedAction == null) {
                        findViewById<TextView>(R.id.statusText).text =
                            "Bitte zuerst Kommen, Gehen oder Pause auswählen."
                        showFeedback(
                            "Keine Buchungsart gewählt",
                            "Bitte zuerst Kommen, Gehen oder Pause auswählen.",
                            R.drawable.ic_feedback_processing,
                            "warning"
                        )
                        return@launch
                    }
                    // Die gewählte Aktion ist ab hier unveränderlich. Sie wird
                    // im Payload gespeichert, bevor irgendein Netzwerkaufruf
                    // erfolgt, damit auch ein Offline-Fallback sie nicht verliert.
                    val requestedAction = pendingRequestedAction ?: return@launch

                    var tagType = withContext(Dispatchers.IO) { auth.tagType(tagId) }
                    val operationId = UUID.randomUUID().toString()
                    val payload = withContext(Dispatchers.IO) {
                        BookingFlowPolicy.buildBookingPayload(
                            operationId = operationId,
                            sequenceNo = System.currentTimeMillis(),
                            deviceId = auth.deviceId(),
                            tagId = tagId,
                            clientTime = Instant.now().toString(),
                            requestedAction = requestedAction
                        )
                    }
                    val discoveryLogged = try {
                        withTimeout(NETWORK_TIMEOUT_MS) {
                            withContext(Dispatchers.IO) {
                                TimeTrackingApi(this@MainActivity).logNfcDiscovery(tagId)
                            }
                        }
                        true
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        false
                    }

                    try {
                        // Zeitlimit für jeden Netzwerkschritt: Hängt ein Aufruf,
                        // wird er abgebrochen und die Sperre im finally freigegeben.
                        // Die Nutzerbestätigung bleibt bewusst außerhalb des Timeouts.
                        val resolved = withTimeout(NETWORK_TIMEOUT_MS) {
                            withContext(Dispatchers.IO) {
                                TimeTrackingApi(this@MainActivity).resolveTag(tagId)
                            }
                        }
                        tagType = resolved.optString("tagType").ifBlank { tagType }
                        if (!tagType.isNullOrBlank()) {
                            withContext(Dispatchers.IO) { auth.setTagType(tagId, tagType!!) }
                        }
                        val nextAction = resolved.optString("nextAction")
                        findViewById<TextView>(R.id.statusText).text =
                            "Servervorgang: ${terminalActionLabel(nextAction)}..."
                        findViewById<TextView>(R.id.nfcHintText).text = getString(R.string.feedback_title_processing)

                        if (tagType == "secure") {
                            val challenge = withTimeout(NETWORK_TIMEOUT_MS) {
                                withContext(Dispatchers.IO) {
                                    TimeTrackingApi(this@MainActivity).terminalChallenge(tagId)
                                }
                            }
                            val secureProof = withContext(Dispatchers.IO) {
                                if (deviceIdentity.hasKeyPair()) {
                                    val message = listOf(
                                        "wwp-secure-tag-v1",
                                        auth.deviceId(),
                                        tagId,
                                        challenge.optString("challengeId"),
                                        challenge.optString("nonce")
                                    ).joinToString("\n")
                                    deviceIdentity.sign(message)
                                } else {
                                    val deviceToken = auth.deviceToken()
                                    if (deviceToken.isBlank()) throw IllegalStateException("Geräteschlüssel fehlt")
                                    SecureTagReader.proof(deviceToken, challenge.optString("nonce"))
                                }
                            }
                            payload
                                .put("challengeId", challenge.optString("challengeId"))
                                .put("secureProof", secureProof)
                        }

                        // Ist die gewählte Buchungsart in diesem Zustand nicht erlaubt?
                        // Dann nicht "Ja, buchen" anbieten (das würde nur
                        // abgelehnt), sondern direkt erklären, was möglich ist.
                        val allowed = resolved.optJSONArray("allowedActions")
                            ?.let { list -> (0 until list.length()).map { list.getString(it) } } ?: emptyList()
                        if (!allowed.contains(requestedAction)) {
                            // Der Server ist maßgeblich. Eine nicht erlaubte
                            // Aktion wird nie durch einen Servervorschlag
                            // ersetzt und nicht stillschweigend gebucht.
                            val possible = allowed.map { it ->
                                mapOf("check_in" to "Kommen", "break_start" to "Pause gehen",
                                      "break_end" to "Aus Pause kommen", "check_out" to "Gehen")[it] ?: it
                            }.joinToString(" oder ")
                            findViewById<TextView>(R.id.statusText).text =
                                "Buchung nicht möglich – möglich ist: $possible."
                            return@launch
                        }
                        // Bestätigung am Gerät: Der Scan allein bucht nichts. Erst
                        // "Ja, buchen" sendet die Buchung an den Server.
                        val confirmed = askConfirmation(requestedAction, requestedAction, tagId, tagType, offline = false)
                        if (!confirmed) {
                            findViewById<TextView>(R.id.statusText).text =
                                "Buchung abgebrochen – nichts wurde gebucht."
                            findViewById<TextView>(R.id.nfcHintText).text = getString(R.string.nfc_subtitle)
                            return@launch
                        }

                        val receipt = withTimeout(NETWORK_TIMEOUT_MS) {
                            withContext(Dispatchers.IO) {
                                TimeTrackingApi(this@MainActivity).submitTerminalEvent(payload, requestedAction)
                            }
                        }
                        if (receipt.optString("status") == "accepted" ||
                            receipt.optBoolean("duplicate")
                        ) {
                            val eventType = receipt.optString("eventType")
                            findViewById<TextView>(R.id.statusText).text =
                                "Serverreceipt bestätigt: ${terminalActionLabel(eventType)}"
                            showFeedback(
                                getString(R.string.feedback_title_success),
                                "${terminalActionLabel(eventType)} · ${LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm:ss"))} · ${findViewById<TextView>(R.id.objectName).text}",
                                R.drawable.ic_feedback_success,
                                "success"
                            )
                            // Eigene Zeiten des Tages zeigen (vom Server bestätigt)
                            // und nach 5 Sekunden automatisch ausblenden.
                            showTodayTimes(receipt.optJSONObject("today"))
                            findViewById<TextView>(R.id.nfcHintText).text = getString(R.string.nfc_subtitle)
                            pendingRequestedAction = null
                            updateActionSelection()
                            refreshTerminalStatus()
                        } else {
                            findViewById<TextView>(R.id.statusText).text =
                                "Keine Serverbestätigung erhalten."
                            showFeedback(
                                getString(R.string.feedback_title_error),
                                "Keine Serverbestätigung erhalten. Bitte erneut versuchen.",
                                R.drawable.ic_feedback_error,
                                "danger"
                            )
                        }
                    } catch (e: TimeoutCancellationException) {
                        when (offerOfflineFallback(e, tagType, operationId, payload, requestedAction, tagId)) {
                            OfflineFallbackOutcome.STORED -> Unit
                            OfflineFallbackOutcome.CANCELLED -> {
                                findViewById<TextView>(R.id.statusText).text =
                                    "Offline-Speicherung abgebrochen – nichts wurde gespeichert."
                                findViewById<TextView>(R.id.nfcHintText).text = getString(R.string.nfc_subtitle)
                            }
                            OfflineFallbackOutcome.STORAGE_ERROR -> Unit
                            OfflineFallbackOutcome.NOT_APPLICABLE -> {
                                findViewById<TextView>(R.id.statusText).text =
                                    "Zeitüberschreitung – keine Serverantwort. Bitte erneut vorhalten."
                                showFeedback(
                                    getString(R.string.feedback_title_error),
                                    "Der Server hat nicht rechtzeitig geantwortet.",
                                    R.drawable.ic_feedback_error,
                                    "danger"
                                )
                            }
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (error: TimeTrackingApi.ApiException) {
                        if (error.errorCode == "tag_not_found" || error.errorCode == "tag_employee_required" ||
                            error.errorCode == "tag_already_assigned" || error.errorCode == "tag_site_mismatch"
                        ) {
                            findViewById<TextView>(R.id.statusText).text =
                                if (discoveryLogged) "NFC-Ausweis erkannt. Die UID liegt im Scan-Log der Verwaltung."
                                else "NFC-Ausweis erkannt, Scan-Log momentan nicht erreichbar."
                            showFeedback(
                                "Ausweis erkannt",
                                if (discoveryLogged) "UID im Scan-Log der Verwaltung gespeichert."
                                else "Scan-Log momentan nicht erreichbar.",
                                R.drawable.ic_feedback_processing,
                                "neutral"
                            )
                        } else if (error.httpStatus in 401..403) {
                            // Device revoked/suspended: nie offline speichern.
                            findViewById<TextView>(R.id.statusText).text =
                                "Gerät nicht freigegeben: " + (error.message ?: "")
                            showFeedback(
                                getString(R.string.feedback_title_error),
                                error.message ?: "Gerät wurde gesperrt oder widerrufen.",
                                R.drawable.ic_feedback_error,
                                "danger"
                            )
                        } else {
                            when (offerOfflineFallback(error, tagType, operationId, payload, requestedAction, tagId)) {
                                OfflineFallbackOutcome.STORED -> Unit
                                OfflineFallbackOutcome.CANCELLED -> {
                                    findViewById<TextView>(R.id.statusText).text =
                                        "Offline-Speicherung abgebrochen – nichts wurde gespeichert."
                                    findViewById<TextView>(R.id.nfcHintText).text = getString(R.string.nfc_subtitle)
                                }
                                OfflineFallbackOutcome.STORAGE_ERROR -> Unit
                                OfflineFallbackOutcome.NOT_APPLICABLE -> {
                                    findViewById<TextView>(R.id.statusText).text =
                                        "Nicht bestätigt: ${error.message}"
                                    showFeedback(
                                        getString(R.string.feedback_title_error),
                                        error.message ?: "Buchung nicht möglich.",
                                        R.drawable.ic_feedback_error,
                                        "danger"
                                    )
                                    if (error.errorCode == "checkout_too_early") {
                                        // Server refused an early "Gehen": keep the selection so the
                                        // employee can scan again once the shift end is near.
                                        updateActionSelection()
                                    } else {
                                        pendingRequestedAction = null
                                        updateActionSelection()
                                    }
                                }
                            }
                        }
                    } catch (error: Exception) {
                        when (offerOfflineFallback(error, tagType, operationId, payload, requestedAction, tagId)) {
                            OfflineFallbackOutcome.STORED -> Unit
                            OfflineFallbackOutcome.CANCELLED -> {
                                findViewById<TextView>(R.id.statusText).text =
                                    "Offline-Speicherung abgebrochen – nichts wurde gespeichert."
                                findViewById<TextView>(R.id.nfcHintText).text = getString(R.string.nfc_subtitle)
                            }
                            OfflineFallbackOutcome.STORAGE_ERROR -> Unit
                            OfflineFallbackOutcome.NOT_APPLICABLE -> {
                                findViewById<TextView>(R.id.statusText).text =
                                    "Buchung nicht bestätigt: ${error.message ?: "Unbekannter Fehler"}"
                                showFeedback(
                                    getString(R.string.feedback_title_error),
                                    error.message ?: "Buchung nicht möglich.",
                                    R.drawable.ic_feedback_error,
                                    "danger"
                                )
                                pendingRequestedAction = null
                                updateActionSelection()
                            }
                        }
                    }
                } finally {
                    // Sperre immer freigeben – auch bei Fehlern, Abbruch und Timeout.
                    scanLock.release()
                }
            }
        }

    private enum class OfflineFallbackOutcome { STORED, CANCELLED, STORAGE_ERROR, NOT_APPLICABLE }

    /**
     * Bietet den Offline-Fallback nur an, wenn die Produktionspolitik ihn
     * zulässt. queueOfflineBooking wird ausschließlich nach "Ja, offline
     * speichern" aufgerufen – niemals automatisch.
     */
    private suspend fun offerOfflineFallback(
        error: Throwable,
        tagType: String?,
        operationId: String,
        payload: JSONObject,
        requestedAction: String,
        tagId: String
    ): OfflineFallbackOutcome {
        if (BookingFlowPolicy.offlineFallback(error, tagType) != BookingFlowPolicy.OfflineFallback.CONFIRM) {
            return OfflineFallbackOutcome.NOT_APPLICABLE
        }
        val confirmed = askConfirmation(requestedAction, requestedAction, tagId, tagType, offline = true)
        if (!confirmed) return OfflineFallbackOutcome.CANCELLED
        return when (val result = queueOfflineBooking(operationId, payload)) {
            is EnqueueResult.Stored, is EnqueueResult.Duplicate -> {
                pendingRequestedAction = null
                updateActionSelection()
                OfflineFallbackOutcome.STORED
            }
            is EnqueueResult.StorageCritical, is EnqueueResult.Failed -> OfflineFallbackOutcome.STORAGE_ERROR
        }
    }

    // Fragt vor dem Buchen ausdrücklich nach: Ein versehentlicher Scan darf
    // keine Buchung auslösen. Die Oberfläche zeigt Buchungsart, den vom Server
    // vorgesehenen Vorgang und den Ausweis; „Ja, buchen“ bestätigt,
    // „Abbrechen“ verwirft den Vorgang. Beim Offline-Modus wird zusätzlich
    // klar angezeigt, dass keine Serverbuchung erfolgt.
    private suspend fun askConfirmation(
        requestedAction: String,
        nextAction: String,
        tagId: String,
        tagType: String?,
        offline: Boolean = false
    ): Boolean = suspendCancellableCoroutine { continuation ->
        val panel = findViewById<LinearLayout>(R.id.confirmPanel)
        // Anzeigen, was der Mitarbeiter gewählt hat (nicht den Servervorschlag):
        // sonst steht bei "Kommen" plötzlich "Pause beginnen".
        val requestedLabel = when (requestedAction) {
            "check_in" -> "Kommen"
            "check_out" -> "Gehen"
            "break_start" -> "Pause gehen"
            "break_end" -> "Aus Pause kommen"
            else -> terminalActionLabel(nextAction)
        }
        val title = findViewById<TextView>(R.id.confirmTitle)
        val detail = findViewById<TextView>(R.id.confirmDetail)
        val yes = findViewById<Button>(R.id.confirmYesButton)
        val no = findViewById<Button>(R.id.confirmNoButton)
        if (offline) {
            // Eindeutige Offline-Bestätigung: keine Serverbuchung, nur lokal.
            title.text = "Offline speichern?"
            detail.text = "Keine Serverbuchung. $requestedLabel wird nur lokal gespeichert. " +
                "Die Serverprüfung und der Serverreceipt erfolgen später."
            yes.text = "Ja, offline speichern"
        } else {
            title.text = "Buchung bestätigen: $requestedLabel"
            detail.text = "Ausweis ${tagId.takeLast(6)} · ${if (tagType == "secure") "sicherer Ausweis" else "Standard-Ausweis"}"
            yes.text = "Ja, buchen"
        }
        no.text = "Abbrechen"
        panel.visibility = View.VISIBLE
        fun finish(result: Boolean) {
            yes.setOnClickListener(null)
            no.setOnClickListener(null)
            panel.visibility = View.GONE
            if (continuation.isActive) continuation.resume(result)
        }
        yes.setOnClickListener { finish(true) }
        no.setOnClickListener { finish(false) }
        continuation.invokeOnCancellation { finish(false) }
    }

    // Zeigt die eigenen Zeiten des Tages: Kommen, ggf. Pause, Gehen.
    // Die Werte kommen aus der Serverantwort (servergestempeltes Datum), nie
    // aus der Handy-Uhr. Nach 5 Sekunden wird die Anzeige wieder ausgeblendet.
    private fun showTodayTimes(today: JSONObject?) {
        if (today == null) return
        fun hm(iso: String?): String? {
            if (iso.isNullOrBlank()) return null
            return runCatching {
                Instant.parse(iso).atZone(ZoneId.of("Europe/Berlin"))
                    .format(DateTimeFormatter.ofPattern("HH:mm"))
            }.getOrNull()
        }
        val parts = mutableListOf<String>()
        hm(today.optString("checkedInAt").ifBlank { null })?.let { parts += "Kommen $it" }
        hm(today.optString("breakStartedAt").ifBlank { null })?.let { parts += "Pause $it" }
        hm(today.optString("breakEndedAt").ifBlank { null })?.let { parts += "Pause-Ende $it" }
        hm(today.optString("checkedOutAt").ifBlank { null })?.let { parts += "Gehen $it" }
        val view = findViewById<TextView>(R.id.todayTimesText)
        clockHandler.removeCallbacks(todayTimesHide)
        if (parts.isEmpty()) {
            view.apply { text = ""; visibility = View.GONE }
            return
        }
        view.text = parts.joinToString("  ·  ")
        view.visibility = View.VISIBLE
        clockHandler.postDelayed(todayTimesHide, TODAY_TIMES_VISIBLE_MS)
    }

    // Fragt die PIN für einen Admin-Ausweis ab (nur Admin-Ausweise!).
    // Erst Ausweis + richtige PIN ergeben eine Admin-Sitzung; die Ansicht
    // fällt nach Inaktivität automatisch in den Terminalbetrieb zurück.
    private suspend fun showAdminPinDialog(tagId: String): Boolean = suspendCancellableCoroutine { continuation ->
        val input = EditText(this).apply {
            inputType = android.text.InputType.TYPE_CLASS_NUMBER or android.text.InputType.TYPE_NUMBER_VARIATION_PASSWORD
            hint = "PIN (4–12 Ziffern)"
            setPadding(32, 24, 32, 24)
        }
        val dialog = androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle("Admin-Anmeldung")
            .setMessage("Ausweis erkannt. Bitte PIN eingeben.")
            .setView(input)
            .setNegativeButton("Abbrechen") { d, _ -> d.dismiss() }
            .setPositiveButton("Anmelden", null)
            .create()
        var finished = false
        fun finish(result: Boolean) {
            if (finished) return
            finished = true
            if (continuation.isActive) continuation.resume(result)
        }
        // Abbruch per Zurück-Taste/Äußertipp ebenfalls als Verwerfen behandeln,
        // sonst bliebe die Verarbeitungssperre bis zum Activity-Schluss hängen.
        dialog.setOnDismissListener { finish(false) }
        // Bei Activity-Abbruch den Dialog schließen und die Sperre freigeben.
        continuation.invokeOnCancellation { dialog.dismiss() }
        dialog.setOnShowListener {
            dialog.getButton(androidx.appcompat.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val pin = input.text.toString().trim()
                if (pin.length < 4) { input.error = "Mindestens 4 Ziffern"; return@setOnClickListener }
                dialog.getButton(androidx.appcompat.app.AlertDialog.BUTTON_POSITIVE).isEnabled = false
                lifecycleScope.launch {
                    try {
                        val result = withContext(Dispatchers.IO) {
                            TimeTrackingApi(this@MainActivity).adminLogin(tagId, pin)
                        }
                        adminSession = result.optString("adminSession")
                        adminSessionExpiresAt = System.currentTimeMillis() + result.optInt("expiresInMinutes", 15) * 60000L
                        finished = true
                        dialog.dismiss()
                        if (continuation.isActive) continuation.resume(true)
                        openAdminView()
                    } catch (error: Exception) {
                        input.error = error.message ?: "Anmeldung fehlgeschlagen"
                        dialog.getButton(androidx.appcompat.app.AlertDialog.BUTTON_POSITIVE).isEnabled = true
                    }
                }
            }
        }
        dialog.show()
    }

    // Verwaltungsansicht: Geräte, Ausweise und Scan-Log mit Sperren/Freigeben.
    // Verwaltung: eigene Ansicht mit Karten statt einer langen Textliste.
    // Namen statt IDs, sichtbarer Status und je Eintrag genau eine Aktion.
    private fun openAdminView() {
        lifecycleScope.launch {
            try {
                val data = withContext(Dispatchers.IO) {
                    TimeTrackingApi(this@MainActivity).adminOverview(adminSession ?: "")
                }
                renderAdminView(data)
            } catch (error: Exception) {
                adminSession = null
                findViewById<TextView>(R.id.statusText).text =
                    "Verwaltung nicht möglich: ${error.message}"
            }
        }
    }

    private fun renderAdminView(data: JSONObject) {
        val devices = data.optJSONArray("devices") ?: org.json.JSONArray()
        val tags = data.optJSONArray("tags") ?: org.json.JSONArray()
        val employees = data.optJSONArray("employees") ?: org.json.JSONArray()
        val employeeNames = HashMap<String, String>()
        for (j in 0 until employees.length()) {
            val e = employees.getJSONObject(j)
            employeeNames[e.optString("id")] = "${e.optString("first")} ${e.optString("last")}".trim()
        }

        findViewById<View>(R.id.adminPanel).visibility = View.VISIBLE
        // Das Terminal-Panel ausblenden: beide belegen die volle Höhe,
        // sonst läge die Verwaltung unterhalb des sichtbaren Bereichs.
        findViewById<View>(R.id.terminalPanel).visibility = View.GONE
        findViewById<TextView>(R.id.adminTitle).text = "Verwaltung"
        findViewById<TextView>(R.id.adminSubtitle).text =
            "Angemeldet als ${data.optString("role")} · Sitzung läuft nach Inaktivität ab"
        findViewById<Button>(R.id.adminCloseButton).setOnClickListener { closeAdminView() }

        val list = findViewById<LinearLayout>(R.id.adminList)
        list.removeAllViews()
        addAdminSection(list, "Geräte")
        for (i in 0 until devices.length()) {
            val d = devices.getJSONObject(i)
            val status = d.optString("security_status")
            val lock = status != "blocked"
            addAdminCard(
                list,
                title = d.optString("name").ifBlank { "Terminal" },
                subtitle = "Status: ${adminStatusLabel(status)}",
                actionLabel = if (lock) "Sperren" else "Freigeben",
                danger = lock
            ) { adminAction("device", d.optString("id"), if (lock) "block" else "activate") }
        }
        addAdminSection(list, "Ausweise")
        for (i in 0 until tags.length()) {
            val t = tags.getJSONObject(i)
            val id = t.optString("id")
            val status = t.optString("status")
            val lock = status == "active"
            val assigned = t.optString("employee_id")
            val assignedName = if (assigned.isNotBlank()) employeeNames[assigned] ?: assigned else "nicht zugeordnet"
            addAdminCard(
                list,
                title = "Ausweis ${id}",
                subtitle = "Status: ${adminStatusLabel(status)} · ${assignedName}",
                actionLabel = if (lock) "Sperren" else "Freigeben",
                danger = lock
            ) { adminAction("tag", id, if (lock) "lock" else "unlock") }
            addAdminCard(
                list,
                title = "Zuordnung ändern",
                subtitle = "Ausweis ${id} · aktuell: ${assignedName}",
                actionLabel = "Mitarbeiter wählen",
                danger = false
            ) { showEmployeeChoice(id, employees) }
        }
    }

    private fun adminStatusLabel(status: String): String = when (status) {
        "active" -> "aktiv"
        "blocked" -> "gesperrt"
        "suspended" -> "gesperrt"
        "pending", "approved" -> "ausstehend"
        "revoked" -> "widerrufen"
        else -> status.ifBlank { "unbekannt" }
    }

    private fun addAdminSection(parent: LinearLayout, title: String) {
        val view = TextView(this).apply {
            text = title.uppercase()
            textSize = 12f
            letterSpacing = 0.08f
            setTextColor(getColor(R.color.wwp_text_muted))
            setPadding(4, 18, 4, 6)
        }
        parent.addView(view)
    }

    private fun addAdminCard(
        parent: LinearLayout,
        title: String,
        subtitle: String,
        actionLabel: String,
        danger: Boolean,
        onAction: () -> Unit
    ) {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(18, 14, 18, 14)
            setBackgroundResource(R.drawable.bg_card)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = 10 }
        }
        card.addView(TextView(this).apply {
            text = title
            textSize = 16f
            setTextColor(getColor(R.color.wwp_text))
        })
        card.addView(TextView(this).apply {
            text = subtitle
            textSize = 13f
            setTextColor(getColor(R.color.wwp_text_muted))
            setPadding(0, 4, 0, 10)
        })
        card.addView(Button(this).apply {
            text = actionLabel
            setOnClickListener { onAction() }
        })
        parent.addView(card)
    }

    // Auswahl eines Mitarbeiters fuer die Ausweis-Zuordnung.
    private fun showEmployeeChoice(tagId: String, employees: org.json.JSONArray) {
        val names = ArrayList<String>()
        val ids = ArrayList<String>()
        names += "– keine Zuordnung –"; ids += ""
        for (j in 0 until employees.length()) {
            val e = employees.getJSONObject(j)
            names += "${e.optString("first")} ${e.optString("last")} (${e.optString("number")})"
            ids += e.optString("id")
        }
        androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle("Ausweis $tagId zuordnen")
            .setItems(names.toTypedArray()) { dialog, which ->
                dialog.dismiss()
                lifecycleScope.launch {
                    try {
                        withContext(Dispatchers.IO) {
                            TimeTrackingApi(this@MainActivity).adminAssignTag(adminSession ?: "", tagId, ids[which])
                        }
                        openAdminView()
                    } catch (error: Exception) {
                        findViewById<TextView>(R.id.statusText).text =
                            "Zuordnung fehlgeschlagen: ${error.message}"
                    }
                }
            }
            .setNegativeButton("Abbrechen", null)
            .show()
    }

    private fun closeAdminView() {
        adminSession = null
        findViewById<View>(R.id.adminPanel).visibility = View.GONE
        // Terminal wieder einblenden und Status neu laden.
        findViewById<View>(R.id.terminalPanel).visibility = View.VISIBLE
        refreshTerminalStatus()
        findViewById<TextView>(R.id.statusText).text = "Bereit für NFC-Ausweis."
    }

    // Führt eine Verwaltungsaktion aus und lädt die Übersicht neu.
    private fun adminAction(target: String, id: String, action: String) {
        lifecycleScope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    TimeTrackingApi(this@MainActivity).adminAction(adminSession ?: "", target, id, action)
                }
                findViewById<TextView>(R.id.statusText).text =
                    "Gespeichert: ${result.optString("status")}"
                openAdminView()
            } catch (error: Exception) {
                findViewById<TextView>(R.id.statusText).text =
                    "Aktion fehlgeschlagen: ${error.message}"
            }
        }
    }

    private fun terminalActionLabel(action: String): String = when (action) {
        "check_in" -> "Dienstbeginn"
        "break_start" -> "Pause beginnen"
        "break_end" -> "Pause beenden"
        "check_out" -> "Dienstende"
        else -> "Serverprüfung"
    }

    private companion object {
        // Mindestabstand zwischen zwei Ausweis-Scans am Terminal. Der Reader
        // meldet denselben Ausweis oft mehrfach innerhalb weniger Millisekunden.
        const val MIN_SCAN_INTERVAL_MS = 3000L
        // Obergrenze für einen einzelnen Netzwerkaufruf: Danach wird abgebrochen,
        // damit das Terminal nicht dauerhaft auf den Server wartet. Die
        // Nutzerbestätigung ist bewusst nicht Teil dieses Timeouts.
        const val NETWORK_TIMEOUT_MS = 15_000L
        // Anfrage-Kennung für die Benachrichtigungs-Zustimmung (Android 13+).
        const val REQUEST_NOTIFICATIONS = 101
        // Ergebnis-Kennungen für verschlüsselter Export/Import.
        const val REQUEST_EXPORT_BACKUP = 201
        const val REQUEST_IMPORT_BACKUP = 202
        // So lange bleiben die eigenen Zeiten nach einer Buchung sichtbar.
        const val TODAY_TIMES_VISIBLE_MS = 5000L
    }
}
