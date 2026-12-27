package com.wachtwerk.timetracking.offline

import android.content.Context
import android.os.StatFs
import java.io.File

enum class StorageLevel { OK, WARN, CRITICAL }

data class StorageAssessment(
    val level: StorageLevel,
    val freeBytes: Long,
    val queueBytes: Long,
    val pendingCount: Int,
    val message: String?
)

/**
 * Speicherwächter für die Offline-Warteschlange.
 *
 * Grundsatz: Volle Speicher darf nie zu stiller Löschung alter Buchungen
 * führen. Stattdessen: frühzeitig warnen (WARN), bei kritischem Stand neue
 * Buchungen ablehnen (CRITICAL) und dem Mitarbeiter klar sagen, dass nichts
 * gespeichert wurde - es gibt dann KEINE Erfolgsbestätigung.
 */
object StorageGuard {
    const val WARN_FREE_BYTES: Long = 50L * 1024 * 1024
    const val CRITICAL_FREE_BYTES: Long = 10L * 1024 * 1024
    const val MIN_ROW_BYTES: Long = 4L * 1024

    fun evaluate(freeBytes: Long, queueBytes: Long, pendingCount: Int, now: Long = 0L): StorageAssessment {
        val avg = if (pendingCount > 0) maxOf(queueBytes / pendingCount, MIN_ROW_BYTES) else MIN_ROW_BYTES
        val freeMb = freeBytes / (1024 * 1024)
        return when {
            freeBytes < CRITICAL_FREE_BYTES || freeBytes < avg * 2 ->
                StorageAssessment(
                    StorageLevel.CRITICAL, freeBytes, queueBytes, pendingCount,
                    "Gerätespeicher kritisch (nur ${freeMb} MB frei): Neue Offline-Buchungen werden nicht gespeichert. Bitte Verwaltung informieren – keine alten Buchungen werden gelöscht."
                )
            freeBytes < WARN_FREE_BYTES ->
                StorageAssessment(
                    StorageLevel.WARN, freeBytes, queueBytes, pendingCount,
                    "Gerätespeicher wird knapp (${freeMb} MB frei, $pendingCount offene Buchungen). Bitte Gerät zeitnah synchronisieren."
                )
            else -> StorageAssessment(StorageLevel.OK, freeBytes, queueBytes, pendingCount, null)
        }
    }

    /** Nur bei OK/WARN darf eine neue Offline-Buchung gespeichert werden. */
    fun canStoreNewBooking(assessment: StorageAssessment): Boolean = assessment.level != StorageLevel.CRITICAL
}

/** Ermittelt den tatsächlichen Speicherstand des Geräts und der Warteschlangen-DB. */
object DeviceStorage {
    suspend fun assess(context: Context): StorageAssessment {
        return try {
            val dbFile = context.getDatabasePath(OfflineDatabase.DATABASE_NAME)
            var queueBytes = 0L
            listOf(dbFile, File(dbFile.path + "-wal"), File(dbFile.path + "-shm"), File(dbFile.path + "-journal"))
                .forEach { if (it.exists()) queueBytes += it.length() }
            val stat = StatFs(dbFile.parentFile?.path ?: context.filesDir.path)
            val free = stat.availableBytes
            val pending = OfflineDatabase.get(context).pendingOperations().openCount()
            StorageGuard.evaluate(free, queueBytes, pending)
        } catch (_: Exception) {
            // Ohne verlässliche Messwerte keine kritische Behauptung: normal weiter.
            StorageAssessment(StorageLevel.OK, 0L, 0L, 0, null)
        }
    }
}
