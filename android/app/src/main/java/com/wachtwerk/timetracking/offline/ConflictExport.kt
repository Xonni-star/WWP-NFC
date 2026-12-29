package com.wachtwerk.timetracking.offline

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * Verschlüsselter Export, Integritätsprüfung und Wiederherstellung offener
 * Offline-Buchungen (conflict, rejected, pending und restaurierte Quarantäne).
 * Der Export löscht NICHTS in der lokalen Warteschlange.
 *
 * Verbindliche Anforderungen (P1.1):
 * - AES-256-GCM mit zufälliger 12-Byte-Nonce und zufälligem 16-Byte-Salt
 * - PBKDF2-HMAC-SHA256 mit 310000 Iterationen
 * - Authenticated Additional Data (AAD) bindet Format und Versionsnummer
 * - versioniertes Format mit Integritätsprüfung über das komplette Manifest
 * - kein Passwort in der Datei, in der Datenbank, in Logs oder im Audit
 * - kein automatischer Klartextdownload; die UI schreibt nur die Chiffratdatei
 *
 * Envelope `wwp-offline-conflict-export-v2`:
 * {format,formatVersion,encryption,kdf,iterations,salt,nonce,ciphertext}
 * Das Chiffrat entschlüsselt sich zu einem Manifest mit Format, Exportzeit,
 * Geräte-ID (Sicherungsort), count, entries und integrity.sha256. Die
 * Prüfsumme umfasst das Manifest ohne die integrity-Section, damit jede
 * Metadaten- oder Inhaltsänderung erkannt wird.
 *
 * Legacy-Format v1 (unverschlüsselt, nur SHA-256 über die Einträge) bleibt
 * zum Lesen für Bestandsdaten vorhanden. Ein Import von v1 ist in der UI
 * nur nach ausdrücklicher Bestätigung zulässig und wird standardmäßig
 * abgelehnt. v1 wird nie neu erzeugt.
 *
 * Die Prüfsumme der Einträge wird über die kanonische Serialisierung mit
 * fester Schlüsselreihenfolge gebildet - unabhängig von der JSON-Formatierung.
 */
object ConflictExport {
    const val LEGACY_FORMAT = "wwp-offline-conflict-export-v1"
    const val FORMAT = "wwp-offline-conflict-export-v2"
    const val ENCRYPTION_ALGORITHM = "AES-256-GCM"
    const val KDF_ALGORITHM = "PBKDF2-HMAC-SHA256"
    const val KDF_ITERATIONS = 310_000
    const val MIN_PASSPHRASE_LENGTH = 12
    const val OPEN_STATUSES_CSV = "pending,conflict,rejected"

    private const val VERSION = 2
    private const val KEY_BITS = 256
    private const val SALT_BYTES = 16
    private const val NONCE_BYTES = 12
    private const val TAG_BITS = 128
    private const val AAD_CONTEXT = "WWP-OFFLINE-CONFLICT-EXPORT"
    private val secureRandom = SecureRandom()

    /** 16 Felder des Altformats v1 (unverändert für Bestandsdaten). */
    private val LEGACY_ENTRY_KEYS = listOf(
        "operationId", "payloadJson", "status", "createdAt", "lastAttemptAt", "errorCode",
        "deviceStatus", "serverStatus", "receiptId", "sequenceNo", "serverResponse",
        "deviceId", "conflictReason", "resolvedAt", "resolvedBy", "resolutionNote"
    )

    /** 24 Felder von v2: die 16 Altfelder plus Ersatzgeräte-/Quarantänemetadaten. */
    private val ENTRY_KEYS = listOf(
        "operationId", "payloadJson", "status", "createdAt", "lastAttemptAt", "errorCode",
        "deviceStatus", "serverStatus", "receiptId", "sequenceNo", "serverResponse",
        "deviceId", "conflictReason", "resolvedAt", "resolvedBy", "resolutionNote",
        "originalStatus", "restoredAt", "quarantineReceiptJson", "backupStatus",
        "quarantineLastAttemptAt", "quarantineErrorCode", "serverConfirmedEventId",
        "serverConfirmedAt"
    )

    data class ExportCheck(
        val ok: Boolean,
        val expectedSha256: String?,
        val actualSha256: String?,
        val count: Int,
        val error: String?,
        val legacyUnencrypted: Boolean = false,
        val formatVersion: Int? = null
    )

    fun sha256Hex(text: String): String =
        MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    /** AAD: bindet die Datei an Format und Versionsnummer (Kontext + V2). */
    internal fun aad(): String = "$AAD_CONTEXT:$FORMAT:$VERSION"

