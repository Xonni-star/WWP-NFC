package com.wachtwerk.timetracking.offline

import com.wachtwerk.timetracking.api.TimeTrackingApi
import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Locale

data class QuarantineOutcome(
    val idle: Boolean = false,
    val attempted: Int = 0,
    val centrallyStored: Int = 0,
    val integrityConflicts: Int = 0,
    val serverConfirmed: Int = 0,
    val retryRequested: Boolean = false,
    val manualExportRequired: Int = 0
)

/**
 * Überträgt bereits lokal persistierte Operationen in die separate
 * serverseitige Quarantäne.
 *
 * Sicherheitskonzepte (P1.1):
 * - Dieser Pfad ruft niemals den normalen Buchungsverarbeitungspfad auf und
 *   verwandelt niemals einen Quarantäne-Receipt in einen Buchungs-Receipt.
 * - Restaurierte Einträge (restored_quarantine) sind bewusst keine Kandidaten:
 *   ein Ersatzgerät darf keine Daten eines anderen Geräts signieren.
 * - Jede Antwort wird VOR der Markierung geprüft. Ein Batch wird nur angewendet,
 *   wenn ALLE Receipts vollständig gültig sind (atomar, fail-closed).
 * - Fehlt ein Receipt, ist die JSON beschädigt oder weicht ein Feld ab, wird
 *   KEINE Operation als erfolgreich markiert; die Einträge werden auf Retry
 *   gesetzt und der Lauf mit retryRequested beendet.
 * - Netzwerkfehler nach Server-Commit ist vom Client nicht unterscheidbar. Er
 *   führt zu Retry mit derselben Operation-ID; der Server dedupliziert über die
 *   Operation-ID und den Inhalt. Ein Erfolg wird nie auf Vermutung gesetzt.
 */
class QuarantineSyncEngine(private val store: QueueStore) {
    companion object {
        private const val MAX_RECORDS_PER_BATCH = 50
        private const val MAX_BATCH_BYTES = 192 * 1024

        /** Erlaubte serverseitige Speicherstatus im Receipt. */
        private val ALLOWED_STORAGE_STATUSES = setOf("quarantined", "integrity_conflict", "already_server_confirmed")

        private val HEX_64 = Regex("^[0-9a-f]{64}$")

        /** Kanonische JSON-Darstellung (Schlüssel sortiert, kein Whitespace). */
        fun canonicalStringify(value: Any?): String = when (value) {
            null -> "null"
            is JSONObject -> buildString {
                append('{')
                val names = value.keys().asSequence().sorted().toList()
                names.forEachIndexed { index, name ->
                    if (index > 0) append(',')
                    append(JSONObject.quote(name)).append(':').append(canonicalStringify(value.opt(name)))
                }
                append('}')
            }
            is JSONArray -> buildString {
                append('[')
                for (index in 0 until value.length()) {
                    if (index > 0) append(',')
                    append(canonicalStringify(value.opt(index)))
                }
                append(']')
            }
            is String -> JSONObject.quote(value)
            is Boolean -> if (value) "true" else "false"
            is Int, is Long -> value.toString()
            is Double -> when {
                !value.isFinite() -> "null"
                value == Math.rint(value) && kotlin.math.abs(value) < 1e17 -> value.toLong().toString()
                else -> String.format(Locale.ROOT, "%.17g", value)
            }
            else -> JSONObject.quote(value.toString())
        }

        /** SHA-256 über die kanonische Darstellung - dieselbe Prüfsumme, die der Server bildet. */
        fun sha256Hex(text: String): String =
            MessageDigest.getInstance("SHA-256").digest(text.toByteArray(StandardCharsets.UTF_8))
                .joinToString("") { "%02x".format(it) }

        /** Prüfsumme eines Payloads, die der Server im Receipt zurückmelden muss. */
        fun expectedPayloadSha256(payload: JSONObject): String = sha256Hex(canonicalStringify(payload))
    }

