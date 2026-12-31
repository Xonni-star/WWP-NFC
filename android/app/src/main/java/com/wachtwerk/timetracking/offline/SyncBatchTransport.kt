package com.wachtwerk.timetracking.offline

import android.content.Context
import com.wachtwerk.timetracking.api.TimeTrackingApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * Transport-Schicht für den Sync-Batch.
 *
 * [SyncWorker] kennt nur diese Schnittstelle und nicht mehr direkt
 * [TimeTrackingApi]. Dadurch lässt sich der Worker in Instrumentation-Tests
 * mit einem Fake transportieren (echte Room-Datenbank, echte Warteschlange,
 * echter WorkManager-Lauf) ohne Netzwerk, ohne Produktionsdaten und ohne die
 * Produktionskonfiguration zu verändern.
 *
 * Der Produktionspfad bleibt unverändert: [DefaultSyncBatchTransport] ruft
 * [TimeTrackingApi.syncTerminalBatch] über die abbrechbare suspendierte
 * Schnittstelle (OkHttp/HTTPS, Timeouts, Cancellation) auf.
 */
interface SyncBatchTransport {
    /**
     * Sendet eine Batch-Operationenliste an den Server und gibt die
     * JSON-Antwort zurück. Bei Netzwerkfehlern/Timeouts soll eine Exception
     * geworfen werden (der Worker wiederholt dann).
     */
    suspend fun sync(operations: JSONArray): JSONObject
}

/** Produktions-Transport: die suspendierte [TimeTrackingApi] mit Timeouts und Cancellation. */
class DefaultSyncBatchTransport(private val context: Context) : SyncBatchTransport {
    private val api = TimeTrackingApi(context)

    override suspend fun sync(operations: JSONArray): JSONObject =
        api.syncTerminalBatch(operations)
}