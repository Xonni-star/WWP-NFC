package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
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
    val resolutionNote: String? = null
)

@Dao
interface PendingOperationDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(operation: PendingOperation)

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertIgnore(operation: PendingOperation): Long

    @Update
    suspend fun update(operation: PendingOperation)

    @Query("SELECT * FROM pending_operations WHERE status = 'pending' ORDER BY sequenceNo, createdAt")
    suspend fun pending(): List<PendingOperation>

    @Query("SELECT * FROM pending_operations WHERE status = 'conflict' ORDER BY createdAt")
    suspend fun conflicts(): List<PendingOperation>

    @Query("SELECT * FROM pending_operations WHERE status IN ('pending','conflict','rejected') ORDER BY sequenceNo, createdAt")
    suspend fun open(): List<PendingOperation>

    @Query("SELECT * FROM pending_operations WHERE status IN ('conflict','rejected') ORDER BY createdAt")
    suspend fun unresolved(): List<PendingOperation>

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

    @Query("SELECT MAX(sequenceNo) FROM pending_operations")
    suspend fun maxSequenceNo(): Long?

    // Naechste Sequenznummer atomar: MAX+1 in einer einzigen Anweisung.
    // Zwei parallele Scans koennen so nicht dieselbe Nummer bekommen.
    @Query("INSERT INTO pending_operations (operationId, payloadJson, status, createdAt, deviceStatus, serverStatus, sequenceNo, deviceId) SELECT :operationId, :payloadJson, 'pending', :createdAt, 'device_bound', 'not_confirmed', COALESCE(MAX(sequenceNo), 0) + 1, :deviceId FROM pending_operations")
    suspend fun insertWithNextSequence(operationId: String, payloadJson: String, createdAt: Long, deviceId: String?)

    // Offene und konfliktbehaftete Buchungen (fuer die Anzeige).
    @Query("SELECT COUNT(*) FROM pending_operations WHERE status IN ('pending','conflict','rejected')")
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
}

@Database(entities = [PendingOperation::class], version = 4, exportSchema = false)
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
                    .addMigrations(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4)
                    .build()
                    .also { instance = it }
            }

        val MIGRATION_3_4 = object : Migration(3, 4) {
            override fun migrate(database: SupportSQLiteDatabase) {
                MIGRATION_3_4_SQL.forEach { database.execSQL(it) }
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