    suspend fun runOnce(
        transport: QuarantineBatchTransport,
        currentDeviceId: String,
        now: Long = System.currentTimeMillis()
    ): QuarantineOutcome {
        if (currentDeviceId.isBlank()) return QuarantineOutcome(idle = true)

        val source = store.quarantineCandidates()
        if (source.isEmpty()) return QuarantineOutcome(idle = true)

        var manualExportRequired = 0
        val valid = mutableListOf<Pair<PendingOperation, JSONObject>>()
        source.forEach { operation ->
            val payload = runCatching { JSONObject(operation.payloadJson) }.getOrNull()
            val originDevice = operation.deviceId?.takeIf { it.isNotBlank() }
                ?: payload?.optString("deviceId")?.takeIf { it.isNotBlank() }

            val problems = mutableListOf<String>()
            if (payload == null) problems += "original_payload_invalid"
            if (operation.operationId.isBlank()) problems += "operation_id_missing"
            if (payload != null && payload.optString("operationId") != operation.operationId) problems += "payload_operation_id_mismatch"
            if (originDevice.isNullOrBlank()) problems += "origin_device_identity_unavailable"
            if (payload != null && originDevice != null && payload.optString("deviceId") != originDevice) problems += "payload_device_mismatch"
            if (originDevice != null && originDevice != currentDeviceId) problems += "origin_device_not_current"

            if (problems.isNotEmpty()) {
                // Ohne verwertbare Geräteidentität/Originaldaten ist kein
                // Upload möglich -> separater verschlüsselter Manuell-Export.
                store.recordQuarantineAttempt(
                    operation.operationId,
                    "manual_export_required",
                    now,
                    problems.first()
                )
                manualExportRequired++
                return@forEach
            }
            val originDeviceId = originDevice!!

            val originalStatus = operation.originalStatus?.takeIf { it.isNotBlank() }
                ?: if (operation.status == "confirmed") "confirmed" else operation.status
            if (originalStatus !in setOf("pending", "conflict", "rejected", "confirmed")) {
                store.recordQuarantineAttempt(operation.operationId, "manual_export_required", now, "unsupported_original_status")
                manualExportRequired++
                return@forEach
            }

            val payloadObject = payload!!
            val expectedSha256 = expectedPayloadSha256(payloadObject)
            valid += operation to buildRecord(operation, payloadObject, originDeviceId, originalStatus, expectedSha256)
        }

        if (valid.isEmpty()) {
            return QuarantineOutcome(idle = false, manualExportRequired = manualExportRequired)
        }

        val batches = partition(valid, now, store)
        manualExportRequired += batches.manualExportRequired

        var attempted = 0
        var stored = 0
        var conflicts = 0
        var confirmed = 0

        for (batch in batches.ready) {
            attempted += batch.size

            // 1) Senden. Jede Exception (auch nach Server-Commit) bleibt ein Retry.
            val response = try {
                transport.upload(JSONArray().apply { batch.forEach { put(it.second) } })
            } catch (error: Exception) {
                val apiError = error as? TimeTrackingApi.ApiException
                val httpStatus = apiError?.httpStatus
                val errorCode = apiError?.errorCode ?: "quarantine_upload_failed"
                when {
                    httpStatus == 401 || httpStatus == 403 -> {
                        // Kein Zugriff/keine Freigabe: Daten sind lokal zu schützen
                        // und über den manuellen Export zu sichern.
                        batch.forEach { (operation, _) ->
                            store.recordQuarantineAttempt(operation.operationId, "manual_export_required", now, errorCode)
                        }
                        manualExportRequired += batch.size
                    }
                    else -> {
                        // 400/413/IO/Timeout: wiederholen, NICHT erfolgreich markieren.
                        batch.forEach { (operation, _) -> store.recordQuarantineRetry(operation.operationId, errorCode, now) }
                    }
                }
                return QuarantineOutcome(
                    attempted = attempted,
                    retryRequested = true,
                    manualExportRequired = manualExportRequired
                )
            }

            // 2) Antwort strikt parsen (leer/beschädigt -> Retry, keine Markierung).
            val receipts = response.optJSONArray("receipts")
            if (receipts == null) {
                batch.forEach { (operation, _) -> store.recordQuarantineRetry(operation.operationId, "upload_response_invalid", now) }
                return QuarantineOutcome(attempted = attempted, retryRequested = true, manualExportRequired = manualExportRequired)
            }

            // 3) ALLE Receipts des Batches prüfen, bevor EINE Markierung erfolgt.
            val validation = validateBatch(batch, receipts, currentDeviceId)
            when (validation) {
                is BatchValidation.Rejected -> {
                    batch.forEach { (operation, _) ->
                        store.recordQuarantineRetry(operation.operationId, validation.reason, now)
                    }
                    return QuarantineOutcome(
                        attempted = attempted,
                        retryRequested = true,
                        manualExportRequired = manualExportRequired
                    )
                }
                is BatchValidation.Accepted -> {
                    // 4) Erst jetzt anwenden - alle im Batch validiert.
                    for (item in validation.items) {
                        when (item.receipt.optString("storageStatus")) {
                            "quarantined" -> {
                                store.recordQuarantineReceipt(item.operation.operationId, "centrally_backed_up", now, null, item.receipt.toString())
                                stored++
                            }
                            "integrity_conflict" -> {
                                val note = item.receipt.optString("note").ifBlank {
                                    "Server hat für dieselbe Operation-ID abweichenden Originalinhalt erkannt; normale Buchung gestoppt."
                                }
                                store.recordQuarantineConflict(item.operation.operationId, note, now, item.receipt.toString())
                                conflicts++
                            }
                            "already_server_confirmed" -> {
                                store.recordServerConfirmedFromQuarantine(
                                    item.operation.operationId,
                                    item.eventId,
                                    item.receipt.toString(),
                                    now,
                                    item.receipt.toString()
                                )
                                confirmed++
                            }
                        }
                    }
                }
            }
        }

        store.removeConfirmedWithReceipt()
        return QuarantineOutcome(
            attempted = attempted,
            centrallyStored = stored,
            integrityConflicts = conflicts,
            serverConfirmed = confirmed,
            manualExportRequired = manualExportRequired
        )
    }

