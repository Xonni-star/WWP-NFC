package com.wachtwerk.timetracking.nfc

import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class ScanLockTest {

    // Realistischer Zeitstempel (Epoch-Millisekunden); nicht der Test-Wert 0,
    // der die Mindestpause fälschlich als „sofort danach“ interpretieren würde.
    private val base = 1_700_000_000_000L

    @Test
    fun erster_scan_wird_gelassen() {
        val lock = ScanLock(3_000L)

        assertTrue(lock.tryAcquire(base))
        assertTrue(lock.isInFlight)
    }

    @Test
    fun scan_waehrend_laufender_anfrage_wird_abgelehnt() {
        val lock = ScanLock(3_000L)

        assertTrue(lock.tryAcquire(base))
        assertFalse(lock.tryAcquire(base + 1L))
        // Auch nach der Mindestpause bleibt die Sperre, solange der Vorgang läuft.
        assertFalse(lock.tryAcquire(base + 9_000L))

        lock.release()
        // Die letzte verarbeitete Zeit ist base; nach 9 s ist ein neuer Scan erlaubt.
        assertTrue(lock.tryAcquire(base + 9_001L))
        // Direkt danach ist die Mindestpause noch nicht erreicht.
        assertFalse(lock.tryAcquire(base + 9_002L))
        lock.release()
        assertTrue(lock.tryAcquire(base + 12_002L))
    }

    @Test
    fun min_intervall_nach_freigabe_wird_ergewogen() {
        val lock = ScanLock(3_000L)

        assertTrue(lock.tryAcquire(base))
        lock.release()
        assertFalse(lock.tryAcquire(base + 1_000L))
        assertFalse(lock.tryAcquire(base + 2_999L))
        assertTrue(lock.tryAcquire(base + 3_001L))
    }

    @Test
    fun sperre_wird_bei_fehler_freigegeben() {
        val lock = ScanLock(0L)

        assertTrue(lock.tryAcquire(base))
        try {
            throw IOException("testfehler")
        } catch (e: IOException) {
            // erwartet
        } finally {
            lock.release()
        }

        assertFalse(lock.isInFlight)
        assertTrue(lock.tryAcquire(base + 1L))
    }

    @Test
    fun sperre_wird_bei_coroutine_abbruch_freigegeben() = runBlocking {
        val lock = ScanLock(0L)

        val job = launch {
            if (!lock.tryAcquire(System.currentTimeMillis())) return@launch
            try {
                delay(1_000L)
            } finally {
                lock.release()
            }
        }

        delay(100L)
        assertTrue(lock.isInFlight)

        job.cancel()
        job.join()

        assertFalse("Sperre muss nach Abbruch freigegeben sein", lock.isInFlight)
    }
}