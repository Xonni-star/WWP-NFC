package com.wachtwerk.timetracking.offline

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/**
 * Export und Integritätsprüfung ungeklärter Offline-Buchungen (conflict,
 * rejected, pending). Der Export löscht NICHTS in der lokalen Warteschlange.
 *
 * Format `wwp-offline-conflict-export-v1`:
 * { format, exportedAt, deviceId, count, integrity: { algorithm: "SHA-256",
 *   scope: "entries", sha256 }, entries: [ ...vollständige Datensätze... ] }
 *
 * Die Prüfsumme wird über die kanonische Serialisierung von `entries` gebildet
 * (feste Schlüsselreihenfolge, kompaktes JSON) - so ist sie unabhängig von der
 * Formatierung der Datei und mit [ConflictExport.verify] reproduzierbar.
 */
object ConflictExport {
    const val FORMAT = "wwp-offline-conflict-export-v1"
    const val OPEN_STATUSES_CSV = "pending,conflict,rejected"

    private val ENTRY_KEYS = listOf(
        "operationId", "payloadJson", "status", "createdAt", "lastAttemptAt", "errorCode",
        "deviceStatus", "serverStatus", "receiptId", "sequenceNo", "serverResponse",
        "deviceId", "conflictReason", "resolvedAt", "resolvedBy", "resolutionNote"
    )

    data class ExportCheck(
        val ok: Boolean,
        val expectedSha256: String?,
        val actualSha256: String?,
        val count: Int,
        val error: String?
    )

    fun sha256Hex(text: String): String =
        MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    /** Kanonische JSON-Darstellung eines Eintrags (feste Schlüsselreihenfolge). */
    internal fun canonicalEntry(op: PendingOperation): JSONObject {
        val entry = JSONObject()
        entry.put("operationId", op.operationId)
        entry.put("payloadJson", op.payloadJson)
        entry.put("status", op.status)
        entry.put("createdAt", op.createdAt)
        entry.put("lastAttemptAt", op.lastAttemptAt ?: JSONObject.NULL)
        entry.put("errorCode", op.errorCode ?: JSONObject.NULL)
        entry.put("deviceStatus", op.deviceStatus)
        entry.put("serverStatus", op.serverStatus)
        entry.put("receiptId", op.receiptId ?: JSONObject.NULL)
        entry.put("sequenceNo", op.sequenceNo)
        entry.put("serverResponse", op.serverResponse ?: JSONObject.NULL)
        entry.put("deviceId", op.deviceId ?: JSONObject.NULL)
        entry.put("conflictReason", op.conflictReason ?: JSONObject.NULL)
        entry.put("resolvedAt", op.resolvedAt ?: JSONObject.NULL)
        entry.put("resolvedBy", op.resolvedBy ?: JSONObject.NULL)
        entry.put("resolutionNote", op.resolutionNote ?: JSONObject.NULL)
        return entry
    }

    internal fun canonicalEntries(entries: JSONArray): String {
        val out = JSONArray()
        for (i in 0 until entries.length()) {
            val src = entries.optJSONObject(i) ?: continue
            val entry = JSONObject()
            for (key in ENTRY_KEYS) {
                entry.put(key, if (src.has(key)) src.opt(key) ?: JSONObject.NULL else JSONObject.NULL)
            }
            out.put(entry)
        }
        return out.toString()
    }

    fun exportJson(rows: List<PendingOperation>, exportedAt: Long, deviceId: String?): String {
        val entries = JSONArray()
        rows.forEach { op -> entries.put(canonicalEntry(op)) }
        val sha = sha256Hex(canonicalEntries(entries))
        val root = JSONObject()
        root.put("format", FORMAT)
        root.put("exportedAt", exportedAt)
        root.put("deviceId", deviceId ?: JSONObject.NULL)
        root.put("count", rows.size)
        root.put("integrity", JSONObject().put("algorithm", "SHA-256").put("scope", "entries").put("sha256", sha))
        root.put("entries", entries)
        return root.toString(2)
    }