    /** Kanonische JSON-Darstellung eines Eintrags (feste Schlüsselreihenfolge). */
    internal fun canonicalEntry(op: PendingOperation): JSONObject {
        val entry = JSONObject()
        entry.put("operationId", op.operationId)
        entry.put("payloadJson", op.payloadJson)
        entry.put("status", op.originalStatus ?: op.status)
        entry.put("createdAt", op.createdAt)
        entry.put("lastAttemptAt", op.lastAttemptAt ?: JSONObject.NULL)
        entry.put("errorCode", op.errorCode ?: JSONObject.NULL)
        entry.put("deviceStatus", op.deviceStatus)
        entry.put("serverStatus", op.serverStatus)
        entry.put("receiptId", op.receiptId ?: JSONObject.NULL)
        entry.put("sequenceNo", op.sequenceNo)
        entry.put("serverResponse", op.serverResponse ?: JSONObject.NULL)
        val payloadDeviceId = runCatching { JSONObject(op.payloadJson).optString("deviceId") }.getOrNull()
        entry.put("deviceId", op.deviceId?.takeIf { it.isNotBlank() } ?: payloadDeviceId?.takeIf { it.isNotBlank() } ?: JSONObject.NULL)
        entry.put("conflictReason", op.conflictReason ?: JSONObject.NULL)
        entry.put("resolvedAt", op.resolvedAt ?: JSONObject.NULL)
        entry.put("resolvedBy", op.resolvedBy ?: JSONObject.NULL)
        entry.put("resolutionNote", op.resolutionNote ?: JSONObject.NULL)
        entry.put("originalStatus", op.originalStatus ?: op.status)
        entry.put("restoredAt", op.restoredAt ?: JSONObject.NULL)
        entry.put("quarantineReceiptJson", op.quarantineReceiptJson ?: JSONObject.NULL)
        entry.put("backupStatus", op.backupStatus)
        entry.put("quarantineLastAttemptAt", op.quarantineLastAttemptAt ?: JSONObject.NULL)
        entry.put("quarantineErrorCode", op.quarantineErrorCode ?: JSONObject.NULL)
        entry.put("serverConfirmedEventId", op.serverConfirmedEventId ?: JSONObject.NULL)
        entry.put("serverConfirmedAt", op.serverConfirmedAt ?: JSONObject.NULL)
        return entry
    }

    /** Eintrags-Felder des Altformats (keine Ersatzgeräte-Metadaten). */
    private fun canonicalEntryLegacy(op: PendingOperation): JSONObject {
        val full = canonicalEntry(op)
        val entry = JSONObject()
        LEGACY_ENTRY_KEYS.forEach { key ->
            entry.put(key, if (full.has(key)) full.get(key) else JSONObject.NULL)
        }
        return entry
    }

    internal fun canonicalEntries(entries: JSONArray, keys: List<String> = LEGACY_ENTRY_KEYS): String {
        val out = JSONArray()
        for (i in 0 until entries.length()) {
            val src = entries.optJSONObject(i) ?: continue
            val entry = JSONObject()
            for (key in keys) {
                entry.put(key, if (src.has(key)) src.opt(key) ?: JSONObject.NULL else JSONObject.NULL)
            }
            out.put(entry)
        }
        return out.toString()
    }

    // ---------------------------------------------------------------- Export

    /**
     * Verschlüsselter Export v2 (AES-256-GCM/PBKDF2 310000).
     *
     * @param passphrase Wiederherstellungsgeheimnis (min. 12 Zeichen); wird
     *   nur im Speicher verwendet und niemals in die Datei geschrieben.
     */
    fun exportJson(rows: List<PendingOperation>, exportedAt: Long, deviceId: String?, passphrase: CharArray): String {
        require(passphrase.size >= MIN_PASSPHRASE_LENGTH) {
            "Das Wiederherstellungsgeheimnis muss mindestens $MIN_PASSPHRASE_LENGTH Zeichen enthalten."
        }
        val ids = HashSet<String>()
        val entries = JSONArray()
        rows.forEach { op ->
            require(ids.add(op.operationId)) { "Doppelte Operation-ID im Export: ${op.operationId}" }
            val exportStatus = op.originalStatus ?: op.status
            val confirmedWithReceipt = exportStatus == "confirmed" &&
                op.serverStatus == "accepted" && !op.receiptId.isNullOrBlank()
            require(!confirmedWithReceipt) {
                "Bestätigte Buchungen mit gültigem Serverreceipt sind kein offener Exportdatensatz."
            }
            require(exportStatus in setOf("pending", "conflict", "rejected", "restored_quarantine", "confirmed")) {
                "Ungültiger Buchungsstatus im Export: $exportStatus"
            }
            entries.put(canonicalEntry(op))
        }
        val validation = validateEntries(entries)
        require(validation == null) { validation ?: "Exportdaten sind ungültig" }
        val manifest = JSONObject()
            .put("format", FORMAT)
            .put("formatVersion", VERSION)
            .put("exportedAt", exportedAt)
            .put("deviceId", deviceId ?: JSONObject.NULL)
            .put("count", entries.length())
            .put("entries", entries)
        return sealManifest(attachManifestIntegrity(manifest), passphrase)
    }