    /** Erfolgreich geprüfter Receipt samt der daraus folgenden Aktion. */
    private data class AppliedReceipt(
        val operation: PendingOperation,
        val receipt: JSONObject,
        val eventId: String
    )

    private sealed interface BatchValidation {
        data class Accepted(val items: List<AppliedReceipt>) : BatchValidation
        data class Rejected(val reason: String) : BatchValidation
    }

    /**
     * Prüft alle Receipts des Batches gegen die gesendeten Records.
     *
     * Verbindliche Prüfungen pro Receipt:
     * - operationId existiert im gesendeten Batch und ist kein Duplikat,
     * - deviceId == aktuelle Geräteidentität (und ursprüngliche Herkunft),
     * - sha256 ist syntaktisch gültig und entspricht der erwarteten Payload-Prüfsumme,
     * - storageStatus ist ausdrücklich bekannt/zulässig,
     * - quarantined/integrity_conflict tragen eine gültige Quarantäne-ID,
     * - already_server_confirmed trägt eventId UND timeTrackingStatus=accepted.
     *
     * Ein einziger ungültiger Receipt lehnt den ganzen Batch ab (kein Teil-Erfolg).
     */
    private fun validateBatch(
        batch: List<Pair<PendingOperation, JSONObject>>,
        receipts: JSONArray,
        currentDeviceId: String
    ): BatchValidation {
        if (receipts.length() != batch.size) {
            return BatchValidation.Rejected("receipt_count_mismatch")
        }

        val byOperationId = batch.associateBy { it.first.operationId }
        val applied = mutableListOf<AppliedReceipt>()
        val seen = mutableSetOf<String>()

        for (index in 0 until receipts.length()) {
            val receipt = receipts.optJSONObject(index)
                ?: return BatchValidation.Rejected("receipt_not_object")

            val operationId = receipt.optString("operationId")
            if (operationId.isBlank()) return BatchValidation.Rejected("receipt_operation_id_missing")
            if (!seen.add(operationId)) return BatchValidation.Rejected("duplicate_receipt_operation_id")

            val pair = byOperationId[operationId] ?: return BatchValidation.Rejected("receipt_for_unknown_operation")
            val operation = pair.first
            val record = pair.second
            val expectedSha256 = record.optString("sha256")

            // Geräteidentität: Receipt muss zum gesendeten Gerät und zur ursprünglichen Herkunft passen.
            val receiptDevice = receipt.optString("deviceId")
            if (receiptDevice != currentDeviceId) return BatchValidation.Rejected("receipt_device_mismatch")
            val originDevice = operation.deviceId?.takeIf { it.isNotBlank() }
                ?: runCatching { JSONObject(operation.payloadJson) }.getOrNull()?.optString("deviceId")?.takeIf { it.isNotBlank() }
            if (originDevice == null || receiptDevice != originDevice) return BatchValidation.Rejected("receipt_origin_device_mismatch")

            // SHA-256: syntaktisch und inhaltlich (gegen die gesendete Prüfsumme).
            val receiptSha256 = receipt.optString("sha256")
            if (!HEX_64.matches(receiptSha256)) return BatchValidation.Rejected("receipt_sha256_malformed")
            if (receiptSha256 != expectedSha256) return BatchValidation.Rejected("receipt_sha256_mismatch")

            // Status ausdrücklich bekannt und zulässig.
            val storageStatus = receipt.optString("storageStatus")
            if (storageStatus !in ALLOWED_STORAGE_STATUSES) return BatchValidation.Rejected("receipt_unknown_status")

            val quarantineId = receipt.optString("quarantineId")
            when (storageStatus) {
                "quarantined" -> if (quarantineId.isBlank()) return BatchValidation.Rejected("receipt_missing_quarantine_id")
                "integrity_conflict" -> if (quarantineId.isBlank()) return BatchValidation.Rejected("receipt_missing_quarantine_id")
                "already_server_confirmed" -> {
                    val eventId = receipt.optString("eventId")
                    if (eventId.isBlank()) return BatchValidation.Rejected("receipt_missing_event_id")
                    if (receipt.optString("timeTrackingStatus") != "accepted") {
                        return BatchValidation.Rejected("receipt_time_tracking_not_accepted")
                    }
                }
            }

            val eventId = if (storageStatus == "already_server_confirmed") receipt.optString("eventId") else ""
            applied += AppliedReceipt(operation, receipt, eventId)
        }

        return BatchValidation.Accepted(applied)
    }

