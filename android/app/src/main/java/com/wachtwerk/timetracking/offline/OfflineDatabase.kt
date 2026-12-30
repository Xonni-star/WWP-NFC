package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.Update
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

/**
 * Lokale Offline-Warteschlange (Room).
 *
 * Grundsatz (P1 Datenverlust): Nicht bestätigte Buchungen (pending, conflict,
 * rejected) werden NIE automatisch oder zeitgesteuert gelöscht. Nur eine per
 * Server-Receipt bestätigte Buchung (status=confirmed, serverStatus=accepted,
 * receiptId gesetzt) verlässt die Warteschlange bei der Aufräumung.
 *
 * Status:
 * - pending   : wartet auf Übertragung/Receipt
 * - confirmed : Server-Receipt vorhanden (wird nach Aufräumung entfernt)
 * - conflict  : zurückgehalten (Gerät gesperrt/widerrufen 401/403 oder sonstiger Konflikt) - nie automatisch erneut gesendet
 * - rejected  : deterministisch abgelehnt (400/404/409/422) - bleibt nachvollziehbar
 * - restored_quarantine : aus einem Export wiederhergestellte
 *   Prüfdaten - bleibt immer manuell und wird nie automatisch gesendet.
 *   Import: der ursprüngliche Status wird beibehalten und die Zeile über
 *   restoredAt markiert; pending()/quarantineCandidates() schließen
 *   restoredAt IS NULL aus, auch wenn der ursprüngliche Status "pending" war.
 *
 * Quarantäne (separater Serverpfad, P1.1):
 * - backupStatus = not_backed_up            : noch nie versucht
 * - backupStatus = centrally_backed_up      : serverseitig gesichert, KEINE Arbeitszeit
 * - backupStatus = central_integrity_conflict : Server hat abweichenden Inhalt erkannt
 * - backupStatus = server_confirmed         : Server hat dieselbe Operation regulär bestätigt
 * - backupStatus = manual_export_required   : ohne kryptografische Identität -> manueller Export
 * - backupStatus = upload_response_invalid  : Antwort unbrauchbar, Retry ausstehend
 */
@Entity(tableName = "pending_operations")
data class PendingOperation(
    @PrimaryKey val operationId: String,
    val payloadJson: String,
    val status: String = "pending",
    val createdAt: Long,
    val lastAttemptAt: Long? = null,
    val errorCode: String? = null,
    val deviceStatus: String = "pending",
    val serverStatus: String = "not_confirmed",
    val receiptId: String? = null,
    val sequenceNo: Long = 0,
    val serverResponse: String? = null,
    // Seit Schema v4: dauerhafte Konflikt-/Quarantäne-Angaben.
    val deviceId: String? = null,
    val conflictReason: String? = null,
    val resolvedAt: Long? = null,
    val resolvedBy: String? = null,
    val resolutionNote: String? = null,
    /** Der ursprüngliche Status bleibt bei Ersatzgeräteimport unverändert nachvollziehbar. */
    val originalStatus: String? = null,
    val restoredAt: Long? = null,
    /** Bestätigt ausschließlich zentrale Quarantänespeicherung, nie Arbeitszeit. */
    val quarantineReceiptJson: String? = null,
    @ColumnInfo(defaultValue = "not_backed_up")
    val backupStatus: String = "not_backed_up",
    val quarantineLastAttemptAt: Long? = null,
    val quarantineErrorCode: String? = null,
    /** Server hat dieselbe Operation bereits bestätigt; Quarantänepfad bucht nicht erneut. */
    val serverConfirmedEventId: String? = null,
    val serverConfirmedAt: Long? = null
)