    /**
     * Legacy-Klartext-Export v1 (nur SHA-256 über die Einträge).
     *
     * Dient ausschließlich der Abwärtskompatibilität zu Bestandsdateien und
     * Tests. Die UI verwendet ausschließlich die Passphrase-Überladung oben;
     * ein Klartext-Export wird nicht angeboten und nicht automatisch heruntergeladen.
     */
    fun exportJson(rows: List<PendingOperation>, exportedAt: Long, deviceId: String?): String {
        val ids = HashSet<String>()
        val entries = JSONArray()
        rows.forEach { op ->
            require(ids.add(op.operationId)) { "Doppelte Operation-ID im Export: ${op.operationId}" }
            entries.put(canonicalEntryLegacy(op))
        }
        val validation = validateEntries(entries, legacy = true)
        require(validation == null) { validation ?: "Exportdaten sind ungültig" }
        val sha = sha256Hex(canonicalEntries(entries, LEGACY_ENTRY_KEYS))
        val root = JSONObject()
        root.put("format", LEGACY_FORMAT)
        root.put("exportedAt", exportedAt)
        root.put("deviceId", deviceId ?: JSONObject.NULL)
        root.put("count", rows.size)
        root.put("integrity", JSONObject().put("algorithm", "SHA-256").put("scope", "entries").put("sha256", sha))
        root.put("entries", entries)
        return root.toString(2)
    }

    // ---------------------------------------------------------------- Verifikation

    /** Erkennt und prüft v2 (verschlüsselt, Passwort erforderlich) und v1 (Altformat). */
    fun verify(json: String, passphrase: CharArray? = null): ExportCheck {
        return try {
            val root = JSONObject(json)
            when (root.optString("format")) {
                LEGACY_FORMAT -> verifyLegacyManifest(root)
                FORMAT -> {
                    if (passphrase == null) {
                        return ExportCheck(
                            false, null, null, 0,
                            "V2-Export ist verschlüsselt; Wiederherstellungsgeheimnis erforderlich",
                            formatVersion = VERSION
                        )
                    }
                    val envelope = root
                    validateEnvelope(envelope)
                    val manifest = openManifest(envelope, passphrase)
                    verifyV2Manifest(manifest)
                }
                else -> ExportCheck(false, null, null, 0, "Unbekanntes Exportformat")
            }
        } catch (_: DecryptionException) {
            ExportCheck(false, null, null, 0, "Wiederherstellungsgeheimnis falsch oder Export manipuliert")
        } catch (_: Exception) {
            ExportCheck(false, null, null, 0, "Export ist ungültig oder wurde manipuliert")
        }
    }

    fun isLegacyUnencrypted(json: String): Boolean =
        runCatching { JSONObject(json).optString("format") == LEGACY_FORMAT }.getOrDefault(false)

    private fun validateEnvelope(envelope: JSONObject) {
        require(envelope.optInt("formatVersion", -1) == VERSION) { "Unbekannte Exportversion" }
        require(envelope.optString("encryption") == ENCRYPTION_ALGORITHM) { "Unbekannter Verschlüsselungsalgorithmus" }
        require(envelope.optString("kdf") == KDF_ALGORITHM) { "Unbekannter Schlüsselableitungsalgorithmus" }
        require(envelope.optInt("iterations", -1) == KDF_ITERATIONS) { "Unbekannte Iterationszahl" }
        require(!envelope.isNull("ciphertext") && envelope.optString("ciphertext").isNotBlank()) {
            "Export enthält keine Chiffratdaten"
        }
        decodeBase64(envelope.optString("salt"), SALT_BYTES)
        decodeBase64(envelope.optString("nonce"), NONCE_BYTES)
    }

