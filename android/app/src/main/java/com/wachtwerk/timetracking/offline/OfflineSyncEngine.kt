package com.wachtwerk.timetracking.offline

import com.wachtwerk.timetracking.api.TimeTrackingApi
import org.json.JSONArray
import org.json.JSONObject

/** Ergebnis eines Synchronisationslaufs. */
data class SyncOutcome(
    val idle: Boolean = false,
    val confirmed: Int = 0,
    val retried: Int = 0,
    val rejected: Int = 0,
    val blocked: Int = 0,
    val retryRequested: Boolean = false,
    val failed: Boolean = false
)

/** JSON-Antwort des Servers -> reine Werte für [SyncBatchProcessor]. */
fun parseSyncResults(response: JSONObject): List<SyncResultItem> {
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

/**
 * Synchronisiert die Offline-Warteschlange.
 *
 * Grundsatz P1 (kein stillschweigender Verlust von Arbeitszeitbuchungen):
 * - Es gibt KEINE zeitbasierte Löschung von Konflikten oder Ablehnungen.
 * - Aus der Warteschlange entfernt werden nur bestätigte Buchungen mit
 *   gültigem Serverreceipt ([QueueStore.removeConfirmedWithReceipt]).
 * - 401/403 (Gerät gesperrt/widerrufen): alle offenen Buchungen werden als
 *   `conflict` mit Grund und Serverantwort zurückgehalten; sie werden weder
 *   erneut gesendet noch gelöscht - auch nach späterer Freigabe nicht.
 * - Deterministisch abgelehnte Buchungen bleiben als `rejected` mit
 *   Originalinhalt, Fehlercode, Serverantwort und Begründung erhalten.
 * - Eine erneute Übertragung nach Korrektur ist nur manuell als NEUE Operation
 *   mit neuer Operation-ID möglich (siehe [ConflictActions.correctedRequeue]).
 */
class OfflineSyncEngine(
    private val store: QueueStore,
    private val processor: SyncBatchProcessor = SyncBatchProcessor()
) {

    suspend fun runOnce(
        transport: SyncBatchTransport,
        now: Long = System.currentTimeMillis(),
        onLastError: (String?) -> Unit = {}
    ): SyncOutcome {
        val pending = store.pending()
        if (pending.isEmpty()) {
            // Nur bestätigte Buchungen MIT Receipt werden aufgeräumt.
            store.removeConfirmedWithReceipt()
            return SyncOutcome(idle = true)
        }

        val operations = JSONArray()
        pending.forEach { operation -> operations.put(JSONObject(operation.payloadJson)) }

        return try {
            val response = transport.sync(operations)
            val plan = processor.plan(
                pending = pending,
                results = parseSyncResults(response),
                now = now
            )

            // Erst nach der Serverantwort ändern: confirmed nur mit Receipt,
            // retry bleibt pending, rejected wird archiviert, deviceBlocked wird
            // als Konflikt zurückgehalten. Keine Operation wird still gelöscht.
            plan.confirmed.forEach { store.save(it) }
            plan.retry.forEach { store.save(it) }
            plan.rejected.forEach {
                store.reject(
                    it.operation.operationId,
                    it.code,
                    it.serverResponse,
                    it.message ?: it.code ?: "Serverablehnung",
                    now
                )
            }
            plan.deviceBlocked.forEach { store.save(it) }
            plan.lastError?.let(onLastError)
            store.removeConfirmedWithReceipt()

            SyncOutcome(
                confirmed = plan.confirmed.size,
                retried = plan.retry.size,
                rejected = plan.rejected.size,
                blocked = plan.deviceBlocked.size,
                retryRequested = plan.shouldRetry && !plan.deviceNotAuthorized,
                failed = plan.deviceNotAuthorized
            )
        } catch (error: Exception) {
            // Gesperrtes/widerrufenes Gerät: nicht wie ein Netzfehler behandeln.
            // Die Warteschlange bleibt erhalten (nichts wird geloescht), die
            // Buchungen werden zur Pruefung zurueckgehalten.
            val apiError = error as? TimeTrackingApi.ApiException
            val httpStatus = apiError?.httpStatus
            if (httpStatus == 401 || httpStatus == 403) {
                val reason = deviceConflictReason(apiError)
                val message = apiError.message?.takeIf { it.isNotBlank() } ?: reason
                pending.forEach { operation ->
                    if (operation.status == "pending") {
                        store.save(
                            operation.copy(
                                status = "conflict",
                                serverStatus = "device_rejected",
                                errorCode = "device_not_authorized",
                                conflictReason = reason,
                                serverResponse = message,
                                lastAttemptAt = now
                            )
                        )
                    }
                }
                onLastError("Gerät nicht freigegeben: Buchungen zur Prüfung zurückgehalten")
                return SyncOutcome(blocked = pending.count { it.status == "pending" }, failed = true)
            }
            // Netzwerk-/Serverfehler: alles bleibt unverändert in der Warteschlange.
            SyncOutcome(retryRequested = true)
        }
    }

    companion object {
        fun deviceConflictReason(error: TimeTrackingApi.ApiException?): String = when (error?.errorCode) {
            "device_revoked" -> "device_revoked: Gerät dauerhaft widerrufen"
            "device_blocked", "device_suspended" -> "device_blocked: Gerät gesperrt"
            "device_pending", "device_approved" -> "device_not_active: Gerät noch nicht aktiv"
            else -> "device_not_authorized: HTTP ${error?.httpStatus ?: 403}"
        }
    }
}
