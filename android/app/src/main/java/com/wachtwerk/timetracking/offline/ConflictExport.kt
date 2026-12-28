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
 * Verschlüsselter Export, Integritätsprüfung und Quarantäne-Wiederherstellung
 * offener Offline-Buchungen. Der Export löscht NICHTS in der lokalen Queue.
 *
 * Legacy-Format `wwp-offline-conflict-export-v1` bleibt lesbar. Neue Exporte
 * verwenden v2 mit AES-256-GCM; das Wiederherstellungsgeheimnis steht nicht in
 * der Datei. Das SHA-256-Manifest umfasst die Metadaten UND alle Einträge.
 *
 * Envelope `wwp-offline-conflict-export-v2`:
 * {format,formatVersion,encryption,kdf,iterations,salt,nonce,ciphertext}
 * Der entschlüsselte Manifestinhalt enthält Format, Exportzeit, Geräte-ID,
 * count, entries und integrity.sha256.
 *
 * Legacy-Format v1 (nur Import nach ausdrücklicher Nutzerbestätigung):
 * { format, exportedAt, deviceId, count, integrity: { algorithm: "SHA-256",
 *   scope: "entries", sha256 }, entries: [ ...vollständige Datensätze... ] }
 *
 * Die Prüfsumme wird über die kanonische Serialisierung von `entries` gebildet
 * (feste Schlüsselreihenfolge, kompaktes JSON) - so ist sie unabhängig von der
 * Formatierung der Datei und mit [ConflictExport.verify] reproduzierbar.
 */
object ConflictExport {
    const val LEGACY_FORMAT = "wwp-offline-conflict-export-v1"
    const val FORMAT = "wwp-offline-conflict-export-v2"
    const val OPEN_STATUSES_CSV = "pending,conflict,rejected"
    private const val VERSION = 2
    private const val KDF_ITERATIONS = 310_000
    private const val KEY_BITS = 256
    private const val SALT_BYTES = 16
    private const val NONCE_BYTES = 12
    private val secureRandom = SecureRandom()