    private fun verifyLegacyManifest(root: JSONObject): ExportCheck {
        val expected = root.optJSONObject("integrity")?.optString("sha256")?.takeIf { it.isNotBlank() }
            ?: return ExportCheck(false, null, null, 0, "Altformat enthält keine SHA-256-Prüfsumme", legacyUnencrypted = true, formatVersion = 1)
        val entries = root.optJSONArray("entries")
            ?: return ExportCheck(false, expected, null, 0, "Altformat enthält keine Einträge", legacyUnencrypted = true, formatVersion = 1)
        val actual = sha256Hex(canonicalEntries(entries, LEGACY_ENTRY_KEYS))
        val declaredCount = root.optInt("count", -1)
        if (actual != expected) {
            return ExportCheck(false, expected, actual, entries.length(), "SHA-256 stimmt nicht mit dem Altformatinhalt überein", legacyUnencrypted = true, formatVersion = 1)
        }
        if (declaredCount != entries.length()) {
            return ExportCheck(false, expected, actual, entries.length(), "Anzahl der Altformateinträge weicht von der Deklaration ab", legacyUnencrypted = true, formatVersion = 1)
        }
        val validation = validateEntries(entries, legacy = true)
        if (validation != null) {
            return ExportCheck(false, expected, actual, entries.length(), validation, legacyUnencrypted = true, formatVersion = 1)
        }
        return ExportCheck(true, expected, actual, entries.length(), null, legacyUnencrypted = true, formatVersion = 1)
    }

    private fun verifyV2Manifest(manifest: JSONObject): ExportCheck {
        val integrity = manifest.optJSONObject("integrity")
        val expected = integrity?.optString("sha256")?.takeIf { Regex("^[0-9a-f]{64}$").matches(it) }
            ?: return ExportCheck(false, null, null, 0, "V2-Manifest enthält keine gültige SHA-256-Prüfsumme", formatVersion = VERSION)
        val entries = manifest.optJSONArray("entries")
            ?: return ExportCheck(false, expected, null, 0, "V2-Manifest enthält keine Einträge", formatVersion = VERSION)
        val count = manifest.optInt("count", -1)
        if (manifest.optString("format") != FORMAT ||
            manifest.optInt("formatVersion", -1) != VERSION ||
            manifest.optLong("exportedAt", -1) < 0 ||
            integrity.optString("algorithm") != "SHA-256" ||
            integrity.optString("scope") != "manifest" ||
            count != entries.length()
        ) {
            return ExportCheck(false, expected, null, entries.length(), "V2-Metadaten oder Anzahl ungültig", formatVersion = VERSION)
        }
        val withoutIntegrity = JSONObject(manifest.toString())
        withoutIntegrity.remove("integrity")
        val actual = sha256Hex(canonicalJson(withoutIntegrity))
        if (actual != expected) {
            return ExportCheck(false, expected, actual, entries.length(), "V2-Manifestintegrität fehlgeschlagen", formatVersion = VERSION)
        }
        val validation = validateEntries(entries)
        if (validation != null) return ExportCheck(false, expected, actual, entries.length(), validation, formatVersion = VERSION)
        return ExportCheck(true, expected, actual, entries.length(), null, formatVersion = VERSION)
    }

    private fun validateEntries(entries: JSONArray, legacy: Boolean = false): String? {
        val requiredKeys = if (legacy) LEGACY_ENTRY_KEYS else ENTRY_KEYS
        val ids = mutableSetOf<String>()
        for (index in 0 until entries.length()) {
            val entry = entries.optJSONObject(index) ?: return "Eintrag $index ist kein JSON-Objekt"
            val missing = requiredKeys.firstOrNull { !entry.has(it) }
            if (missing != null) return "Pflichtfeld $missing fehlt in Eintrag $index"
            val id = entry.optString("operationId")
            val originalStatus = entry.optString("originalStatus").ifBlank { entry.optString("status") }
            val sequenceNo = entry.optLong("sequenceNo", -1)
            val createdAt = entry.optLong("createdAt", -1)
            val payload = runCatching { JSONObject(entry.optString("payloadJson")) }.getOrNull()
            val payloadDeviceId = payload?.optString("deviceId").orEmpty()
            val deviceId = entry.optString("deviceId").ifBlank { payloadDeviceId }
            if (id.isBlank() || !ids.add(id)) return "Operation-ID fehlt oder ist doppelt"
            if (deviceId.isBlank() || payload == null || payload.optString("operationId") != id) {
                return "Operation-ID, Geräte-ID oder Original-Payload ungültig"
            }
            if (payloadDeviceId.isNotBlank() && payloadDeviceId != deviceId) return "Gerätezuordnung im Original-Payload widersprüchlich"
            if (sequenceNo < 0 || createdAt < 0) return "Sequenznummer oder Erstellungszeitpunkt ungültig"
            if (originalStatus !in setOf("pending", "conflict", "rejected", "restored_quarantine", "confirmed")) {
                return "Unbekannter Buchungsstatus"
            }
            if (originalStatus == "confirmed" &&
                entry.optString("serverStatus") == "accepted" &&
                !entry.optString("receiptId").isBlank() &&
                !entry.isNull("receiptId")
            ) {
                return "Bestätigter Datensatz mit gültigem Receipt wurde fälschlich als offen exportiert"
            }
        }
        return null
    }

