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
        val dao = OfflineDatabase.get(context).pendingOperations()
        // Monotonic sequence so the server can detect out-of-order batches
        // and so the queue keeps the order in which the badges were scanned.
        val sequenceNo = (dao.maxSequenceNo() ?: 0L) + 1L
        dao.insert(
            PendingOperation(
                operationId = operationId,
                payloadJson = payload.toString(),
                status = "pending",
                createdAt = System.currentTimeMillis(),
                deviceStatus = "device_bound",
                serverStatus = "not_confirmed",
                sequenceNo = sequenceNo
            )
        )
    }

    suspend fun pendingCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().pendingCount()

    suspend fun conflictCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().conflictCount()

    suspend fun rejectedCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().rejectedCount()
}