    fun verify(json: String): ExportCheck {
        return try {
            val root = JSONObject(json)
            val expected = root.optJSONObject("integrity")?.optString("sha256")?.takeIf { it.isNotBlank() }
                ?: return ExportCheck(false, null, null, 0, "Export enthält keine SHA-256-Prüfsumme")
            val entries = root.optJSONArray("entries")
                ?: return ExportCheck(false, expected, null, 0, "Export enthält keine Einträge")
            val actual = sha256Hex(canonicalEntries(entries))
            val declaredCount = root.optInt("count", -1)
            if (actual != expected) {
                return ExportCheck(false, expected, actual, entries.length(), "SHA-256 stimmt nicht mit dem Exportinhalt überein")
            }
            if (declaredCount >= 0 && declaredCount != entries.length()) {
                return ExportCheck(false, expected, actual, entries.length(), "Anzahl der Einträge weicht von der Deklaration ab")
            }
            ExportCheck(true, expected, actual, entries.length(), null)
        } catch (error: Exception) {
            ExportCheck(false, null, null, 0, "Export ist kein gültiges JSON: ${error.message}")
        }
    }

    /** Parst die Einträge eines Exports in [PendingOperation]-Datensätze (ohne DB-Zugriff). */
    fun parseEntries(json: String): List<PendingOperation> {
        val entries = JSONObject(json).optJSONArray("entries") ?: return emptyList()
        val rows = mutableListOf<PendingOperation>()
        for (i in 0 until entries.length()) {
            val e = entries.optJSONObject(i) ?: continue
            val id = e.optString("operationId")
            if (id.isBlank()) continue
            rows += PendingOperation(
                operationId = id,
                payloadJson = e.optString("payloadJson"),
                status = e.optString("status").ifBlank { "conflict" },
                createdAt = e.optLong("createdAt", 0L),
                lastAttemptAt = if (e.isNull("lastAttemptAt")) null else e.optLong("lastAttemptAt"),
                errorCode = if (e.isNull("errorCode")) null else e.optString("errorCode"),
                deviceStatus = e.optString("deviceStatus").ifBlank { "device_bound" },
                serverStatus = e.optString("serverStatus").ifBlank { "not_confirmed" },
                receiptId = if (e.isNull("receiptId")) null else e.optString("receiptId"),
                sequenceNo = e.optLong("sequenceNo", 0L),
                serverResponse = if (e.isNull("serverResponse")) null else e.optString("serverResponse"),
                deviceId = if (e.isNull("deviceId")) null else e.optString("deviceId"),
                conflictReason = if (e.isNull("conflictReason")) null else e.optString("conflictReason"),
                resolvedAt = if (e.isNull("resolvedAt")) null else e.optLong("resolvedAt"),
                resolvedBy = if (e.isNull("resolvedBy")) null else e.optString("resolvedBy"),
                resolutionNote = if (e.isNull("resolutionNote")) null else e.optString("resolutionNote")
            )
        }
        return rows
    }

    /** Ergebnis einer Wiederherstellung (Gerätewechsel/Neuinstallation). */
    data class ImportResult(
        val imported: Int,
        val skippedExisting: Int,
        val skippedNotOpen: Int,
        val skippedInvalid: Int
    )

    /**
     * Stellt ungeklärte Buchungen aus einem Export wieder her.
     * - Vorhandene Operation-IDs werden nie doppelt angelegt (auch nicht, wenn sie
     *   inzwischen bestätigt wurden) -> keine Doppelbuchung.
     * - Nur offene Status (pending/conflict/rejected) werden übernommen; eine
     *   wiederhergestellte Buchung wird nie als bestätigt verbucht und ein
     *   Konflikt/Ablehnung wird nie automatisch wieder pending.
     */
    suspend fun restore(store: QueueStore, json: String): ImportResult {
        val check = verify(json)
        require(check.ok) { check.error ?: "Exportprüfung fehlgeschlagen" }
        val openStatuses = setOf("pending", "conflict", "rejected")
        var imported = 0
        var skippedExisting = 0
        var skippedNotOpen = 0
        var skippedInvalid = 0
        for (op in parseEntries(json)) {
            if (op.status !in openStatuses) { skippedNotOpen++; continue }
            if (op.payloadJson.isBlank() || runCatching { JSONObject(op.payloadJson) }.isFailure) { skippedInvalid++; continue }
            if (store.exists(op.operationId) > 0 || store.get(op.operationId) != null) { skippedExisting++; continue }
            if (store.insertIgnore(op)) imported++ else skippedExisting++
        }
        return ImportResult(imported, skippedExisting, skippedNotOpen, skippedInvalid)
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
        if (original.status != "conflict" && original.status != "rejected") return null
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