    // ---------------------------------------------------------------- Kryptographie

    private class DecryptionException(message: String) : IllegalArgumentException(message)

    private fun deriveKey(passphrase: CharArray, salt: ByteArray): SecretKeySpec {
        val spec = PBEKeySpec(passphrase, salt, KDF_ITERATIONS, KEY_BITS)
        return try {
            SecretKeySpec(SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded, "AES")
        } finally {
            spec.clearPassword()
        }
    }

    private fun decodeBase64(value: String, expectedLength: Int): ByteArray {
        val bytes = try {
            Base64.getDecoder().decode(value)
        } catch (_: Exception) {
            throw IllegalArgumentException("Verschlüsselungsparameter sind ungültig")
        }
        require(bytes.size == expectedLength) { "Verschlüsselungsparameter haben eine ungültige Länge" }
        return bytes
    }

    internal fun canonicalJson(value: Any?): String = when (value) {
        null, JSONObject.NULL -> "null"
        is JSONObject -> value.keys().asSequence().toList().sorted().joinToString(",", "{", "}") { key ->
            JSONObject.quote(key) + ":" + canonicalJson(value.get(key))
        }
        is JSONArray -> (0 until value.length()).joinToString(",", "[", "]") { canonicalJson(value.get(it)) }
        is String -> JSONObject.quote(value)
        is Number, is Boolean -> value.toString()
        else -> throw IllegalArgumentException("Nicht unterstützter Wert im Export")
    }

    /** Hält die Integritätsprüfung über das komplette Manifest (ohne integrity). */
    internal fun attachManifestIntegrity(manifest: JSONObject): JSONObject {
        val copy = JSONObject(manifest.toString())
        // Bestehende integrity entfernen, damit die Prüfsumme nur über die
        // eigentlichen Manifestdaten (ohne integrity) berechnet wird.
        copy.remove("integrity")
        val hash = sha256Hex(canonicalJson(copy))
        copy.put("integrity", JSONObject()
            .put("algorithm", "SHA-256")
            .put("scope", "manifest")
            .put("sha256", hash))
        return copy
    }

    /**
     * Verschlüsselt ein Manifest zum Envelope. Für die Produktion werden
     * Salt und Nonce zufällig gewählt; Tests können sie fix übergeben, um
     * Manipulationen an AAD/Metadaten gezielt zu prüfen.
     */
    internal fun sealManifest(
        manifest: JSONObject,
        passphrase: CharArray,
        salt: ByteArray = ByteArray(SALT_BYTES).also(secureRandom::nextBytes),
        nonce: ByteArray = ByteArray(NONCE_BYTES).also(secureRandom::nextBytes),
        aad: String = aad()
    ): String {
        require(passphrase.size >= MIN_PASSPHRASE_LENGTH) {
            "Das Wiederherstellungsgeheimnis muss mindestens $MIN_PASSPHRASE_LENGTH Zeichen enthalten."
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, deriveKey(passphrase, salt), GCMParameterSpec(TAG_BITS, nonce))
        cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        val ciphertext = cipher.doFinal(canonicalJson(manifest).toByteArray(Charsets.UTF_8))
        return JSONObject()
            .put("format", FORMAT)
            .put("formatVersion", VERSION)
            .put("encryption", ENCRYPTION_ALGORITHM)
            .put("kdf", KDF_ALGORITHM)
            .put("iterations", KDF_ITERATIONS)
            .put("salt", Base64.getEncoder().encodeToString(salt))
            .put("nonce", Base64.getEncoder().encodeToString(nonce))
            .put("ciphertext", Base64.getEncoder().encodeToString(ciphertext))
            .toString()
    }

