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
        dao.deleteOldConflicts(System.currentTimeMillis() - 7L * 24 * 60 * 60 * 1000)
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
                    // The server receipt is the confirmation; do not keep a
                    // growing trail of confirmed operations on the device.
                    dao.delete(operationId)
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
                        SyncQueue.recordLastError(item.optString("error").ifBlank { code })
                        dao.delete(operationId)
                    }
                }
            }

            // A missing result must not be treated as success; retry the batch.
            if (handled.size != payloadById.size) shouldRetry = true
            dao.deleteConfirmed()
            if (shouldRetry) Result.retry() else Result.success()
        } catch (_: Exception) {
            Result.retry()
        }
    }
}
