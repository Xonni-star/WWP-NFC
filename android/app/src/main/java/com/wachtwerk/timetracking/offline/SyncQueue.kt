package com.wachtwerk.timetracking.offline

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.util.UUID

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

    /** Aus dem Export wiederhergestellte Quarantäne-Datensätze (manuell). */
    suspend fun restoredQuarantineCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().restoredQuarantineCount()

    /** Alle aus Exporten wiederhergestellten Zeilen (restoredAt gesetzt). */
    suspend fun restoredImportCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().restoredImportCount()

    /** Kandidaten für den separaten Quarantäne-Upload (lokal gesichert/offen). */
    suspend fun quarantinedCount(context: Context): Int =
        OfflineDatabase.get(context).pendingOperations().quarantineCandidates().size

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

    /**
     * Vollständiger verschlüsselter Export (v2: AES-256-GCM/PBKDF2 310000)
     * als Chiffratdatei (.wwpnfc) plus Chiffratinhalt.
     *
     * Historischer Methodenname; der Inhalt ist ausschließlich verschlüsselt.
     * Es wird keine Klartextdatei und kein Klartext-Temp-Download angelegt.
     * Der Methodenname "json" ist irreführend - der Rückgabewert ist das
     * verschlüsselte Envelope.
     */
    suspend fun exportConflicts(
        context: Context,
        now: Long = System.currentTimeMillis(),
        deviceId: String? = null,
        passphrase: CharArray
    ): Pair<File, String> {
        val rows = open(context)
        val encrypted = ConflictExport.exportJson(rows, now, deviceId, passphrase)
        val file = writeEncryptedFile(exportDirectory(context), encrypted, now)
        return file to encrypted
    }

    /**
     * Verschlüsselten Export im Arbeitsspeicher erzeugen (keine Datei).
     * Die UI schreibt die Bytes direkt zum vom Nutzer gewählten Ziel.
     */
    suspend fun exportEncryptedBytes(
        context: Context,
        now: Long = System.currentTimeMillis(),
        deviceId: String? = null,
        passphrase: CharArray
    ): ByteArray = ConflictExport.exportJson(open(context), now, deviceId, passphrase)
        .toByteArray(Charsets.UTF_8)

    /** Verschlüsselte Datei (nur .wwpnfc, nie Klartext) schreiben. */
    suspend fun exportEncryptedFile(
        context: Context,
        now: Long = System.currentTimeMillis(),
        deviceId: String? = null,
        passphrase: CharArray
    ): File = writeEncryptedExport(exportDirectory(context), open(context), now, deviceId, passphrase)

    /** Verzeichnis für Sicherungen; enthält ausschließlich .wwpnfc-Dateien. */
    private fun exportDirectory(context: Context): File {
        val base = context.getExternalFilesDir(android.os.Environment.DIRECTORY_DOCUMENTS) ?: context.filesDir
        return File(base, "konflikt-export")
    }

    /** Schreibt ausschließlich eine verschlüsselte Datei (testbar ohne Context). */
    fun writeEncryptedExport(
        directory: File,
        rows: List<PendingOperation>,
        now: Long,
        deviceId: String?,
        passphrase: CharArray
    ): File = writeEncryptedFile(directory, ConflictExport.exportJson(rows, now, deviceId, passphrase), now)

    private fun writeEncryptedFile(directory: File, encryptedJson: String, now: Long): File {
        if (!directory.exists() && !directory.mkdirs()) {
            throw IllegalStateException("Sicherungsverzeichnis konnte nicht erstellt werden")
        }
        val file = File(directory, "wwp-offline-konflikte-$now-${UUID.randomUUID()}.wwpnfc")
        if (!file.createNewFile()) throw IllegalStateException("Sicherungsdatei konnte nicht exklusiv angelegt werden")
        file.outputStream().use { it.write(encryptedJson.toByteArray(Charsets.UTF_8)) }
        return file
    }

    /**
     * Stellt einen Export wiederherstellen. Die Passphrase ist für v2
     * Pflicht; v1 (unverschlüsselt) nur mit allowLegacyPlaintext = true
     * nach ausdrücklicher Bestätigung. Importierte Zeilen sind mit
     * restoredAt markiert und werden nicht automatisch gesendet/neubucht.
     */
    suspend fun restoreExport(
        context: Context,
        json: String,
        passphrase: CharArray? = null,
        allowLegacyPlaintext: Boolean = false,
        restoredAt: Long = System.currentTimeMillis()
    ): ConflictExport.ImportResult =
        ConflictExport.restore(
            RoomQueueStore(OfflineDatabase.get(context).pendingOperations()),
            json,
            passphrase,
            allowLegacyPlaintext,
            restoredAt
        )
}