    internal fun openManifest(envelope: JSONObject, passphrase: CharArray): JSONObject {
        val salt = decodeBase64(envelope.getString("salt"), SALT_BYTES)
        val nonce = decodeBase64(envelope.getString("nonce"), NONCE_BYTES)
        val ciphertext = try {
            Base64.getDecoder().decode(envelope.getString("ciphertext"))
        } catch (_: Exception) {
            throw DecryptionException("Verschlüsselte Exportdaten sind ungültig")
        }
        val plaintext = try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, deriveKey(passphrase, salt), GCMParameterSpec(TAG_BITS, nonce))
            cipher.updateAAD(aad().toByteArray(Charsets.UTF_8))
            cipher.doFinal(ciphertext).toString(Charsets.UTF_8)
        } catch (_: AEADBadTagException) {
            throw DecryptionException("Wiederherstellungsgeheimnis falsch oder Export manipuliert")
        } catch (_: Exception) {
            throw DecryptionException("Export kann nicht entschlüsselt werden")
        }
        return try {
            JSONObject(plaintext)
        } catch (_: Exception) {
            throw DecryptionException("Entschlüsselte Inhalte sind kein gültiges Manifest")
        }
    }

    // ------------------------------------------------------------- Wiederherstellung

    private fun manifestForRestore(
        json: String,
        passphrase: CharArray?,
        allowLegacyPlaintext: Boolean
    ): Pair<JSONObject, Boolean> {
        val root = try {
            JSONObject(json)
        } catch (error: Exception) {
            throw IllegalArgumentException("Export ist kein gültiges JSON", error)
        }
        return when (root.optString("format")) {
            LEGACY_FORMAT -> {
                if (!allowLegacyPlaintext) {
                    throw IllegalArgumentException(
                        "Unverschlüsseltes Altformat v1 erkannt. Import nur nach ausdrücklicher Bestätigung zulässig."
                    )
                }
                val check = verifyLegacyManifest(root)
                require(check.ok) { check.error ?: "Altformat-Prüfung fehlgeschlagen" }
                root to true
            }
            FORMAT -> {
                require(passphrase != null) {
                    "Wiederherstellungsgeheimnis für verschlüsselten Export erforderlich"
                }
                val envelope = root
                validateEnvelope(envelope)
                val manifest = openManifest(envelope, passphrase)
                val check = verifyV2Manifest(manifest)
                require(check.ok) { check.error ?: "Integritätsprüfung fehlgeschlagen" }
                manifest to false
            }
            else -> throw IllegalArgumentException("Unbekanntes Exportformat")
        }
    }

    /** Parst Einträge erst nach Format-, Verschlüsselungs- und Integritätsprüfung. */
    fun parseEntries(
        json: String,
        passphrase: CharArray? = null,
        allowLegacyPlaintext: Boolean = false,
        restoredAt: Long? = null
    ): List<PendingOperation> {
        val (manifest, _) = manifestForRestore(json, passphrase, allowLegacyPlaintext)
        return parseManifest(manifest, restoredAt)
    }

    internal fun parseManifest(manifest: JSONObject, restoredAt: Long?): List<PendingOperation> {
        val entries = manifest.optJSONArray("entries") ?: return emptyList()
        val rows = mutableListOf<PendingOperation>()
        for (i in 0 until entries.length()) {
            val e = entries.optJSONObject(i) ?: continue
            val id = e.optString("operationId")
            if (id.isBlank()) continue
            val payload = e.optString("payloadJson")
            val payloadDeviceId = runCatching { JSONObject(payload).optString("deviceId") }.getOrNull()
            val originalStatus = e.optString("originalStatus").ifBlank { e.optString("status") }
            // Der ursprüngliche Status bleibt erhalten; restoredAt ist der
            // autoritative Marker für "Wiederherstellung, nie automatisch senden".
            val entryRestoredAt = if (e.isNull("restoredAt")) null else e.optLong("restoredAt", 0L).takeIf { it > 0L }
            val effectiveRestoredAt = entryRestoredAt ?: restoredAt
            rows += PendingOperation(
                operationId = id,
                payloadJson = payload,
                status = originalStatus,
                createdAt = e.optLong("createdAt", 0L),
                lastAttemptAt = if (e.isNull("lastAttemptAt")) null else e.optLong("lastAttemptAt"),
                errorCode = if (e.isNull("errorCode")) null else e.optString("errorCode"),
                deviceStatus = e.optString("deviceStatus").ifBlank { "device_bound" },
                serverStatus = e.optString("serverStatus").ifBlank { "not_confirmed" },
                receiptId = if (e.isNull("receiptId")) null else e.optString("receiptId"),
                sequenceNo = e.optLong("sequenceNo", 0L),
                serverResponse = if (e.isNull("serverResponse")) null else e.optString("serverResponse"),
                deviceId = e.optString("deviceId").takeIf { it.isNotBlank() } ?: payloadDeviceId,
                conflictReason = if (e.isNull("conflictReason")) null else e.optString("conflictReason"),
                resolvedAt = if (e.isNull("resolvedAt")) null else e.optLong("resolvedAt"),
                resolvedBy = if (e.isNull("resolvedBy")) null else e.optString("resolvedBy"),
                resolutionNote = if (e.isNull("resolutionNote")) null else e.optString("resolutionNote"),
                originalStatus = originalStatus,
                restoredAt = effectiveRestoredAt,
                quarantineReceiptJson = if (e.isNull("quarantineReceiptJson")) null else e.optString("quarantineReceiptJson"),
                backupStatus = if (e.isNull("backupStatus")) "not_backed_up" else e.optString("backupStatus"),
                quarantineLastAttemptAt = if (e.isNull("quarantineLastAttemptAt")) null else e.optLong("quarantineLastAttemptAt"),
                quarantineErrorCode = if (e.isNull("quarantineErrorCode")) null else e.optString("quarantineErrorCode"),
                serverConfirmedEventId = if (e.isNull("serverConfirmedEventId")) null else e.optString("serverConfirmedEventId"),
                serverConfirmedAt = if (e.isNull("serverConfirmedAt")) null else e.optLong("serverConfirmedAt")
            )
        }
        return rows
    }

    /**
     * Ergebnis einer Wiederherstellung (Gerätewechsel/Neuinstallation).
     *
     * Alle importierten Zeilen erhalten [PendingOperation.restoredAt] und bleiben
     * manuell (kein automatischer Sync, keine Neubuchung).
     */
    data class ImportResult(
        val imported: Int,
        val skippedExisting: Int,
        val skippedNotOpen: Int,
        val skippedInvalid: Int,
        val serverConfirmed: Int = 0
    )

    /**
     * Legacy-Kompatibilität für Bestandsdateien: übernimmt ein v1-Export
     * (unverschlüsselt) ohne Passphrase.
     *
     * Achtung: Diese Zwe-Argument-Variante ist ausschließlich für v1-Bestands-
     * daten/Tests gedacht. Alle neuen und verschlüsselten Imports müssen die
     * stärkere Überladung mit Passphrase und allowLegacyPlaintext = false
     * verwenden (die UI und SyncQueue tun das); v2 ohne Passphrase wird
     * dort grundsätzlich abgelehnt.
     */
    suspend fun restore(store: QueueStore, json: String): ImportResult =
        restore(store, json, null, allowLegacyPlaintext = true, restoredAt = System.currentTimeMillis())

    /**
     * Stellt Buchungen aus einem Export wieder her.
     *
     * - Alle Einträge werden vor dem ersten Schreibvorgang geprüft. Bei einer
     *   Operation-ID mit abweichendem Payload bricht der Import komplett ab,
     *   ohne etwas zu schreiben (kein Teilimport).
     * - Vorhandene Operation-IDs mit identischem Payload werden übersprungen
     *   (Idempotenz); bestätigte Buchungen werden nie neu angelegt.
     * - Der ursprüngliche Status, die Operation-ID, die Buchungszeitpunkte,
     *   die Sequenznummer und die ursprüngliche Geräteidentität bleiben
     *   erhalten. [PendingOperation.restoredAt] markiert die Zeile als
     *   wiederhergestellte Prüfdaten (DAO/Sync schließen sie aus).
     * - Originale private Schlüssel werden nicht übertragen; das Format
     *   enthält keine Schlüsselmaterialien.
     */
    suspend fun restore(
        store: QueueStore,
        json: String,
        passphrase: CharArray? = null,
        allowLegacyPlaintext: Boolean = false,
        restoredAt: Long = System.currentTimeMillis()
    ): ImportResult {
        val (manifest, _) = manifestForRestore(json, passphrase, allowLegacyPlaintext)
        val parsed = parseManifest(manifest, restoredAt)
        val openStatuses = setOf("pending", "conflict", "rejected", "restored_quarantine")

        var skippedNotOpen = 0
        var skippedInvalid = 0
        val candidates = mutableListOf<PendingOperation>()
        parsed.forEach { incoming ->
            val confirmedWithReceipt = incoming.originalStatus == "confirmed" &&
                incoming.serverStatus == "accepted" && !incoming.receiptId.isNullOrBlank()
            when {
                incoming.originalStatus !in openStatuses && !confirmedWithReceipt -> {
                    skippedNotOpen++
                }
                incoming.payloadJson.isBlank() || runCatching { JSONObject(incoming.payloadJson) }.isFailure -> {
                    skippedInvalid++
                }
                runCatching { JSONObject(incoming.payloadJson).optString("operationId") != incoming.operationId }.getOrDefault(true) -> {
                    skippedInvalid++
                }
                else -> candidates += incoming
            }
        }

        // Präventive Prüfung VOR dem ersten Schreibvorgang: ein einziger
        // Konflikt bricht den gesamten Import ab (kein Teilimport).
        val insertCandidates = mutableListOf<PendingOperation>()
        var skippedExisting = 0
        candidates.forEach { incoming ->
            val existing = store.get(incoming.operationId)
            when {
                existing == null -> insertCandidates += incoming
                !payloadsMatch(existing.payloadJson, incoming.payloadJson) -> throw IllegalArgumentException(
                    "Import abgebrochen: Operation-ID ${incoming.operationId} existiert bereits mit abweichendem Original-Payload"
                )
                else -> skippedExisting++
            }
        }

        // Ein Batch-Insert ist in Room/transaktional ausgeführt; bei einem
        // Fehler bleibt die Warteschlange unverändert.
        val results = try {
            store.insertIgnoreAll(insertCandidates)
        } catch (error: Exception) {
            throw IllegalStateException("Wiederherstellung fehlgeschlagen beim Schreiben – keine Änderung bestätigt", error)
        }
        require(results.size == insertCandidates.size) {
            "Wiederherstellung lieferte eine ungültige Insert-Anzahl"
        }

        var imported = 0
        insertCandidates.forEachIndexed { index, incoming ->
            val rowId = results[index]
            if (rowId == -1L) {
                // Nebenläufigkeit: prüfen, ob identisch oder konflikthaft.
                val raced = store.get(incoming.operationId)
                if (raced == null || !payloadsMatch(raced.payloadJson, incoming.payloadJson)) {
                    throw IllegalStateException("Import abgebrochen: Operation-ID ${incoming.operationId} ist konflikthaft")
                }
                skippedExisting++
            } else {
                imported++
            }
        }

        val serverConfirmed = parsed.count { incoming ->
            val existing = store.get(incoming.operationId)
            existing?.status == "confirmed" &&
                existing.serverStatus == "accepted" &&
                !existing.receiptId.isNullOrBlank()
        }
        return ImportResult(imported, skippedExisting, skippedNotOpen, skippedInvalid, serverConfirmed)
    }

    private fun payloadsMatch(left: String, right: String): Boolean = try {
        canonicalJson(JSONObject(left)) == canonicalJson(JSONObject(right))
    } catch (_: Exception) {
        false
    }
}

