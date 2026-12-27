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
    suspend fun all(): List<PendingOperation>
    suspend fun get(operationId: String): PendingOperation?
    suspend fun save(operation: PendingOperation)
    suspend fun reject(operationId: String, errorCode: String?, serverResponse: String?, conflictReason: String?, now: Long)
    suspend fun insertIgnore(operation: PendingOperation): Boolean
    suspend fun removeConfirmedWithReceipt()
    suspend fun exists(operationId: String): Int
}

class RoomQueueStore(private val dao: PendingOperationDao) : QueueStore {
    override suspend fun pending(): List<PendingOperation> = dao.pending()
    override suspend fun open(): List<PendingOperation> = dao.open()
    override suspend fun unresolved(): List<PendingOperation> = dao.unresolved()
    override suspend fun all(): List<PendingOperation> = dao.all()
    override suspend fun get(operationId: String): PendingOperation? = dao.get(operationId)
    override suspend fun save(operation: PendingOperation) = dao.update(operation)
    override suspend fun reject(operationId: String, errorCode: String?, serverResponse: String?, conflictReason: String?, now: Long) =
        dao.reject(operationId, errorCode, serverResponse, conflictReason, now)
    override suspend fun insertIgnore(operation: PendingOperation): Boolean = dao.insertIgnore(operation) != -1L
    override suspend fun removeConfirmedWithReceipt() = dao.deleteConfirmed()
    override suspend fun exists(operationId: String): Int = dao.exists(operationId)
}

/**
 * Aufbewahrungsregeln der Warteschlange - bewusst ohne Zeitbezug.
 * Es gibt KEINE zeitbasierte Löschung von pending/conflict/rejected.
 */
object OfflineRetention {
    val PROTECTED_STATUSES = setOf("pending", "conflict", "rejected")

    /** Darf diese Zeile aus der Warteschlange entfernt werden? Nur bestätigt MIT Receipt. */
    fun isRemovable(status: String, serverStatus: String, receiptId: String?): Boolean =
        status == "confirmed" && serverStatus == "accepted" && !receiptId.isNullOrBlank()

    /** Wird diese Zeile jemals automatisch an den Server gesendet? */
    fun isAutoTransmittable(status: String): Boolean = status == "pending"
}

/** Ergebnis einer Einreihung in die Offline-Warteschlange. */
sealed class EnqueueResult {
    data class Stored(val storageWarning: String? = null) : EnqueueResult()
    data class Duplicate(val storageWarning: String? = null) : EnqueueResult()
    data class StorageCritical(val message: String) : EnqueueResult()
    data class Failed(val message: String) : EnqueueResult()
}
