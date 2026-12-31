package com.wachtwerk.timetracking.api

import android.content.Context
import android.util.Base64
import com.wachtwerk.timetracking.auth.AuthSession
import com.wachtwerk.timetracking.auth.DeviceIdentity
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class TimeTrackingApi(private val context: Context) {
    private val auth = AuthSession(context)
    private val identity = DeviceIdentity(context, auth)
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder()
    // Definierte Timeouts: hängende Aufrufe können keine Ressourcen
    // unbegrenzt blockieren. callTimeout gilt für den gesamten Request
    // (inkl. Verbindung, Schreiben, Lesen und Response-Verarbeitung).
    .connectTimeout(5, TimeUnit.SECONDS)
    .readTimeout(10, TimeUnit.SECONDS)
    .writeTimeout(10, TimeUnit.SECONDS)
    .callTimeout(20, TimeUnit.SECONDS)
    .build()
private val transport = HttpTransport(client)

    suspend fun registerDevice(): JSONObject = withContext(Dispatchers.IO) {
        registerDeviceInternal()
    }

    private suspend fun registerDeviceInternal(): JSONObject {
        requireHttps()
        val deviceId = identity.deviceId()

        // 1. Attestation-Challenge vom Server holen. Sie wird zur Erzeugung des
        //    Keystore-Schlüssels verwendet und später bytegenau geprüft - deshalb
        //    muss genau diese Challenge (und ihre ID) bis zum Abschluss mitgeführt
        //    werden. Eine zweite, abweichende Challenge gibt es nicht mehr.
        //    Der öffentliche Schlüssel wird erst nach der Schlüsselerzeugung
        //    mitgesendet (beim ersten Start gibt es noch keinen).
        val attestation = requestJson(
            "POST",
            "/api/time-tracking/devices/enrollment/attestation-challenge",
            JSONObject()
                .put("deviceId", deviceId)
                .toString()
        )
        val attestationChallengeId = attestation.optString("challengeId")
        if (attestationChallengeId.isBlank()) {
            throw IllegalStateException("Attestation-Challenge vom Server ist unvollständig")
        }
        // Abgelaufene Registrierung: Schlüssel ist nicht registriert -> neuen
        // Schlüssel mit der neuen Challenge erzeugen. Ein bereits registriertes
        // Gerät erhält nie eine neue Identität (der Server antwortet mit 409).
        if (!identity.hasKeyPair()) {
            val challengeBytes = runCatching {
                Base64.decode(
                    attestation.optString("challenge"),
                    Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
                )
            }.getOrNull()
            identity.ensureKeyPair(challengeBytes)
        }

        val publicKey = identity.publicKeyBase64Url()
        val metadata = identity.registrationMetadata()
        val metadataCanonical = canonicalDeviceMetadata(metadata)
        val attestationChain = JSONArray().apply {
            identity.attestationChain().forEach { put(it) }
        }
        // 2. Registrierungs-Challenge anfordern - mit Verweis auf die Attestation-Challenge.
        val enrollmentChallenge = try {
            requestJson(
                "POST",
                "/api/time-tracking/devices/enrollment/challenge",
                JSONObject()
                    .put("deviceId", deviceId)
                    .put("publicKey", publicKey)
                    .put("metadata", metadata)
                    .put("attestationChain", attestationChain)
                    .put("attestationChallengeId", attestationChallengeId)
                    .toString()
            )
        } catch (error: ApiException) {
            // Bereits registriert: echten Status prüfen statt eine neue Identität anzunehmen.
            if (error.httpStatus == 409) {
                val status = terminalStatus()
                auth.setEnrollmentComplete(true)
                return status
            }
            throw error
        }
        val challengeId = enrollmentChallenge.optString("challengeId")
        val nonce = enrollmentChallenge.optString("nonce")
        if (challengeId.isBlank() || nonce.isBlank()) {
            throw IllegalStateException("Registrierungs-Challenge vom Server ist unvollständig")
        }
        val proof = enrollmentProofMessage(deviceId, challengeId, nonce, publicKey, metadataCanonical)
        val signature = identity.sign(proof)
        return try {
            val result = requestJson(
                "POST",
                "/api/time-tracking/devices/enrollment",
                JSONObject()
                    .put("deviceId", deviceId)
                    .put("challengeId", challengeId)
                    .put("signature", signature)
                    .toString()
            )
            auth.setEnrollmentComplete(true)
            result
        } catch (error: ApiException) {
            // Eine verlorene Antwort nach erfolgreicher Registrierung: Status prüfen,
            // nicht die Geräte-ID allein als Beweis nehmen.
            if (error.httpStatus == 409) {
                val status = terminalStatus()
                auth.setEnrollmentComplete(true)
                status
            } else throw error
        }
    }

    // Schlüsselrotation: neuer Keystore-Schlüssel mit frischer Server-Challenge,
    // signiert vom BESTEHENDEN Schlüssel. Erst nach Serverbestätigung wird der
    // neue Schlüssel übernommen; bei Fehlern bleibt der alte gültig.
    suspend fun rotateDeviceKey(): JSONObject = withContext(Dispatchers.IO) {
        rotateDeviceKeyInternal()
    }

    private suspend fun rotateDeviceKeyInternal(): JSONObject {
        requireHttps()
        val deviceId = identity.deviceId()
        val attestation = requestJson(
            "POST",
            "/api/time-tracking/devices/enrollment/attestation-challenge",
            JSONObject().put("deviceId", deviceId).toString()
        )
        val attestationChallengeId = attestation.optString("challengeId")
        if (attestationChallengeId.isBlank()) throw IllegalStateException("Attestation-Challenge fehlt")
        val challengeBytes = runCatching {
            Base64.decode(attestation.optString("challenge"), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        }.getOrNull()
        identity.createRotationKey(challengeBytes)
        try {
            val newPublicKey = identity.rotationPublicKeyBase64Url()
            val chain = JSONArray().apply { identity.rotationAttestationChain().forEach { put(it) } }
            val result = terminalMutation(
                "POST",
                "/api/time-tracking/terminal/key/rotate",
                JSONObject()
                    .put("attestationChallengeId", attestationChallengeId)
                    .put("publicKey", newPublicKey)
                    .put("attestationChain", chain)
                    // Die App-Version ist bei der Rotation Pflicht: Der Server kann
                    // sie hier nicht aus der Attestation ableiten und lehnt sonst mit
                    // "App-Version ist unbekannt" ab.
                    .put("versionCode", context.packageManager.getPackageInfo(context.packageName, 0).let {
                        if (android.os.Build.VERSION.SDK_INT >= 28) it.longVersionCode.toInt() else @Suppress("DEPRECATION") it.versionCode
                    })
                    .toString()
            )
            identity.finishRotation()
            return result
        } catch (error: Exception) {
            identity.abortRotation()
            throw error
        }
    }

    suspend fun terminalStatus(): JSONObject = terminalMutation("GET", "/api/time-tracking/terminal/status", null)

    suspend fun updateDeviceInfo(): JSONObject = withContext(Dispatchers.IO) {
        if (!identity.hasKeyPair()) throw IllegalStateException("Kryptografische Geräteidentität fehlt")
        val body = JSONObject().put("metadata", identity.registrationMetadata()).toString()
        terminalMutation("POST", "/api/time-tracking/terminal/device/info", body)
    }

    suspend fun resolveTag(tagId: String): JSONObject {
        val body = JSONObject().put("tagId", tagId).toString()
        return terminalMutation("POST", "/api/time-tracking/terminal/resolve", body)
    }

    suspend fun terminalChallenge(tagId: String): JSONObject {
        val body = JSONObject().put("tagId", tagId).toString()
        return terminalMutation("POST", "/api/time-tracking/terminal/nfc/challenge", body)
    }

    suspend fun logNfcDiscovery(tagId: String): JSONObject {
        val body = JSONObject().put("tagId", tagId).toString()
        return terminalMutation("POST", "/api/time-tracking/terminal/nfc/discover", body)
    }

    suspend fun submitTerminalEvent(payload: JSONObject, requestedAction: String? = null): JSONObject {
        val body = JSONObject(payload.toString())
        if (requestedAction != null) body.put("requestedAction", requestedAction)
        return terminalMutation("POST", "/api/time-tracking/terminal/events/book", body.toString())
    }

    suspend fun syncTerminalBatch(operations: JSONArray): JSONObject {
        val body = JSONObject().put("operations", operations).toString()
        return terminalMutation("POST", "/api/time-tracking/terminal/sync/batch", body)
    }

    /**
     * Sichert bereits persistierte Operationen in die separate Server-Quarantäne.
     *
     * Nutzt denselben angemeldeten Geräteschlüssel, dieselbe Challenge und die
     * gleiche ECDSA-Signierung wie jeder andere Terminalaufruf. Ein Quarantä-
     * ne-Receipt ist KEINE Arbeitszeitbestätigung und erzeugt keine normale
     * Buchung.
     */
    suspend fun uploadQuarantineBatch(records: JSONArray): JSONObject {
        val body = JSONObject().put("records", records).toString()
        return terminalMutation("POST", "/api/time-tracking/terminal/quarantine/upload", body)
    }

    // ---- Admin-Ausweis (Karte + PIN) ----
    // Meldet den gescannten Ausweis an: Nur bei einem Admin-Ausweis ist
    // isAdmin=true und das Terminal fragt anschliessend nach der PIN.
    suspend fun adminIdentify(tagId: String): JSONObject {
        val body = JSONObject().put("tagId", tagId).toString()
        return terminalMutation("POST", "/api/time-tracking/terminal/admin/identify", body)
    }

    // PIN-Eingabe; liefert bei Erfolg eine Admin-Sitzung (adminSession).
    suspend fun adminLogin(tagId: String, pin: String): JSONObject {
        val body = JSONObject().put("tagId", tagId).put("pin", pin).toString()
        return terminalMutation("POST", "/api/time-tracking/terminal/admin/login", body)
    }

    // Verwaltungsdaten (Geraete, Ausweise, Scan-Log) - nur mit Admin-Sitzung.
    suspend fun adminOverview(adminSession: String): JSONObject =
        terminalMutation("GET", "/api/time-tracking/terminal/admin/overview", null, adminSession)

    // Aktion aus der Verwaltung (Ausweis/Geraet sperren oder freigeben).
    suspend fun adminAction(adminSession: String, target: String, id: String, action: String): JSONObject {
        val body = JSONObject().put("target", target).put("id", id).put("action", action).toString()
        return terminalMutation("POST", "/api/time-tracking/terminal/admin/action", body, adminSession)
    }

    // Ausweis einem Mitarbeiter zuordnen (leere ID entfernt die Zuordnung).
    suspend fun adminAssignTag(adminSession: String, id: String, employeeId: String): JSONObject {
        val body = JSONObject().put("target", "tag").put("id", id).put("action", "assign").put("employeeId", employeeId).toString()
        return terminalMutation("POST", "/api/time-tracking/terminal/admin/action", body, adminSession)
    }

    private suspend fun terminalMutation(
        method: String,
        path: String,
        bodyText: String?,
        adminSession: String? = null
    ): JSONObject {
        return withContext(Dispatchers.IO) {
            requireHttps()
        val deviceId = auth.deviceId()
        if (deviceId.isBlank()) throw IllegalStateException("Geräte-ID fehlt; Gerät bitte registrieren.")
        val bodyBytes = bodyText?.toByteArray(Charsets.UTF_8) ?: ByteArray(0)
        val headers = linkedMapOf("X-Device-Id" to deviceId)
        // Admin-Sitzung (nach Ausweis + PIN) wird bei Verwaltungsaufrufen mitgeschickt.
        if (!adminSession.isNullOrBlank()) headers["X-Admin-Session"] = adminSession
        if (identity.hasKeyPair()) {
            val bodyHash = sha256Hex(bodyBytes)
            val challengeRequest = JSONObject()
                .put("method", method)
                .put("path", path)
                .put("bodyHash", bodyHash)
                .toString()
            val challenge = requestJson(
                "POST",
                "/api/time-tracking/terminal/auth/challenge",
                challengeRequest,
                mapOf("X-Device-Id" to deviceId)
            )
            val challengeId = challenge.optString("challengeId")
            val nonce = challenge.optString("nonce")
            if (challengeId.isBlank() || nonce.isBlank()) {
                throw IllegalStateException("Geräte-Challenge vom Server ist unvollständig")
            }
            val message = authChallengeMessage(challengeId, nonce, method, path, bodyHash)
            headers["X-Device-Challenge"] = challengeId
            headers["X-Device-Signature"] = identity.sign(message)
        } else {
            val token = auth.deviceToken()
            if (token.isBlank()) throw IllegalStateException("Geräteschlüssel fehlt; bitte Gerät registrieren.")
            headers["X-Device-Token"] = token
        }
        requestJson(method, path, bodyText, headers)
        }
    }

    private suspend fun requestJson(
        method: String,
        path: String,
        bodyText: String?,
        headers: Map<String, String> = emptyMap()
    ): JSONObject {
        val builder = Request.Builder().url(auth.serverUrl().trimEnd('/') + path)
        headers.forEach { (name, value) -> builder.header(name, value) }
        val request = if (method == "POST") {
            val body = (bodyText ?: "{}").toByteArray(Charsets.UTF_8).toRequestBody(jsonMediaType)
            builder.post(body).build()
        } else {
            builder.get().build()
        }
        return transport.execute(request).use { response ->
            val json = JSONObject(response.body?.string().orEmpty().ifBlank { "{}" })
            if (!response.isSuccessful) {
                throw ApiException(
                    response.code,
                    json.optString("code").takeIf { it.isNotBlank() },
                    json.optString("error").ifBlank { "HTTP ${response.code}" }
                )
            }
            json
        }
    }

    private fun canonicalDeviceMetadata(metadata: JSONObject): String {
        val normalized = JSONObject()
        val bounds = linkedMapOf(
            "androidId" to 128,
            "manufacturer" to 100,
            "model" to 100,
            "androidVersion" to 40,
            "appVersion" to 40,
            "securityPatch" to 20
        )
        bounds.forEach { (field, limit) ->
            val raw = metadata.opt(field)
            val text = if (raw == null || raw == JSONObject.NULL) "" else raw.toString()
                .trim()
                .replace(Regex("[\\u0000-\\u001f\\u007f]"), "")
                .take(limit)
            normalized.put(field, text.ifBlank { JSONObject.NULL })
        }
        // WICHTIG: Muss exakt der Normalisierung des Servers entsprechen
        // (server/time-tracking/device-security.js, normalizeDeviceMetadata).
        // versionCode gehoert zur signierten Nachricht - fehlt es hier, ist der
        // Metadaten-Hash anders und die Registrierung scheitert an der
        // Signaturpruefung ("Registrierungssignatur ungueltig").
        val versionCode = metadata.opt("versionCode")
        normalized.put("versionCode",
            if (versionCode != null && versionCode != JSONObject.NULL && versionCode.toString().toDoubleOrNull()?.let { it > 0 } == true)
                versionCode.toString().toDouble().toInt() else JSONObject.NULL)
        val reported = metadata.optString("keySecurityLevel", "unknown")
        val level = reported.takeIf { it in setOf("software", "hardware", "strongbox", "unknown") } ?: "unknown"
        normalized.put("keySecurityLevel", level.lowercase(Locale.ROOT))
        return normalized.toString()
    }

    private fun enrollmentProofMessage(
        deviceId: String,
        challengeId: String,
        nonce: String,
        publicKey: String,
        metadataCanonical: String
    ): String {
        val keyHash = sha256Hex(publicKey.toByteArray(Charsets.UTF_8))
        val metadataHash = sha256Hex(metadataCanonical.toByteArray(Charsets.UTF_8))
        return listOf(
            "wwp-device-enrollment-v1",
            deviceId,
            challengeId,
            nonce,
            "key-sha256:$keyHash",
            "metadata-sha256:$metadataHash"
        ).joinToString("\n")
    }

    private fun authChallengeMessage(
        challengeId: String,
        nonce: String,
        method: String,
        path: String,
        bodyHash: String
    ): String = listOf(
        "wwp-device-auth-v1",
        "$challengeId:$nonce",
        method.uppercase(Locale.ROOT),
        path,
        "sha256:$bodyHash"
    ).joinToString("\n")

    private fun sha256Hex(value: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(value).joinToString("") { "%02x".format(it) }

    private fun requireHttps() {
        val url = auth.serverUrl()
        val uri = runCatching { java.net.URI(url) }.getOrNull()
        if (uri?.scheme?.equals("https", ignoreCase = true) != true || uri.host.isNullOrBlank()) {
            throw IllegalStateException("Server-URL muss HTTPS verwenden (https://…).")
        }
    }

    class ApiException(val httpStatus: Int, val errorCode: String?, message: String) : Exception(message)
}
