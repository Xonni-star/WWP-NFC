package com.wachtwerk.timetracking

import android.app.PendingIntent
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.wachtwerk.timetracking.api.TimeTrackingApi
import com.wachtwerk.timetracking.auth.AuthSession
import com.wachtwerk.timetracking.nfc.NfcReader
import com.wachtwerk.timetracking.nfc.SecureTagReader
import com.wachtwerk.timetracking.offline.SyncQueue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

class MainActivity : AppCompatActivity() {
    private var nfcAdapter: NfcAdapter? = null
    private lateinit var auth: AuthSession
    private val clockHandler = Handler(Looper.getMainLooper())
    private val clockRunnable = object : Runnable {
        override fun run() {
            findViewById<TextView>(R.id.clockText).text =
                LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm:ss"))
            findViewById<TextView>(R.id.dateText).text =
                LocalDate.now().format(DateTimeFormatter.ofPattern("EEEE, dd.MM.yyyy", Locale.GERMAN))
            clockHandler.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        auth = AuthSession(this)

        val setupPanel = findViewById<LinearLayout>(R.id.setupPanel)
        val terminalPanel = findViewById<LinearLayout>(R.id.terminalPanel)
        val serverUrl = findViewById<EditText>(R.id.serverUrl)
        val deviceId = findViewById<EditText>(R.id.deviceId)
        val deviceToken = findViewById<EditText>(R.id.deviceToken)

        serverUrl.setText(auth.serverUrl())
        deviceId.setText(auth.deviceId())
        deviceToken.setText(auth.deviceToken())

        findViewById<Button>(R.id.connectButton).setOnClickListener {
            val url = serverUrl.text.toString().trim().trimEnd('/')
            val id = deviceId.text.toString().trim()
            val token = deviceToken.text.toString().trim()
            if (url.isBlank() || id.isBlank() || token.isBlank()) {
                findViewById<TextView>(R.id.statusText).text =
                    "Server-URL, Geräte-ID und Gerätesekret sind erforderlich."
                return@setOnClickListener
            }
            // Das Manifest erlaubt kein Cleartext; HTTPS ist Pflicht, damit
            // Gerätesekret und Challenge nicht im Klartext übertragen werden.
            if (!isHttpsUrl(url)) {
                findViewById<TextView>(R.id.statusText).text =
                    "Server-URL muss HTTPS verwenden (https://…)."
                return@setOnClickListener
            }
            auth.setServerUrl(url)
            auth.setDevice(id, token)
            setupPanel.visibility = View.GONE
            terminalPanel.visibility = View.VISIBLE
            startTerminal()
        }

        val configured = auth.serverUrl().isNotBlank() &&
            auth.deviceId().isNotBlank() &&
            auth.deviceToken().isNotBlank()
        if (configured) {
            setupPanel.visibility = View.GONE
            terminalPanel.visibility = View.VISIBLE
            startTerminal()
        } else {
            setupPanel.visibility = View.VISIBLE
            terminalPanel.visibility = View.GONE
        }

        nfcAdapter = NfcAdapter.getDefaultAdapter(this)
        if (nfcAdapter == null) {
            findViewById<TextView>(R.id.statusText).text =
                "Dieses Gerät besitzt kein NFC-Modul."
        }
    }

    private fun isHttpsUrl(value: String): Boolean {
        val uri = runCatching { java.net.URI(value) }.getOrNull() ?: return false
        return uri.scheme?.equals("https", ignoreCase = true) == true &&
            !uri.host.isNullOrBlank()
    }

    private fun startTerminal() {
        clockHandler.removeCallbacks(clockRunnable)
        clockHandler.post(clockRunnable)
        tryLockTask()
        refreshTerminalStatus()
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
                findViewById<TextView>(R.id.connectionText).text =
                    "Verbindung: ${if (result.optString("connection") == "online") "online" else "offline"}"
                findViewById<TextView>(R.id.deviceStatusText).text =
                    "Geräte status: ${device?.optString("status") ?: "unbekannt"}"
                val localPending = withContext(Dispatchers.IO) {
                    SyncQueue.pendingCount(this@MainActivity)
                }
                val localConflicts = withContext(Dispatchers.IO) {
                    SyncQueue.conflictCount(this@MainActivity)
                }
                findViewById<TextView>(R.id.syncText).text =
                    if (localConflicts > 0) "Sync: $localPending wartend · $localConflicts Konflikt"
                    else "Sync: $localPending wartend"
                if (sync?.optString("status") == "server_connected") {
                    findViewById<TextView>(R.id.statusText).text = "Bereit für NFC-Ausweis."
                }
            } catch (error: Exception) {
                findViewById<TextView>(R.id.connectionText).text = "Verbindung: offline"
                findViewById<TextView>(R.id.statusText).text =
                    "Server nicht erreichbar: ${error.message}"
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (NfcAdapter.ACTION_TAG_DISCOVERED == intent.action ||
            NfcAdapter.ACTION_TECH_DISCOVERED == intent.action
        ) {
            val tag = intent.getParcelableExtra<Tag>(NfcAdapter.EXTRA_TAG)
            handleTag(tag)
        }
    }

    override fun onResume() {
        super.onResume()
        val intent = Intent(this, javaClass).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val pending = PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_MUTABLE
        )
        nfcAdapter?.enableForegroundDispatch(this, pending, null, null)
        if (auth.deviceId().isNotBlank()) refreshTerminalStatus()
    }