@Dao
interface PendingOperationDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(operation: PendingOperation)

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertIgnore(operation: PendingOperation): Long

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertIgnoreAll(operations: List<PendingOperation>): List<Long>

    @Update
    suspend fun update(operation: PendingOperation)

    @Query("SELECT * FROM pending_operations WHERE status = 'pending' AND restoredAt IS NULL ORDER BY sequenceNo, createdAt")
    suspend fun pending(): List<PendingOperation>

    @Query("SELECT * FROM pending_operations WHERE status = 'conflict' ORDER BY createdAt")
    suspend fun conflicts(): List<PendingOperation>

    @Query("SELECT * FROM pending_operations WHERE status IN ('pending','conflict','rejected','restored_quarantine') OR restoredAt IS NOT NULL OR (status = 'confirmed' AND (serverStatus != 'accepted' OR receiptId IS NULL OR receiptId = '')) ORDER BY sequenceNo, createdAt")
    suspend fun open(): List<PendingOperation>

    @Query("SELECT * FROM pending_operations WHERE status IN ('conflict','rejected','restored_quarantine') OR restoredAt IS NOT NULL OR (status = 'confirmed' AND (serverStatus != 'accepted' OR receiptId IS NULL OR receiptId = '')) ORDER BY createdAt")
    suspend fun unresolved(): List<PendingOperation>

    /**
     * Nur lokal erzeugte, nicht bestätigte Operationen sind automatische
     * Quarantäne-Kandidaten. `restored_quarantine` bleibt immer manuell.
     *
     * Bereits receipt-bestätigte Q-Einträge werden nicht endlos erneut gesendet.
     * Ausnahme: `server_confirmed` - der Server kann die Bestätigung nur per
     * erneutem Upload mit derselben Operation-ID bestätigen (idempotent), der
     * lokale Status darf dabei nicht verändert werden.
     */
    @Query("""SELECT * FROM pending_operations
        WHERE backupStatus != 'manual_export_required'
          AND restoredAt IS NULL
          AND (quarantineReceiptJson IS NULL OR quarantineReceiptJson = '' OR backupStatus = 'server_confirmed')
          AND (
                status IN ('pending','conflict','rejected')
             OR (status = 'confirmed' AND (serverStatus != 'accepted' OR receiptId IS NULL OR receiptId = ''))
             OR backupStatus = 'server_confirmed'
          )
        ORDER BY sequenceNo, createdAt""")
    suspend fun quarantineCandidates(): List<PendingOperation>

    @Query("SELECT * FROM pending_operations ORDER BY sequenceNo, createdAt")
    suspend fun all(): List<PendingOperation>

    @Query("SELECT * FROM pending_operations WHERE operationId = :operationId")
    suspend fun get(operationId: String): PendingOperation?

    // Nur bestätigte Buchungen mit gültigem Serverreceipt werden aufgeräumt.
    @Query("DELETE FROM pending_operations WHERE status = 'confirmed' AND serverStatus = 'accepted' AND receiptId IS NOT NULL AND receiptId != ''")
    suspend fun deleteConfirmed()

    @Query("SELECT COUNT(*) FROM pending_operations WHERE status = 'pending'")
    suspend fun pendingCount(): Int

    @Query("SELECT COUNT(*) FROM pending_operations WHERE status = 'conflict'")
    suspend fun conflictCount(): Int

    @Query("SELECT COUNT(*) FROM pending_operations WHERE status = 'rejected'")
    suspend fun rejectedCount(): Int

    @Query("SELECT COUNT(*) FROM pending_operations WHERE status = 'restored_quarantine'")
    suspend fun restoredQuarantineCount(): Int

    /**
     * Anzahl der aus Exporten wiederhergestellten Zeilen.
     * Der Import behält den ursprünglichen Status bei und markiert die Zeile
     * über restoredAt - daher zählt diese Abfrage für die UI.
     */
    @Query("SELECT COUNT(*) FROM pending_operations WHERE restoredAt IS NOT NULL")
    suspend fun restoredImportCount(): Int

    @Query("SELECT MAX(sequenceNo) FROM pending_operations")
    suspend fun maxSequenceNo(): Long?

    // Naechste Sequenznummer atomar: MAX+1 in einer einzigen Anweisung.
    // Zwei parallele Scans koennen so nicht dieselbe Nummer bekommen.
    @Query("INSERT INTO pending_operations (operationId, payloadJson, status, createdAt, deviceStatus, serverStatus, sequenceNo, deviceId) SELECT :operationId, :payloadJson, 'pending', :createdAt, 'device_bound', 'not_confirmed', COALESCE(MAX(sequenceNo), 0) + 1, :deviceId FROM pending_operations")
    suspend fun insertWithNextSequence(operationId: String, payloadJson: String, createdAt: Long, deviceId: String?)

    // Offene und konfliktbehaftete Buchungen (fuer die Anzeige).
    @Query("SELECT COUNT(*) FROM pending_operations WHERE status IN ('pending','conflict','rejected','restored_quarantine') OR restoredAt IS NOT NULL OR (status = 'confirmed' AND (serverStatus != 'accepted' OR receiptId IS NULL OR receiptId = ''))")
    suspend fun openCount(): Int

    // Wurde diese Operation-ID schon einmal angelegt? (gegen doppelte Scans)
    @Query("SELECT COUNT(*) FROM pending_operations WHERE operationId = :operationId")
    suspend fun exists(operationId: String): Int

    // Deterministische Ablehnung: Originalinhalt bleibt erhalten, Serverantwort
    // und Grund werden ergänzt.
    @Query("UPDATE pending_operations SET status = 'rejected', serverResponse = :serverResponse, errorCode = :errorCode, conflictReason = :conflictReason, lastAttemptAt = :now WHERE operationId = :operationId")
    suspend fun reject(operationId: String, errorCode: String?, serverResponse: String?, conflictReason: String?, now: Long)

    // Dokumentierte manuelle Prüfung: Notiz/Actor/Zeitpunkt werden ergänzt, der
    // Status bleibt conflict/rejected (nie automatisch erneut senden).
    @Query("UPDATE pending_operations SET resolvedAt = :now, resolvedBy = :actor, resolutionNote = :note WHERE operationId = :operationId")
    suspend fun markReviewed(operationId: String, actor: String, note: String, now: Long)

    // Quarantänespeicherung erfolgreich: Status und Receipt der NORMALEN Buchung
    // bleiben unverändert, nur die Quarantäne-Metadaten werden ergänzt.
    @Query("UPDATE pending_operations SET backupStatus = :backupStatus, quarantineLastAttemptAt = :now, quarantineErrorCode = :errorCode, quarantineReceiptJson = :receiptJson WHERE operationId = :operationId")
    suspend fun recordQuarantineReceipt(operationId: String, backupStatus: String, now: Long, errorCode: String?, receiptJson: String): Int

    // Server erkannte für dieselbe Operation-ID abweichenden Originalinhalt:
    // lokale Status-Rechnung bleibt erhalten, es wird ein Konflikt markiert
    // (bei pending/confirm-ohne-Receipt wird der lokale Status auf conflict
    // versetzt, weil die Buchung nicht mehr verlässlich zugeordnet ist).
    @Query("""
        UPDATE pending_operations
           SET originalStatus = CASE
                 WHEN status = 'confirmed' AND (serverStatus != 'accepted' OR receiptId IS NULL OR receiptId = '')
                 THEN COALESCE(originalStatus,status) ELSE originalStatus END,
               status = CASE
                 WHEN status = 'pending' OR
                      (status = 'confirmed' AND (serverStatus != 'accepted' OR receiptId IS NULL OR receiptId = ''))
                 THEN 'conflict' ELSE status END,
               errorCode = CASE
                 WHEN status = 'pending' OR
                      (status = 'confirmed' AND (serverStatus != 'accepted' OR receiptId IS NULL OR receiptId = ''))
                 THEN 'central_integrity_conflict' ELSE errorCode END,
               conflictReason = CASE
                 WHEN status = 'pending' OR
                      (status = 'confirmed' AND (serverStatus != 'accepted' OR receiptId IS NULL OR receiptId = ''))
                 THEN :reason ELSE conflictReason END,
               backupStatus = 'central_integrity_conflict',
               quarantineLastAttemptAt = :now,
               quarantineErrorCode = 'central_integrity_conflict',
               quarantineReceiptJson = :receiptJson
         WHERE operationId = :operationId
    """)
    suspend fun recordQuarantineConflict(operationId: String, reason: String, now: Long, receiptJson: String): Int

    /**
     * Server hat dieselbe Operation regulär bestätigt (already_server_confirmed).
     *
     * Verbindliche Invarianten:
     * - keine neue Buchung und keine zweite normale Bestätigung (Status bleibt),
     * - kein neuer receiptId (normaler Receipt bleibt unangetastet),
     * - originale operationId bleibt (Primary Key, wird nicht geändert),
     * - nur Quarantäne-/Serverbestätigungsmetadaten werden aktualisiert,
     * - wiederholte Aufrufe sind idempotent (Werte werden überschrieben, nicht ergänzt).
     */
    @Query("""
        UPDATE pending_operations
           SET backupStatus='server_confirmed',
               quarantineLastAttemptAt=:now,
               quarantineErrorCode=NULL,
               quarantineReceiptJson=:receiptJson,
               serverConfirmedEventId=:eventId,
               serverConfirmedAt=:now,
               serverResponse=COALESCE(serverResponse,:serverResponse)
         WHERE operationId=:operationId
    """)
    suspend fun recordServerConfirmedFromQuarantine(
        operationId: String,
        eventId: String,
        serverResponse: String,
        now: Long,
        receiptJson: String
    ): Int

    // Antwort unbrauchbar / Receipt fehlt: nur Retry markieren, NICHT als
    // erfolgreich verarbeitet werten und nichts löschen.
    @Query("UPDATE pending_operations SET quarantineLastAttemptAt = :now, quarantineErrorCode = :errorCode WHERE operationId = :operationId")
    suspend fun recordQuarantineRetry(operationId: String, errorCode: String?, now: Long): Int

    @Query("UPDATE pending_operations SET backupStatus = :backupStatus, quarantineLastAttemptAt = :now, quarantineErrorCode = :errorCode WHERE operationId = :operationId")
    suspend fun recordQuarantineAttempt(operationId: String, backupStatus: String, now: Long, errorCode: String?): Int
}

