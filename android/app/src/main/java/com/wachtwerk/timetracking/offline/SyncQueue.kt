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
        // Dieselbe Operation darf nur EINMAL in der Warteschlange stehen - auch
        // wenn derselbe Scan erneut verarbeitet wird (Operation-ID ist stabil).
        if (dao.exists(operationId) > 0) return
        // Fortlaufende Sequenznummer, atomar in der Datenbank vergeben:
        // spaetere Buchungen koennen fruehere nie ueberholen.
        dao.insertWithNextSequence(operationId, payload.toString(), System.currentTimeMillis())
    }

    suspend fun pendingCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().pendingCount()

    suspend fun conflictCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().conflictCount()

    suspend fun rejectedCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().rejectedCount()
}