/**
 * Dokumentierte manuelle Bearbeitung ungeklärter Buchungen.
 * Nichts davon ändert einen Konflikt automatisch in eine bestätigte Buchung.
 */
object ConflictActions {

    /** Notiz/Prüfvermerk ergänzen; Status bleibt conflict/rejected (nie automatisch senden). */
    fun markReviewed(original: PendingOperation, actor: String, note: String, now: Long): PendingOperation? {
        if (actor.isBlank() || note.isBlank()) return null
        if (original.status !in setOf("conflict", "rejected", "restored_quarantine")) return null
        return original.copy(resolvedAt = now, resolvedBy = actor.trim(), resolutionNote = note.trim())
    }

    /**
     * Fachlich korrigierte Neubuchung: nur mit geändertem Buchungsinhalt, Notiz
     * und neuem, eindeutigem Operation-ID-Schlüssel. Das Original bleibt als
     * conflict/rejected erhalten; die neue Buchung ist eine NEUE Operation
     * (Idempotenz des Servers über die neue Operation-ID).
     */
    fun correctedRequeue(original: PendingOperation, correctedPayloadJson: String, actor: String, note: String, now: Long): PendingOperation? {
        if (actor.isBlank() || note.isBlank()) return null
        if (correctedPayloadJson == original.payloadJson) return null
        val payload = runCatching { JSONObject(correctedPayloadJson) }.getOrNull() ?: return null
        val newId = "${original.operationId}-k$now"
        payload.put("operationId", newId)
        return PendingOperation(
            operationId = newId,
            payloadJson = payload.toString(),
            status = "pending",
            createdAt = now,
            deviceStatus = "device_bound",
            serverStatus = "not_confirmed",
            sequenceNo = 0,
            deviceId = original.deviceId,
            resolutionNote = "Korrigierte Neubuchung zu ${original.operationId} durch ${actor.trim()}: ${note.trim()}"
        )
    }
}