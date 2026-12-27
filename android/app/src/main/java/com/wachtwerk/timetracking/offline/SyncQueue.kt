package com.wachtwerk.timetracking.offline

import android.content.Context
import org.json.JSONObject
import java.io.File

object SyncQueue {
    // Last rejection from the server, shown on the terminal (not persisted:
    // the queue entry itself is the source of truth).
    @Volatile
    var lastError: String? = null
        private set

    fun recordLastError(message: String?) {
        lastError = message?.takeIf { it.isNotBlank() }
    }

    /**
     * Reiht eine Offline-Buchung ein - nur wenn tatsächlich gespeichert wurde.
     * Bei kritischem Gerätespeicher wird NICHTS gespeichert und keine
     * Erfolgsbestätigung geliefert. Es wird nie etwas gelöscht, um Platz zu schaffen.
     */
    suspend fun enqueue(
        context: Context,
        operationId: String,
        payload: JSONObject,
        deviceId: String? = null,
        now: Long = System.currentTimeMillis()
    ): EnqueueResult {
        val assessment = DeviceStorage.assess(context)
        val dao = OfflineDatabase.get(context).pendingOperations()
        return enqueueChecked(
            exists = { id -> dao.exists(id) },
            insertNext = { id, json, createdAt, device -> dao.insertWithNextSequence(id, json, createdAt, device) },
            operationId = operationId,
            payloadJson = payload.toString(),
            deviceId = deviceId,
            now = now,
            assessment = assessment
        )
    }

    /** Kern der Einreihung, getrennt vom Android-Kontext (unit-testbar). */
    suspend fun enqueueChecked(
        exists: suspend (String) -> Int,
        insertNext: suspend (String, String, Long, String?) -> Unit,
        operationId: String,
        payloadJson: String,
        deviceId: String?,
        now: Long,
        assessment: StorageAssessment
    ): EnqueueResult {
        val warning = assessment.message?.takeIf { assessment.level == StorageLevel.WARN }
        if (!StorageGuard.canStoreNewBooking(assessment)) {
            return EnqueueResult.StorageCritical(assessment.message ?: "Gerätespeicher kritisch")
        }
        // Dieselbe Operation darf nur EINMAL in der Warteschlange stehen - auch
        // wenn derselbe Scan erneut verarbeitet wird (Operation-ID ist stabil).
        if (exists(operationId) > 0) return EnqueueResult.Duplicate(warning)
        // Fortlaufende Sequenznummer, atomar in der Datenbank vergeben:
        // spaetere Buchungen koennen fruehere nie ueberholen.
        return try {
            insertNext(operationId, payloadJson, now, deviceId)
            // Nur als gespeichert melden, wenn der Eintrag nachweislich existiert.
            if (exists(operationId) > 0) EnqueueResult.Stored(warning)
            else EnqueueResult.Failed("Buchung konnte nicht lokal gespeichert werden")
        } catch (error: Exception) {
            EnqueueResult.Failed("Buchung konnte nicht lokal gespeichert werden: ${error.message ?: "Speicherfehler"}")
        }
    }

    suspend fun pendingCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().pendingCount()

    suspend fun conflictCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().conflictCount()

    suspend fun rejectedCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().rejectedCount()

    /** Ungeklärte Buchungen (conflict + rejected) für die Konfliktverwaltung. */
    suspend fun unresolved(context: Context): List<PendingOperation> =
        OfflineDatabase.get(context).pendingOperations().unresolved()

    /** Alle offenen Buchungen (pending + conflict + rejected). */
    suspend fun open(context: Context): List<PendingOperation> =
        OfflineDatabase.get(context).pendingOperations().open()

    suspend fun markReviewed(context: Context, operationId: String, actor: String, note: String, now: Long = System.currentTimeMillis()): Boolean {
        val dao = OfflineDatabase.get(context).pendingOperations()
        val original = dao.get(operationId) ?: return false
        val updated = ConflictActions.markReviewed(original, actor, note, now) ?: return false
        dao.update(updated)
        return true
    }

    /** Korrigierte Neubuchung als NEUE Operation; Original bleibt erhalten. */
    suspend fun requeueCorrected(context: Context, originalId: String, correctedPayloadJson: String, actor: String, note: String, now: Long = System.currentTimeMillis()): PendingOperation? {
        val dao = OfflineDatabase.get(context).pendingOperations()
        val original = dao.get(originalId) ?: return null
        val next = ConflictActions.correctedRequeue(original, correctedPayloadJson, actor, note, now) ?: return null
        val withSequence = next.copy(sequenceNo = (dao.maxSequenceNo() ?: 0L) + 1)
        dao.insert(withSequence)
        return withSequence
    }

    /** Schreibt den Konflikt-Export als JSON-Datei und liefert Datei + Inhalt. */
    suspend fun exportConflicts(context: Context, now: Long = System.currentTimeMillis(), deviceId: String? = null): Pair<File, String> {
        val rows = unresolved(context)
        val json = ConflictExport.exportJson(rows, now, deviceId)
        val dir = File(context.getExternalFilesDir(android.os.Environment.DIRECTORY_DOCUMENTS) ?: context.filesDir, "konflikt-export")
        dir.mkdirs()
        val file = File(dir, "wwp-offline-konflikte-$now.json")
        file.writeText(json, Charsets.UTF_8)
        return file to json
    }

    /** Stellt ungeklärte Buchungen aus einem Export wieder her (ohne Doppelbuchungen). */
    suspend fun restoreExport(context: Context, json: String): ConflictExport.ImportResult =
        ConflictExport.restore(RoomQueueStore(OfflineDatabase.get(context).pendingOperations()), json)
}
