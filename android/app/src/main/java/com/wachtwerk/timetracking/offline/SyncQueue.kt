package com.wachtwerk.timetracking.offline

import android.content.Context
import org.json.JSONObject

object SyncQueue {
    // Last rejection from the server, shown on the terminal (not persisted:
    // the queue entry itself is the source of truth).
    @Volatile
    var lastError: String? = null
        private set

    fun recordLastError(message: String?) {
        lastError = message?.takeIf { it.isNotBlank() }
    }

    suspend fun enqueue(context: Context, operationId: String, payload: JSONObject) {
        OfflineDatabase.get(context).pendingOperations().insert(
            PendingOperation(
                operationId = operationId,
                payloadJson = payload.toString(),
                status = "pending",
                createdAt = System.currentTimeMillis(),
                deviceStatus = "device_bound",
                serverStatus = "not_confirmed"
            )
        )
    }

    suspend fun pendingCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().pendingCount()

    suspend fun conflictCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().conflictCount()
}
