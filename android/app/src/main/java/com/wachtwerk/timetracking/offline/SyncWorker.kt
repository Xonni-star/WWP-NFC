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
        val pending = dao.pending()
        if (pending.isEmpty()) return Result.success()

        val operations = JSONArray()
        val payloadById = mutableMapOf<String, PendingOperation>()
        pending.forEach { operation ->
            payloadById[operation.operationId] = operation
            operations.put(JSONObject(operation.payloadJson))
        }

        return try {
            val response = TimeTrackingApi(applicationContext).syncTerminalBatch(operations)
            val results = response.optJSONArray("results") ?: JSONArray()
            var retryable = false
            for (index in 0 until results.length()) {
                val item = results.optJSONObject(index) ?: continue
                val operationId = item.optString("operationId")
                val operation = payloadById[operationId] ?: continue
                val status = item.optString("status")
                val httpStatus = item.optInt("httpStatus", 500)
                if (httpStatus in 200..299 && (status == "accepted" || item.optBoolean("duplicate"))) {
                    dao.update(
                        operation.copy(
                            status = "confirmed",
                            lastAttemptAt = System.currentTimeMillis(),
                            errorCode = null,
                            deviceStatus = "device_bound",
                            serverStatus = "accepted",
                            receiptId = item.optString("eventId").ifBlank { null }
                        )
                    )
                } else {
                    if (httpStatus >= 500) retryable = true
                    dao.update(
                        operation.copy(
                            status = "conflict",
                            lastAttemptAt = System.currentTimeMillis(),
                            errorCode = item.optString("code").ifBlank { item.optString("errorCode").ifBlank { "sync_rejected" } },
                            deviceStatus = "device_bound",
                            serverStatus = status.ifBlank { item.optString("serverStatus").ifBlank { "rejected" } },
                            receiptId = item.optString("eventId").ifBlank { null }
                        )
                    )
                }
            }
            if (retryable) Result.retry() else Result.success()
        } catch (_: Exception) {
            Result.retry()
        }
    }
}