    private val ENTRY_KEYS = listOf(
        "operationId", "payloadJson", "status", "createdAt", "lastAttemptAt", "errorCode",
        "deviceStatus", "serverStatus", "receiptId", "sequenceNo", "serverResponse",
        "deviceId", "conflictReason", "resolvedAt", "resolvedBy", "resolutionNote",
        "originalStatus", "restoredAt", "quarantineReceiptJson", "backupStatus",
        "quarantineLastAttemptAt", "quarantineErrorCode", "serverConfirmedEventId", "serverConfirmedAt"
    )
    private val LEGACY_ENTRY_KEYS = listOf(
        "operationId", "payloadJson", "status", "createdAt", "lastAttemptAt", "errorCode",
        "deviceStatus", "serverStatus", "receiptId", "sequenceNo", "serverResponse",
        "deviceId", "conflictReason", "resolvedAt", "resolvedBy", "resolutionNote"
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

    fun exportJson(rows: List<PendingOperation>, exportedAt: Long, deviceId: String?, passphrase: CharArray): String {
        require(passphrase.size >= 12) { "Das Wiederherstellungsgeheimnis muss mindestens 12 Zeichen enthalten." }
        val ids = HashSet<String>()
        val entries = JSONArray()
        rows.forEach { op ->
            require(ids.add(op.operationId)) { "Doppelte Operation-ID im Export." }
            val exportStatus = op.originalStatus ?: op.status
            require(exportStatus in setOf("pending", "conflict", "rejected") ||
                (exportStatus == "confirmed" && (op.serverStatus != "accepted" || op.receiptId.isNullOrBlank()))) {
                "Bestätigte Buchungen mit gültigem Serverreceipt sind kein offener Exportdatensatz."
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
        val manifestHash = sha256Hex(canonicalJson(manifest))
        manifest.put("integrity", JSONObject()
            .put("algorithm", "SHA-256")
            .put("scope", "manifest")
            .put("sha256", manifestHash))

        val salt = ByteArray(SALT_BYTES).also(secureRandom::nextBytes)
        val nonce = ByteArray(NONCE_BYTES).also(secureRandom::nextBytes)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, deriveKey(passphrase, salt), GCMParameterSpec(128, nonce))
        cipher.updateAAD("$FORMAT:$VERSION".toByteArray(Charsets.UTF_8))
        val ciphertext = cipher.doFinal(canonicalJson(manifest).toByteArray(Charsets.UTF_8))
        return JSONObject()
            .put("format", FORMAT)
            .put("formatVersion", VERSION)
            .put("encryption", "AES-256-GCM")
            .put("kdf", "PBKDF2-HMAC-SHA256")
            .put("iterations", KDF_ITERATIONS)
            .put("salt", Base64.getEncoder().encodeToString(salt))
            .put("nonce", Base64.getEncoder().encodeToString(nonce))
            .put("ciphertext", Base64.getEncoder().encodeToString(ciphertext))
            .toString()
    }

    /** Erkennt und prüft sowohl v1 (unverschlüsselt, nur Warn-/Altimport) als auch v2. */
    fun verify(json: String, passphrase: CharArray? = null): ExportCheck {
        return try {
            val root = JSONObject(json)
            when (root.optString("format")) {
                LEGACY_FORMAT -> verifyLegacyManifest(root)
                FORMAT -> {
                    if (passphrase == null) {
                        ExportCheck(false, null, null, 0, "V2-Export ist verschlüsselt; Wiederherstellungsgeheimnis erforderlich", formatVersion = VERSION)
                    } else {
                        val manifest = decryptManifest(root, passphrase)
                        verifyV2Manifest(manifest)
                    }
                }
                else -> ExportCheck(false, null, null, 0, "Unbekanntes Exportformat")
            }
        } catch (error: Exception) {
            ExportCheck(false, null, null, 0, "Export ist kein gültiges JSON: ${error.message}")
        }
    }

    fun isLegacyUnencrypted(json: String): Boolean =
        runCatching { JSONObject(json).optString("format") == LEGACY_FORMAT }.getOrDefault(false)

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
        val expected = integrity?.optString("sha256")?.takeIf { it.matches(Regex("^[0-9a-f]{64}$")) }
            ?: return ExportCheck(false, null, null, 0, "V2-Manifest enthält keine gültige SHA-256-Prüfsumme", formatVersion = VERSION)
        val entries = manifest.optJSONArray("entries")
            ?: return ExportCheck(false, expected, null, 0, "V2-Manifest enthält keine Einträge", formatVersion = VERSION)
        val count = manifest.optInt("count", -1)
        if (manifest.optString("format") != FORMAT || manifest.optInt("formatVersion", -1) != VERSION ||
            manifest.optLong("exportedAt", -1) < 0 ||
            integrity.optString("algorithm") != "SHA-256" ||
            integrity.optString("scope") != "manifest" ||
            count != entries.length()) {
            return ExportCheck(false, expected, null, entries.length(), "V2-Metadaten oder Anzahl ungültig", formatVersion = VERSION)
        }
        manifest.remove("integrity")
        val actual = sha256Hex(canonicalJson(manifest))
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
                !entry.isNull("receiptId")) {
                return "Bestätigter Datensatz mit gültigem Receipt wurde fälschlich als offen exportiert"
            }
        }
        return null
    }

    private fun decryptManifest(envelope: JSONObject, passphrase: CharArray): JSONObject {
        require(envelope.optInt("formatVersion", -1) == VERSION &&
            envelope.optString("encryption") == "AES-256-GCM" &&
            envelope.optString("kdf") == "PBKDF2-HMAC-SHA256" &&
            envelope.optInt("iterations", -1) == KDF_ITERATIONS) {
            "Verschlüsselungsformat oder Schlüsselableitung wird nicht unterstützt"
        }
        val salt = decodeBase64(envelope.optString("salt"), SALT_BYTES)
        val nonce = decodeBase64(envelope.optString("nonce"), NONCE_BYTES)
        val ciphertext = try {
            Base64.getDecoder().decode(envelope.getString("ciphertext"))
        } catch (_: Exception) {
            throw IllegalArgumentException("Verschlüsselte Exportdaten sind ungültig")
        }
        val plaintext = try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, deriveKey(passphrase, salt), GCMParameterSpec(128, nonce))
            cipher.updateAAD("$FORMAT:$VERSION".toByteArray(Charsets.UTF_8))
            cipher.doFinal(ciphertext).toString(Charsets.UTF_8)
        } catch (_: AEADBadTagException) {
            throw IllegalArgumentException("Wiederherstellungsgeheimnis falsch oder Export manipuliert")
        } catch (_: Exception) {
            throw IllegalArgumentException("Export kann nicht entschlüsselt werden")
        }
        return JSONObject(plaintext)
    }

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

    private fun manifestForRestore(
        json: String,
        passphrase: CharArray?,
        allowLegacyPlaintext: Boolean
    ): Pair<JSONObject, Boolean> {
        val root = JSONObject(json)
        return when (root.optString("format")) {
            LEGACY_FORMAT -> {
                require(allowLegacyPlaintext) {
                    "Unverschlüsseltes Altformat v1 erkannt. Import nur nach ausdrücklicher Bestätigung zulässig."
                }
                val check = verifyLegacyManifest(root)
                require(check.ok) { check.error ?: "Altformat-Prüfung fehlgeschlagen" }
                root to true
            }
            FORMAT -> {
                require(passphrase != null) { "Wiederherstellungsgeheimnis für verschlüsselten Export erforderlich" }
                val manifest = decryptManifest(root, passphrase)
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
        val entries = manifest.optJSONArray("entries") ?: return emptyList()
        val rows = mutableListOf<PendingOperation>()
        for (i in 0 until entries.length()) {
            val e = entries.optJSONObject(i) ?: continue
            val id = e.optString("operationId")
            if (id.isBlank()) continue
            val payload = e.optString("payloadJson")
            val payloadDeviceId = runCatching { JSONObject(payload).optString("deviceId") }.getOrNull()
            val originalStatus = e.optString("originalStatus").ifBlank { e.optString("status") }
            rows += PendingOperation(
                operationId = id,
                payloadJson = payload,
                // Replacement-device imports are quarantined and are never
                // selected by the normal pending() sync query.
                status = "restored_quarantine",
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
                restoredAt = restoredAt,
                quarantineReceiptJson = if (e.isNull("quarantineReceiptJson")) null else e.optString("quarantineReceiptJson"),
                backupStatus = "imported_unreviewed",
                quarantineLastAttemptAt = if (e.isNull("quarantineLastAttemptAt")) null else e.optLong("quarantineLastAttemptAt"),
                quarantineErrorCode = if (e.isNull("quarantineErrorCode")) null else e.optString("quarantineErrorCode"),
                serverConfirmedEventId = if (e.isNull("serverConfirmedEventId")) null else e.optString("serverConfirmedEventId"),
                serverConfirmedAt = if (e.isNull("serverConfirmedAt")) null else e.optLong("serverConfirmedAt")
            )
        }
        return rows
    }

    /** Ergebnis einer Wiederherstellung (Gerätewechsel/Neuinstallation). */
    data class ImportResult(
        val imported: Int,
        val skippedExisting: Int,
        val skippedNotOpen: Int,
        val skippedInvalid: Int,
        val serverConfirmed: Int = 0
    )

    /**
     * Stellt ungeklärte Buchungen aus einem Export wieder her.
     * - Vorhandene Operation-IDs werden nie doppelt angelegt (auch nicht, wenn sie
     *   inzwischen bestätigt wurden) -> keine Doppelbuchung.
     * - Nur offene Status (pending/conflict/rejected) werden übernommen; eine
     *   wiederhergestellte Buchung wird nie als bestätigt verbucht und ein
     *   Konflikt/Ablehnung wird nie automatisch wieder pending.
     */
    suspend fun restore(
        store: QueueStore,
        json: String,
        passphrase: CharArray? = null,
        allowLegacyPlaintext: Boolean = false,
        restoredAt: Long = System.currentTimeMillis()
    ): ImportResult {
        val check = verify(json, passphrase)
        require(check.ok) { check.error ?: "Exportprüfung fehlgeschlagen" }
        if (check.legacyUnencrypted && !allowLegacyPlaintext) {
            throw IllegalArgumentException("Unverschlüsseltes Altformat v1 erkannt; ausdrückliche Nutzerbestätigung erforderlich")
        }
        val openStatuses = setOf("pending", "conflict", "rejected", "restored_quarantine")
        var skippedExisting = 0
        var skippedNotOpen = 0
        var skippedInvalid = 0
        val parsed = parseEntries(json, passphrase, allowLegacyPlaintext, restoredAt)
        val candidates = parsed.filter { incoming ->
            when {
                incoming.originalStatus !in openStatuses &&
                    !(incoming.originalStatus == "confirmed" &&
                        (incoming.serverStatus != "accepted" || incoming.receiptId.isNullOrBlank())) -> {
                    skippedNotOpen++
                    false
                }
                incoming.payloadJson.isBlank() || runCatching { JSONObject(incoming.payloadJson) }.isFailure -> {
                    skippedInvalid++
                    false
                }
                else -> true
            }
        }
        // Validate every collision before the first write. The same operation ID
        // with different booking contents rejects the complete import.
        candidates.forEach { incoming ->
            val existing = store.get(incoming.operationId)
            if (existing != null && !payloadsMatch(existing.payloadJson, incoming.payloadJson)) {
                throw IllegalArgumentException("Operation-ID ${incoming.operationId} existiert bereits mit abweichendem Original-Payload")
            }
        }
        val insertCandidates = candidates.filter { store.get(it.operationId) == null }
        val insertResults = store.insertIgnoreAll(insertCandidates)
        require(insertResults.size == insertCandidates.size) { "Wiederherstellung lieferte eine ungültige Insert-Anzahl" }
        val imported = insertResults.count { it != -1L }
        insertCandidates.forEachIndexed { index, candidate ->
            if (insertResults[index] == -1L) {
                val raced = store.get(candidate.operationId)
                require(raced != null && payloadsMatch(raced.payloadJson, candidate.payloadJson)) {
                    "Operation-ID-Konflikt; Wiederherstellung abgebrochen"
                }
            }
        }
        skippedExisting = candidates.size - imported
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