@Database(entities = [PendingOperation::class], version = 6, exportSchema = false)
abstract class OfflineDatabase : RoomDatabase() {
    abstract fun pendingOperations(): PendingOperationDao

    companion object {
        const val DATABASE_NAME = "wachtwerk-time-tracking.db"

        // Additive Schema-Migrationen (Spaltenliste zentral, damit JVM-Tests
        // exakt dieselben SQL-Anweisungen gegen eine echte SQLite-Datei prüfen).
        val MIGRATION_3_4_SQL: List<String> = listOf(
            "ALTER TABLE pending_operations ADD COLUMN deviceId TEXT",
            "ALTER TABLE pending_operations ADD COLUMN conflictReason TEXT",
            "ALTER TABLE pending_operations ADD COLUMN resolvedAt INTEGER",
            "ALTER TABLE pending_operations ADD COLUMN resolvedBy TEXT",
            "ALTER TABLE pending_operations ADD COLUMN resolutionNote TEXT"
        )
        // Schema 5: Quarantäne-/Ersatzgeräte-Metadaten (rein additiv).
        val MIGRATION_4_5_SQL: List<String> = listOf(
            "ALTER TABLE pending_operations ADD COLUMN originalStatus TEXT",
            "ALTER TABLE pending_operations ADD COLUMN restoredAt INTEGER",
            "ALTER TABLE pending_operations ADD COLUMN quarantineReceiptJson TEXT",
            "ALTER TABLE pending_operations ADD COLUMN backupStatus TEXT NOT NULL DEFAULT 'not_backed_up'",
            "ALTER TABLE pending_operations ADD COLUMN quarantineLastAttemptAt INTEGER",
            "ALTER TABLE pending_operations ADD COLUMN quarantineErrorCode TEXT"
        )
        // Schema 6: Serverbestätigung ausschließlich im Quarantänepfad.
        val MIGRATION_5_6_SQL: List<String> = listOf(
            "ALTER TABLE pending_operations ADD COLUMN serverConfirmedEventId TEXT",
            "ALTER TABLE pending_operations ADD COLUMN serverConfirmedAt INTEGER"
        )
        val MIGRATION_2_3_SQL: List<String> = listOf(
            "ALTER TABLE pending_operations ADD COLUMN sequenceNo INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE pending_operations ADD COLUMN serverResponse TEXT"
        )
        val MIGRATION_1_2_SQL: List<String> = listOf(
            "ALTER TABLE pending_operations ADD COLUMN deviceStatus TEXT NOT NULL DEFAULT 'pending'",
            "ALTER TABLE pending_operations ADD COLUMN serverStatus TEXT NOT NULL DEFAULT 'not_confirmed'",
            "ALTER TABLE pending_operations ADD COLUMN receiptId TEXT"
        )

        @Volatile
        private var instance: OfflineDatabase? = null

        fun get(context: Context): OfflineDatabase =
            instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    OfflineDatabase::class.java,
                    DATABASE_NAME
                )
                    .addMigrations(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5, MIGRATION_5_6)
                    .build()
                    .also { instance = it }
            }

        val MIGRATION_3_4 = object : Migration(3, 4) {
            override fun migrate(database: SupportSQLiteDatabase) {
                MIGRATION_3_4_SQL.forEach { database.execSQL(it) }
            }
        }

        val MIGRATION_4_5 = object : Migration(4, 5) {
            override fun migrate(database: SupportSQLiteDatabase) {
                MIGRATION_4_5_SQL.forEach { database.execSQL(it) }
            }
        }

        val MIGRATION_5_6 = object : Migration(5, 6) {
            override fun migrate(database: SupportSQLiteDatabase) {
                MIGRATION_5_6_SQL.forEach { database.execSQL(it) }
            }
        }

        val MIGRATION_2_3 = object : Migration(2, 3) {
            override fun migrate(database: SupportSQLiteDatabase) {
                MIGRATION_2_3_SQL.forEach { database.execSQL(it) }
            }
        }

        val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(database: SupportSQLiteDatabase) {
                MIGRATION_1_2_SQL.forEach { database.execSQL(it) }
            }
        }
    }
}