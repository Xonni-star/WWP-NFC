package com.wachtwerk.timetracking.offline

/**
 * Abstraktion der lokalen Warteschlange für den Synchronisationsablauf.
 *
 * Die Produktionsimplementierung [RoomQueueStore] nutzt unverändert Room/DAO.
 * Tests verwenden eine In-Memory-Implementierung mit identischer Semantik -
 * inklusive der Regel, dass nur bestätigte Buchungen MIT Receipt entfernt werden.
 */
interface QueueStore {
    suspend fun pending(): List<PendingOperation>
    suspend fun open(): List<PendingOperation>
    suspend fun unresolved(): List<PendingOperation>

    /**
     * Kandidaten für den separaten Quarantäne-Upload (P1.1).
     *
     * Genau die Menge, die [QuarantineSyncEngine] senden darf:
     * - lokal erzeugte, nicht bestätigte Operationen (pending/conflict/rejected)
     *   und bestätigte Buchungen OHNE gültigen Receipt,
     * - plus Einträge mit backupStatus = server_confirmed (idempotente
     *   Re-Validierung: der Server bestätigt über die Operation-ID),
     * - ausgeschlossen: restored_quarantine (Ersatzgerät, manuell),
     *   manual_export_required (keine kryptografische Identität) und Zeilen
     *   mit bereits erfolgreicher zentraler Sicherung.
     */
    suspend fun quarantineCandidates(): List<PendingOperation>

    suspend fun all(): List<PendingOperation>
    suspend fun get(operationId: String): PendingOperation?
    suspend fun save(operation: PendingOperation)
    suspend fun reject(operationId: String, errorCode: String?, serverResponse: String?, conflictReason: String?, now: Long)
    suspend fun insertIgnore(operation: PendingOperation): Boolean
    suspend fun insertIgnoreAll(operations: List<PendingOperation>): List<Long>

    /**
     * Merkt die serverseitige Quarantänespeicherung. Der normale Buchungsstatus
     * und receiptId bleiben unverändert.
     */
    suspend fun recordQuarantineReceipt(operationId: String, backupStatus: String, now: Long, errorCode: String?, receiptJson: String): Int

    /** Server hat abweichenden Inhalt für dieselbe Operation-ID erkannt. */
    suspend fun recordQuarantineConflict(operationId: String, reason: String, now: Long, receiptJson: String): Int

    /**
     * Server hat die Operation bereits regulär bestätigt. Nur Metadaten werden
     * ergänzt (status, receiptId und operationId bleiben unverändert).
     */
    suspend fun recordServerConfirmedFromQuarantine(operationId: String, eventId: String, serverResponse: String, now: Long, receiptJson: String): Int

    /** Antwort unbrauchbar/Receipt fehlt: Retry markieren, kein Erfolg. */
    suspend fun recordQuarantineRetry(operationId: String, errorCode: String?, now: Long): Int

    suspend fun recordQuarantineAttempt(operationId: String, backupStatus: String, now: Long, errorCode: String?): Int
    suspend fun removeConfirmedWithReceipt()
    suspend fun exists(operationId: String): Int
}

class RoomQueueStore(private val dao: PendingOperationDao) : QueueStore {
    override suspend fun pending(): List<PendingOperation> = dao.pending()
    override suspend fun open(): List<PendingOperation> = dao.open()
    override suspend fun unresolved(): List<PendingOperation> = dao.unresolved()
    override suspend fun quarantineCandidates(): List<PendingOperation> = dao.quarantineCandidates()
    override suspend fun all(): List<PendingOperation> = dao.all()
    override suspend fun get(operationId: String): PendingOperation? = dao.get(operationId)
    override suspend fun save(operation: PendingOperation) = dao.update(operation)
    override suspend fun reject(operationId: String, errorCode: String?, serverResponse: String?, conflictReason: String?, now: Long) =
        dao.reject(operationId, errorCode, serverResponse, conflictReason, now)
    override suspend fun insertIgnore(operation: PendingOperation): Boolean = dao.insertIgnore(operation) != -1L
    override suspend fun insertIgnoreAll(operations: List<PendingOperation>): List<Long> = dao.insertIgnoreAll(operations)
    override suspend fun recordQuarantineReceipt(operationId: String, backupStatus: String, now: Long, errorCode: String?, receiptJson: String) =
        dao.recordQuarantineReceipt(operationId, backupStatus, now, errorCode, receiptJson)
    override suspend fun recordQuarantineConflict(operationId: String, reason: String, now: Long, receiptJson: String) =
        dao.recordQuarantineConflict(operationId, reason, now, receiptJson)
    override suspend fun recordServerConfirmedFromQuarantine(operationId: String, eventId: String, serverResponse: String, now: Long, receiptJson: String) =
        dao.recordServerConfirmedFromQuarantine(operationId, eventId, serverResponse, now, receiptJson)
    override suspend fun recordQuarantineRetry(operationId: String, errorCode: String?, now: Long) =
        dao.recordQuarantineRetry(operationId, errorCode, now)
    override suspend fun recordQuarantineAttempt(operationId: String, backupStatus: String, now: Long, errorCode: String?) =
        dao.recordQuarantineAttempt(operationId, backupStatus, now, errorCode)
    override suspend fun removeConfirmedWithReceipt() = dao.deleteConfirmed()
    override suspend fun exists(operationId: String): Int = dao.exists(operationId)
}

/**
 * Aufbewahrungsregeln der Warteschlange - bewusst ohne Zeitbezug.
 * Es gibt KEINE zeitbasierte Löschung von pending/conflict/rejected.
 */
object OfflineRetention {
    val PROTECTED_STATUSES = setOf("pending", "conflict", "rejected", "restored_quarantine")

    /** Darf diese Zeile aus der Warteschlange entfernt werden? Nur bestätigt MIT Receipt. */
    fun isRemovable(status: String, serverStatus: String, receiptId: String?): Boolean =
        status == "confirmed" && serverStatus == "accepted" && !receiptId.isNullOrBlank()

    /** Wird diese Zeile jemals automatisch an den Server gesendet? */
    fun isAutoTransmittable(status: String): Boolean = status == "pending"

    /**
     * Wiederhergestellte Zeilen bleiben auch dann manuell, wenn ihr ursprünglicher
     * Status "pending" war: restoredAt ist der autoritative Marker (der DAO
     * schließt sie über restoredAt IS NULL aus dem automatischen Sync aus).
     */
    fun isAutoTransmittable(status: String, restoredAt: Long?): Boolean =
        status == "pending" && restoredAt == null

    /** Ist diese Zeile eine aus einem Export wiederhergestellte Prüfdaten? */
    fun isRestoredImport(operation: PendingOperation): Boolean = operation.restoredAt != null
}

/** Ergebnis einer Einreihung in die Offline-Warteschlange. */
sealed class EnqueueResult {
    data class Stored(val storageWarning: String? = null) : EnqueueResult()
    data class Duplicate(val storageWarning: String? = null) : EnqueueResult()
    data class StorageCritical(val message: String) : EnqueueResult()
    data class Failed(val message: String) : EnqueueResult()
}