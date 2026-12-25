package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.wachtwerk.timetracking.api.TimeTrackingApi
import org.json.JSONArray
import org.json.JSONObject

class SyncWorker(
    appContext: Context,
    params: WorkerParameters,
    private val transport: SyncBatchTransport
) : CoroutineWorker(appContext, params) {

    /**
     * Produktionskonstruktor: unveränderter Pfad mit [DefaultSyncBatchTransport]
     * ([TimeTrackingApi]). WorkManager instanziiert über diese Signatur.
     */
    constructor(appContext: Context, params: WorkerParameters) :
        this(appContext, params, DefaultSyncBatchTransport(appContext))

    // JSON-Antwort -> reine Werte. Die Entscheidung (Bestätigung, Retry,
    // Ablehnung, Gerätesperre) liegt in SyncBatchProcessor und ist ohne
    // Android/Room/OkHttp unit-testbar.
    private fun parseResults(response: JSONObject): List<SyncResultItem> {
        val array = response.optJSONArray("results") ?: return emptyList()
        val items = mutableListOf<SyncResultItem>()
        for (index in 0 until array.length()) {
            val item = array.optJSONObject(index) ?: continue
            items += SyncResultItem(
                operationId = item.optString("operationId"),
                status = item.optString("status").ifBlank { null },
                httpStatus = item.optInt("httpStatus", 500),
                eventId = item.optString("eventId").ifBlank { null },
                error = item.optString("error").ifBlank { null },
                code = item.optString("code").ifBlank { null },
                errorCode = item.optString("errorCode").ifBlank { null },
                duplicate = item.optBoolean("duplicate", false),
                raw = item.toString()
            )
        }
        return items
    }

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
        pending.forEach { operation ->
            operations.put(JSONObject(operation.payloadJson))
        }

        return try {
            val response = transport.sync(operations)
            val plan = SyncBatchProcessor().plan(
                pending = pending,
                results = parseResults(response),
                now = System.currentTimeMillis()
            )

            // Erst nach der Serverantwort ändern: confirmed nur mit Receipt,
            // retry bleibt pending, rejected wird archiviert, deviceBlocked wird
            // als Konflikt zurückgehalten. Keine Operation wird still gelöscht.
            plan.confirmed.forEach { dao.update(it) }
            plan.retry.forEach { dao.update(it) }
            plan.rejected.forEach { dao.reject(it.operation.operationId, it.code, it.serverResponse) }
            plan.deviceBlocked.forEach { dao.update(it) }
            plan.lastError?.let { SyncQueue.recordLastError(it) }
            dao.deleteConfirmed()

            when {
                plan.deviceNotAuthorized -> Result.failure()
                plan.shouldRetry -> Result.retry()
                else -> Result.success()
            }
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
