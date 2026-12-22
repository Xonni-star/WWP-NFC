package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.wachtwerk.timetracking.api.TimeTrackingApi
import org.json.JSONArray
import org.json.JSONObject

class SyncWorker(appContext: Context, params: WorkerParameters) : CoroutineWorker(appContext, params) {
    override suspend fun doWork(): Result {
        val dao = OfflineDatabase.get(applicationContext).pendingOperations()
        val cutoff = System.currentTimeMillis() - 7L * 24 * 60 * 60 * 1000
        dao.deleteOldConflicts(cutoff)
        dao.deleteOldRejected(cutoff)
        val pending = dao.pending()
        if (pending.isEmpty()) {
            dao.deleteConfirmed()
            return Result.success()
        }

        val operations = JSONArray()
        val payloadById = mutableMapOf<String, PendingOperation>()
        pending.forEach { operation ->
            payloadById[operation.operationId] = operation
            operations.put(JSONObject(operation.payloadJson))
        }

        return try {
            val response = TimeTrackingApi(applicationContext).syncTerminalBatch(operations)
            val results = response.optJSONArray("results") ?: JSONArray()
            val handled = mutableSetOf<String>()
            var shouldRetry = results.length() == 0

            for (index in 0 until results.length()) {
                val item = results.optJSONObject(index) ?: continue
                val operationId = item.optString("operationId")
                val operation = payloadById[operationId] ?: continue
                handled += operationId
                val status = item.optString("status")
                val httpStatus = item.optInt("httpStatus", 500)
                val accepted = httpStatus in 200..299 && (status == "accepted" || item.optBoolean("duplicate"))

                if (accepted) {
                    // Das Server-Receipt ist der Nachweis: erst als bestaetigt
                    // markieren (mit Receipt-ID), dann aufraeumen. Eine lokale
                    // Buchung gilt nie ohne Serverantwort als bestaetigt.
                    dao.update(
                        operation.copy(
                            status = "confirmed",
                            serverStatus = "accepted",
                            receiptId = item.optString("eventId").ifBlank { operation.receiptId },
                            serverResponse = item.toString(),
                            lastAttemptAt = System.currentTimeMillis()
                        )
                    )
                } else {
                    // Only transient server errors are retried. Deterministic
                    // rejections (no shift, invalid state, no location, ...)
                    // would otherwise sit in the queue forever and keep the
                    // terminal at "Sync: N wartend".
                    val retryable = httpStatus == 408 || httpStatus == 429 || httpStatus >= 500
                    val code = item.optString("code").ifBlank {
                        item.optString("errorCode").ifBlank { if (retryable) "server_error" else "sync_rejected" }
                    }
                    if (retryable) {
                        dao.update(
                            operation.copy(
                                status = "pending",
                                lastAttemptAt = System.currentTimeMillis(),
                                errorCode = code,
                                deviceStatus = "device_bound",
                                serverStatus = "pending",
                                receiptId = item.optString("eventId").ifBlank { null }
                            )
                        )
                        shouldRetry = true
                    } else {
                        // Keep the rejection auditable: payload, error code and
                        // server answer stay on the device (pruned after 7 days).
                        SyncQueue.recordLastError(item.optString("error").ifBlank { code })
                        dao.reject(operationId, code, item.toString())
                    }
                }
            }

            // A missing result must not be treated as success; retry the batch.
            if (handled.size != payloadById.size) shouldRetry = true
            dao.deleteConfirmed()
            if (shouldRetry) Result.retry() else Result.success()
        } catch (error: Exception) {
            // Gesperrtes/widerrufenes Geraet: nicht wie ein Netzfehler behandeln.
            // Die Warteschlange bleibt erhalten (nichts wird geloescht), die
            // Buchungen werden zur Pruefung zurueckgehalten.
            val httpStatus = (error as? TimeTrackingApi.ApiException)?.httpStatus
            if (httpStatus == 401 || httpStatus == 403) {
                SyncQueue.recordLastError("Gerät nicht freigegeben: Buchungen zur Prüfung zurückgehalten")
                pending.forEach { operation ->
                    if (operation.status == "pending") {
                        dao.update(operation.copy(status = "conflict", serverStatus = "device_rejected",
                            errorCode = "device_not_authorized", lastAttemptAt = System.currentTimeMillis()))
                    }
                }
                return Result.failure()
            }
            Result.retry()
        }
    }
}