    override fun onPause() {
        nfcAdapter?.disableForegroundDispatch(this)
        super.onPause()
    }

    override fun onDestroy() {
        clockHandler.removeCallbacks(clockRunnable)
        super.onDestroy()
    }

    private fun handleTag(tag: Tag?) {
        val tagId = NfcReader.readTagId(tag)
        if (tagId.isBlank()) {
            findViewById<TextView>(R.id.statusText).text =
                "NFC-Tag konnte nicht gelesen werden."
            return
        }

        lifecycleScope.launch {
            var tagType = auth.tagType(tagId)
            val operationId = UUID.randomUUID().toString()
            val payload = JSONObject()
                .put("operationId", operationId)
                .put("sequenceNo", System.currentTimeMillis())
                .put("deviceId", auth.deviceId())
                .put("tagId", tagId)
                .put("clientTime", Instant.now().toString())

            try {
                val resolved = withContext(Dispatchers.IO) {
                    TimeTrackingApi(this@MainActivity).resolveTag(tagId)
                }
                tagType = resolved.optString("tagType").ifBlank { tagType }
                if (!tagType.isNullOrBlank()) {
                    auth.setTagType(tagId, tagType!!)
                }
                val nextAction = resolved.optString("nextAction")
                findViewById<TextView>(R.id.statusText).text =
                    "Servervorgang: ${terminalActionLabel(nextAction)}..."

                if (tagType == "secure") {
                    val challenge = withContext(Dispatchers.IO) {
                        TimeTrackingApi(this@MainActivity).terminalChallenge(tagId)
                    }
                    val deviceToken = auth.deviceToken()
                    if (deviceToken.isBlank()) throw IllegalStateException("Gerätesekret fehlt")
                    payload
                        .put("challengeId", challenge.optString("challengeId"))
                        .put("secureProof", SecureTagReader.proof(deviceToken, challenge.optString("nonce")))
                }

                val receipt = withContext(Dispatchers.IO) {
                    TimeTrackingApi(this@MainActivity).submitTerminalEvent(payload)
                }
                if (receipt.optString("status") == "accepted" ||
                    receipt.optBoolean("duplicate")
                ) {
                    findViewById<TextView>(R.id.statusText).text =
                        "Serverreceipt bestätigt: ${terminalActionLabel(receipt.optString("eventType"))}"
                    refreshTerminalStatus()
                } else {
                    findViewById<TextView>(R.id.statusText).text =
                        "Keine Serverbestätigung erhalten."
                }
            } catch (error: TimeTrackingApi.ApiException) {
                if (tagType == "standard" && error.httpStatus >= 500) {
                    withContext(Dispatchers.IO) {
                        SyncQueue.enqueue(this@MainActivity, operationId, payload)
                    }
                    findViewById<TextView>(R.id.statusText).text =
                        "Offline gespeichert – noch kein Serverreceipt."
                } else {
                    findViewById<TextView>(R.id.statusText).text =
                        "Nicht bestätigt: ${error.message}"
                }
            } catch (error: Exception) {
                if (tagType == "standard") {
                    withContext(Dispatchers.IO) {
                        SyncQueue.enqueue(this@MainActivity, operationId, payload)
                    }
                    findViewById<TextView>(R.id.statusText).text =
                        "Offline gespeichert – noch kein Serverreceipt."
                } else {
                    findViewById<TextView>(R.id.statusText).text =
                        "Sicherer Tag nicht serverbestätigt; keine lokale Buchungsbestätigung."
                }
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
}
