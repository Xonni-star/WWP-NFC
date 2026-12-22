package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.Update
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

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
    val serverResponse: String? = null
)

@Dao
interface PendingOperationDao {
    @androidx.room.Insert(onConflict = androidx.room.OnConflictStrategy.REPLACE)
    suspend fun insert(operation: PendingOperation)

    @Update
    suspend fun update(operation: PendingOperation)

    @Query("SELECT * FROM pending_operations WHERE status = 'pending' ORDER BY sequenceNo, createdAt")
    suspend fun pending(): List<PendingOperation>

    @Query("SELECT * FROM pending_operations WHERE status = 'conflict' ORDER BY createdAt")
    suspend fun conflicts(): List<PendingOperation>

    @Query("DELETE FROM pending_operations WHERE operationId = :operationId")
    suspend fun delete(operationId: String)

    @Query("DELETE FROM pending_operations WHERE status = 'confirmed'")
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
    @Query("INSERT INTO pending_operations (operationId, payloadJson, status, createdAt, deviceStatus, serverStatus, sequenceNo) SELECT :operationId, :payloadJson, 'pending', :createdAt, 'device_bound', 'not_confirmed', COALESCE(MAX(sequenceNo), 0) + 1 FROM pending_operations")
    suspend fun insertWithNextSequence(operationId: String, payloadJson: String, createdAt: Long)

    // Offene und konfliktbehaftete Buchungen (fuer die Anzeige).
    @Query("SELECT COUNT(*) FROM pending_operations WHERE status IN ('pending','conflict','rejected')")
    suspend fun openCount(): Int

    // Wurde diese Operation-ID schon einmal angelegt? (gegen doppelte Scans)
    @Query("SELECT COUNT(*) FROM pending_operations WHERE operationId = :operationId")
    suspend fun exists(operationId: String): Int

    // Rejected operations are kept briefly for the terminal log, then pruned.
    @Query("DELETE FROM pending_operations WHERE status = 'conflict' AND createdAt < :cutoff")
    suspend fun deleteOldConflicts(cutoff: Long)

    @Query("DELETE FROM pending_operations WHERE status = 'rejected' AND createdAt < :cutoff")
    suspend fun deleteOldRejected(cutoff: Long)

    @Query("UPDATE pending_operations SET status = 'rejected', serverResponse = :serverResponse, errorCode = :errorCode WHERE operationId = :operationId")
    suspend fun reject(operationId: String, errorCode: String?, serverResponse: String?)

    @Query("DELETE FROM pending_operations WHERE status = 'conflict'")
    suspend fun deleteConflicts()
}

@Database(entities = [PendingOperation::class], version = 3, exportSchema = false)
abstract class OfflineDatabase : RoomDatabase() {
    abstract fun pendingOperations(): PendingOperationDao

    companion object {
        @Volatile
        private var instance: OfflineDatabase? = null

        fun get(context: Context): OfflineDatabase =
            instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    OfflineDatabase::class.java,
                    "wachtwerk-time-tracking.db"
                )
                    .addMigrations(MIGRATION_1_2, MIGRATION_2_3)
                    .build()
                    .also { instance = it }
            }

        private val MIGRATION_2_3 = object : Migration(2, 3) {
            override fun migrate(database: SupportSQLiteDatabase) {
                database.execSQL("ALTER TABLE pending_operations ADD COLUMN sequenceNo INTEGER NOT NULL DEFAULT 0")
                database.execSQL("ALTER TABLE pending_operations ADD COLUMN serverResponse TEXT")
            }
        }

        private val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(database: SupportSQLiteDatabase) {
                database.execSQL("ALTER TABLE pending_operations ADD COLUMN deviceStatus TEXT NOT NULL DEFAULT 'pending'")
                database.execSQL("ALTER TABLE pending_operations ADD COLUMN serverStatus TEXT NOT NULL DEFAULT 'not_confirmed'")
                database.execSQL("ALTER TABLE pending_operations ADD COLUMN receiptId TEXT")
            }
        }
    }
}
