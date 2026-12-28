package com.wachtwerk.timetracking.offline

import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets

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
 * Transfers already-created queue rows to the separate server quarantine.
 *
 * This class never calls the normal booking processor and never promotes a
 * quarantine receipt to a booking receipt. Restored records are intentionally
 * not candidates: a replacement device must not sign data from another device.
 */
class QuarantineSyncEngine(private val store: QueueStore) {
    companion object {
        private const val MAX_RECORDS_PER_BATCH = 50
        private const val MAX_BATCH_BYTES = 192 * 1024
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
            if (payload == null || operation.operationId.isBlank() ||
                payload.optString("operationId") != operation.operationId ||
                originDevice.isNullOrBlank() ||
                payload.optString("deviceId") != originDevice ||
                originDevice != currentDeviceId) {
                store.recordQuarantineAttempt(
                    operation.operationId,
                    "manual_export_required",
                    now,
                    if (originDevice != currentDeviceId) "origin_device_identity_unavailable" else "original_payload_invalid"
                )
                manualExportRequired++
                return@forEach
            }

            val originalStatus = if (operation.status == "confirmed") {
                // A local confirmed label without an accepted receipt is not a
                // confirmation. Preserve the observed status for the export and
                // downgrade it to a non-sendable review conflict.
                "confirmed"
            } else {
                operation.originalStatus ?: operation.status
            }
            if (originalStatus !in setOf("pending", "conflict", "rejected", "confirmed")) {
                store.recordQuarantineAttempt(operation.operationId, "manual_export_required", now, "unsupported_original_status")
                manualExportRequired++
                return@forEach
            }
            valid += operation to buildRecord(operation, payload, originDevice, originalStatus)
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
            val records = JSONArray().apply { batch.forEach { put(it.second) } }
            val response = try {
                transport.upload(records)
            } catch (error: Exception) {
                val httpStatus = (error as? com.wachtwerk.timetracking.api.TimeTrackingApi.ApiException)?.httpStatus
                val errorCode = (error as? com.wachtwerk.timetracking.api.TimeTrackingApi.ApiException)?.errorCode
                    ?: "quarantine_upload_failed"
                if (httpStatus == 401 || httpStatus == 403 || httpStatus == 400 || httpStatus == 413) {
                    batch.forEach { (operation, _) ->
                        store.recordQuarantineAttempt(operation.operationId, "manual_export_required", now, errorCode)
                    }
                    manualExportRequired += batch.size
                    continue
                }
                batch.forEach { (operation, _) ->
                    store.recordQuarantineAttempt(operation.operationId, "upload_failed", now, errorCode)
                }
                return QuarantineOutcome(
                    attempted = attempted,
                    centrallyStored = stored,
                    integrityConflicts = conflicts,
                    serverConfirmed = confirmed,
                    retryRequested = true,
                    manualExportRequired = manualExportRequired
                )
            }

            val receipts = response.optJSONArray("receipts")
            if (receipts == null) {
                return QuarantineOutcome(
                    attempted = attempted,
                    centrallyStored = stored,
                    integrityConflicts = conflicts,
                    serverConfirmed = confirmed,
                    retryRequested = true,
                    manualExportRequired = manualExportRequired
                )
            }
            val byId = batch.associateBy { it.first.operationId }
            val seen = mutableSetOf<String>()
            for (index in 0 until receipts.length()) {
                val receipt = receipts.optJSONObject(index) ?: continue
                val operationId = receipt.optString("operationId")
                val pair = byId[operationId] ?: continue
                if (!seen.add(operationId)) continue
                val operation = pair.first
                val originDevice = receipt.optString("deviceId")
                val status = receipt.optString("storageStatus")
                val sha256 = receipt.optString("sha256")
                if (originDevice != currentDeviceId || !sha256.matches(Regex("^[0-9a-f]{64}$"))) {
                    continue
                }
                when (status) {
                    "quarantined" -> {
                        val quarantineId = receipt.optString("quarantineId")
                        if (quarantineId.isBlank()) continue
                        store.recordQuarantineReceipt(operation.operationId, "centrally_backed_up", now, null, receipt.toString())
                        stored++
                    }
                    "integrity_conflict" -> {
                        val quarantineId = receipt.optString("quarantineId")
                        if (quarantineId.isBlank()) continue
                        store.recordQuarantineConflict(
                            operation.operationId,
                            "Server hat für dieselbe Operation-ID abweichenden Originalinhalt erkannt; normale Buchung gestoppt.",
                            now,
                            receipt.toString()
                        )
                        conflicts++
                    }
                    "already_server_confirmed" -> {
                        val eventId = receipt.optString("eventId")
                        if (eventId.isBlank() || receipt.optString("timeTrackingStatus") != "accepted") continue
                        store.recordServerConfirmedFromQuarantine(
                            operation.operationId,
                            eventId,
                            receipt.toString(),
                            now,
                            receipt.toString()
                        )
                        confirmed++
                    }
                }
            }
            if (seen.size != batch.size) {
                return QuarantineOutcome(
                    attempted = attempted,
                    centrallyStored = stored,
                    integrityConflicts = conflicts,
                    serverConfirmed = confirmed,
                    retryRequested = true,
                    manualExportRequired = manualExportRequired
                )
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

    private fun buildRecord(
        operation: PendingOperation,
        payload: JSONObject,
        originDevice: String,
        originalStatus: String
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
                (proposed.size > MAX_RECORDS_PER_BATCH || encodedSize(proposed) > MAX_BATCH_BYTES)) {
                batches += current.toList()
                current = mutableListOf()
            }
            if (encodedSize(current + item) > MAX_BATCH_BYTES) {
                // This one payload cannot safely fit in an HTTP request; keep it
                // local and require the separately encrypted manual export.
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