    private fun buildRecord(
        operation: PendingOperation,
        payload: JSONObject,
        originDevice: String,
        originalStatus: String,
        expectedSha256: String
    ): JSONObject {
        val response = operation.serverResponse?.let { raw ->
            runCatching { JSONObject(raw) }.getOrElse { raw }
        } ?: JSONObject.NULL
        val notes = JSONObject()
            .put("resolvedAt", operation.resolvedAt ?: JSONObject.NULL)
            .put("resolvedBy", operation.resolvedBy ?: JSONObject.NULL)
            .put("resolutionNote", operation.resolutionNote ?: JSONObject.NULL)
        return JSONObject()
            .put("operationId", operation.operationId)
            .put("deviceId", originDevice)
            .put("sequenceNo", operation.sequenceNo)
            .put("payload", payload)
            // Prüfsumme des Payloads: der Server gleicht sie gegen den Inhalt ab
            // und meldet sie im Receipt zurück (Integritätsprüfung).
            .put("sha256", expectedSha256)
            .put("status", if (originalStatus == "confirmed") "conflict" else originalStatus)
            .put("serverStatus", operation.serverStatus)
            .put("errorCode", operation.errorCode ?: JSONObject.NULL)
            .put("conflictReason", operation.conflictReason ?: JSONObject.NULL)
            .put("serverResponse", response)
            .put("receiptInfo", JSONObject()
                .put("receiptId", operation.receiptId ?: JSONObject.NULL)
                .put("serverStatus", operation.serverStatus))
            .put("verificationNotes", notes)
            .put("createdAt", operation.createdAt)
            .put("lastAttemptAt", operation.lastAttemptAt ?: JSONObject.NULL)
    }

    private data class RecordBatch(
        val ready: List<List<Pair<PendingOperation, JSONObject>>>,
        val manualExportRequired: Int
    )

    private suspend fun partition(
        operations: List<Pair<PendingOperation, JSONObject>>,
        now: Long,
        store: QueueStore
    ): RecordBatch {
        val batches = mutableListOf<List<Pair<PendingOperation, JSONObject>>>()
        var manualExportRequired = 0
        var current = mutableListOf<Pair<PendingOperation, JSONObject>>()

        fun encodedSize(rows: List<Pair<PendingOperation, JSONObject>>): Int =
            JSONObject().put("records", JSONArray().apply { rows.forEach { put(it.second) } })
                .toString().toByteArray(StandardCharsets.UTF_8).size

        for (item in operations) {
            val proposed = current + item
            if (current.isNotEmpty() &&
                (proposed.size > MAX_RECORDS_PER_BATCH || encodedSize(proposed) > MAX_BATCH_BYTES)
            ) {
                batches += current.toList()
                current = mutableListOf()
            }
            if (encodedSize(current + item) > MAX_BATCH_BYTES) {
                // Ein einzelner Datensatz passt nicht in eine HTTP-Anfrage:
                // lokal halten und über den separaten Manuell-Export sichern.
                store.recordQuarantineAttempt(
                    item.first.operationId,
                    "manual_export_required",
                    now,
                    "quarantine_record_too_large"
                )
                manualExportRequired++
                continue
            }
            current += item
        }
        if (current.isNotEmpty()) batches += current.toList()
        return RecordBatch(batches, manualExportRequired)
    }
}