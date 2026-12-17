package com.wachtwerk.timetracking.offline

import android.content.Context
import org.json.JSONObject

object SyncQueue {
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

    suspend fun count(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().count()
}
