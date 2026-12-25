package com.wachtwerk.timetracking.offline

/**
 * Eine Zeile einer Server-Antwort auf den Sync-Batch.
 *
 * Der Worker parst die JSON-Antwort und übergibt diese reinen Werte an
 * [SyncBatchProcessor]. So getrennt JSON-Parsing und Buchungsentscheidung
 * bleiben, kann die kritische Idempotenz-Logik ohne Android, Room oder
 * OkHttp unit-getestet werden.
 */
data class SyncResultItem(
    val operationId: String,
    val status: String?,
    val httpStatus: Int,
    val eventId: String?,
    val error: String?,
    val code: String?,
    val errorCode: String?,
    val duplicate: Boolean,
    val raw: String
)

data class SyncRejectedOperation(
    val operation: PendingOperation,
    val code: String?,
    val serverResponse: String
)

/**
 * Ergebnis der Batch-Bewertung. Der Worker wendet die Listen auf die Datenbank
 * an; die Entscheidung selbst ist frei von Seiteneffekten.
 *
 * Invarianten (Abnahmekriterium P3.3):
 * - Erfolgreich bestätigte Operationen werden nur nach erkanntem Serverreceipt
 *   als `confirmed` markiert.
 * - Ein erneuter Versuch nach einem Abbruch erzeugt keine zweite Buchung:
 *   die Operation-ID bleibt die Primärschlüssel-Identität, der Server erkennt
 *   dieselbe ID als Duplicate und meldet `duplicate=true`.
 * - Deterministische Ablehnungen (z. B. 400/422) werden als `rejected` archiviert,
 *   nicht stillgelöscht und nicht endlos erneut gesendet.
 * - Der Device-Status 401/403 bedeutet „nicht freigegeben": alle betroffenen
 *   Operationen werden als Konflikt zurückgehalten, nicht als erfolgreich und
 *   nicht erneut gesendet.
 */
data class SyncBatchPlan(
    val confirmed: List<PendingOperation>,
    val retry: List<PendingOperation>,
    val rejected: List<SyncRejectedOperation>,
    val deviceBlocked: List<PendingOperation>,
    val lastError: String?,
    val shouldRetry: Boolean,
    val deviceNotAuthorized: Boolean
)

class SyncBatchProcessor {

    fun plan(
        pending: List<PendingOperation>,
        results: List<SyncResultItem>,
        now: Long = System.currentTimeMillis()
    ): SyncBatchPlan {
        if (pending.isEmpty()) {
            return SyncBatchPlan(emptyList(), emptyList(), emptyList(), emptyList(), null, false, false)
        }
        // Ohne jede Ergebniszeile ist nichts bestätigt: die Batch wird erneut
        // gesendet, solange die lokalen Operationen unverändert in der Queue
        // liegen. Ein leerer Response ist kein Erfolg.
        if (results.isEmpty()) {
            return SyncBatchPlan(emptyList(), emptyList(), emptyList(), emptyList(), null, true, false)
        }

        val byId = pending.associateBy { it.operationId }
        val confirmed = mutableListOf<PendingOperation>()
        val retry = mutableListOf<PendingOperation>()
        val rejected = mutableListOf<SyncRejectedOperation>()
        val deviceBlocked = mutableListOf<PendingOperation>()
        var lastError: String? = null
        var deviceNotAuthorized = false

        for (item in results) {
            val operation = byId[item.operationId] ?: continue
            val accepted = item.httpStatus in 200..299 && (item.status == "accepted" || item.duplicate)
            if (accepted) {
                confirmed += operation.copy(
                    status = "confirmed",
                    serverStatus = "accepted",
                    receiptId = item.eventId?.takeIf { it.isNotBlank() } ?: operation.receiptId,
                    serverResponse = item.raw,
                    lastAttemptAt = now
                )
                continue
            }

            if (item.httpStatus == 401 || item.httpStatus == 403) {
                // Gerät gesperrt/widerrufen oder nicht mehr freigegeben:
                // nicht wie ein transienter Netzfehler behandeln. Die Buchung
                // bleibt als Konflikt erhalten und die Synchronisierung stoppt.
                deviceNotAuthorized = true
                deviceBlocked += operation.copy(
                    status = "conflict",
                    serverStatus = "device_rejected",
                    errorCode = "device_not_authorized",
                    lastAttemptAt = now
                )
                continue
            }

            val retryable = item.httpStatus == 408 || item.httpStatus == 429 || item.httpStatus >= 500
            val code = item.code?.takeIf { it.isNotBlank() }
                ?: item.errorCode?.takeIf { it.isNotBlank() }
                ?: if (retryable) "server_error" else "sync_rejected"

            if (retryable) {
                // Der Server hat die Operation nicht bestätigt. Der Eintrag
                // bleibt pending; der nächste Versuch verwendet dieselbe
                // Operation-ID und wird damit idempotent erkannt.
                retry += operation.copy(
                    status = "pending",
                    lastAttemptAt = now,
                    errorCode = code,
                    deviceStatus = "device_bound",
                    serverStatus = "pending",
                    receiptId = item.eventId?.takeIf { it.isNotBlank() }
                )
            } else {
                // Deterministische Ablehnung: auditierbar speichern, nicht
                // loeschen und nicht erneut senden.
                lastError = item.error?.takeIf { it.isNotBlank() } ?: code
                rejected += SyncRejectedOperation(operation, code, item.raw)
            }
        }

        val handled = results.map { it.operationId }.toSet().intersect(byId.keys)
        // Fehlende Ergebniszeilen ODER noch offene Retry-Versuche bedeuten:
        // der Batch ist nicht vollständig abgeschlossen. Ein leerer Response
        // oder eine fehlende Zeile wird nie als Erfolg gewertet.
        val shouldRetry = !deviceNotAuthorized && (handled != byId.keys || retry.isNotEmpty())

        return SyncBatchPlan(
            confirmed = confirmed,
            retry = retry,
            rejected = rejected,
            deviceBlocked = deviceBlocked,
            lastError = lastError,
            shouldRetry = shouldRetry,
            deviceNotAuthorized = deviceNotAuthorized
        )
    }
}