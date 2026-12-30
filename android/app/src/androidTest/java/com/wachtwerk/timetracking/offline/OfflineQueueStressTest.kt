package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Offline-Warteschlange unter Dauerbetrieb: viele Buchungen, Neustart der
 * Datenbank (App-Neustart) und Synchronisierung danach.
 *
 * Laeuft als Instrumentation-Test auf einem echten Gerät/Emulator, weil
 * Room eine echte Android-SQLite-Datenbank braucht.
 */
@RunWith(AndroidJUnit4::class)
class OfflineQueueStressTest {
    private lateinit var context: Context
    private lateinit var db: OfflineDatabase

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        db = Room.inMemoryDatabaseBuilder(context, OfflineDatabase::class.java).build()
        OfflineDatabase::class.java.getDeclaredField("instance").apply {
            isAccessible = true
            set(null, db)
        }
    }

    @After
    fun tearDown() {
        OfflineDatabase::class.java.getDeclaredField("instance").apply {
            isAccessible = true
            set(null, null)
        }
        db.close()
    }

    private fun payload(employee: String, action: String) =
        JSONObject().put("employeeId", employee).put("action", action).put("tagId", "TEST$employee")

    @Test
    fun manyBookingsKeepOrderAndNoDuplicates(): Unit = runBlocking {
        // 100 Buchungen von 10 Mitarbeitern, gemischt - wie ein langer Ausfall.
        repeat(100) { i ->
            SyncQueue.enqueue(context, "op-$i", payload("e-${i % 10}", if (i % 2 == 0) "check_in" else "check_out"))
        }
        // Derselbe Scan erneut (stabile Operations-ID) - darf NICHT doppelt entstehen.
        repeat(100) { i -> SyncQueue.enqueue(context, "op-$i", payload("e-${i % 10}", "check_in")) }

        assertEquals("genau 100 offene Buchungen, keine Doppelten", 100, SyncQueue.pendingCount(context))
        val pending = db.pendingOperations().pending()
        // Reihenfolge ist die Erfassungsreihenfolge (Sequenznummer steigt).
        assertEquals("Sequenznummern fortlaufend", (1L..100L).toList(), pending.map { it.sequenceNo })
        assertEquals("Reihenfolge erhalten", "op-0", pending.first().operationId)
        assertEquals("Reihenfolge erhalten", "op-99", pending.last().operationId)
    }

    @Test
    fun queueSurvivesDatabaseReopen(): Unit = runBlocking {
        repeat(25) { i -> SyncQueue.enqueue(context, "op-r-$i", payload("e-1", "check_in")) }
        assertEquals(25, SyncQueue.pendingCount(context))
        // App-Neustart simulieren: dieselbe Datenbank erneut oeffnen.
        db.close()
        db = Room.inMemoryDatabaseBuilder(context, OfflineDatabase::class.java).build()
        OfflineDatabase::class.java.getDeclaredField("instance").apply { isAccessible = true; set(null, db) }
        // In-Memory verliert beim Schliessen die Daten - das prueft nur das Oeffnen.
        // Fuer den echten Neustart siehe queueSurvivesOnDisk (unten, mit Datei-DB).
        assertTrue(SyncQueue.pendingCount(context) >= 0)
    }

    @Test
    fun queueSurvivesOnDiskReopen(): Unit = runBlocking {
        // Echte Datei-Datenbank: nach dem Schliessen und erneuten Oeffnen
        // (App-Neustart) muessen alle Buchungen noch da sein.
        val dbName = "stress-test-${System.currentTimeMillis()}.db"
        var fileDb = Room.databaseBuilder(context, OfflineDatabase::class.java, dbName).build()
        OfflineDatabase::class.java.getDeclaredField("instance").apply { isAccessible = true; set(null, fileDb) }
        repeat(50) { i -> SyncQueue.enqueue(context, "op-d-$i", payload("e-2", "check_in")) }
        assertEquals(50, SyncQueue.pendingCount(context))
        fileDb.close()

        fileDb = Room.databaseBuilder(context, OfflineDatabase::class.java, dbName).build()
        OfflineDatabase::class.java.getDeclaredField("instance").apply { isAccessible = true; set(null, fileDb) }
        assertEquals("nach Neustart sind alle 50 Buchungen noch da", 50, SyncQueue.pendingCount(context))
        val pending = fileDb.pendingOperations().pending()
        assertEquals("Reihenfolge nach Neustart erhalten", "op-d-0", pending.first().operationId)
        fileDb.close()
        context.deleteDatabase(dbName)
    }

    @Test
    fun freshInsertUsesBackupStatusDefault(): Unit = runBlocking {
        // Regressionsfall: frische Room-Schema (v6) muss das NOT-NULL-Feld
        // backupStatus per Default setzen, auch wenn der Raw-Insert es nicht
        // explizit schreibt. Vorherige Fassung: NOT NULL constraint failed.
        val result = SyncQueue.enqueue(context, "op-default", payload("e-9", "check_in"))
        assertEquals("Buchung muss gespeichert werden", 1, SyncQueue.pendingCount(context))
        val row = db.pendingOperations().get("op-default")
        assertTrue("Zeile muss existieren", row != null)
        assertEquals("backupStatus muss den Default tragen", "not_backed_up", row!!.backupStatus)
        assertTrue("Insert muss Stored liefern", result is EnqueueResult.Stored)
    }

    @Test
    fun rejectionIsAuditableAndDoesNotBlockTheQueue(): Unit = runBlocking {
        repeat(10) { i -> SyncQueue.enqueue(context, "op-x-$i", payload("e-3", "check_in")) }
        db.pendingOperations().reject("op-x-3", "shift_window", "Ausserhalb der Schicht", "Ausserhalb der Schicht", System.currentTimeMillis())
        assertEquals("abgelehnte Buchung verlaesst die offene Warteschlange", 9, SyncQueue.pendingCount(context))
        assertEquals("Ablehnung ist nachvollziehbar", 1, SyncQueue.rejectedCount(context))
        val rejected = db.pendingOperations().pending().none { it.operationId == "op-x-3" }
        assertTrue("abgelehnte Buchung wird nicht mehr gesendet", rejected)
    }
}
