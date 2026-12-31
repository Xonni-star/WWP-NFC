package com.wachtwerk.timetracking.nfc

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.coroutines.CoroutineContext

class AdminIdentifierTest {

    @Test
    fun verzögerte_adminantwort_liefert_admin() = runBlocking {
        val identifier = AdminIdentifier(
            identifyTag = {
                delay(300)
                JSONObject().put("isAdmin", true)
            },
            timeoutMs = 2_000L
        )

        assertEquals(AdminIdentification.Admin, identifier.identify("tag-1"))
    }

    @Test
    fun mainThread_bleibt_bedienbar_waehrend_langamer_antwort() {
        val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "ui-test") }
        val ui = SingleThreadDispatcher(executor)
        val scope = CoroutineScope(SupervisorJob() + ui)
        try {
            val started = CountDownLatch(1)
            val heartbeat = CountDownLatch(1)
            val result = java.util.concurrent.atomic.AtomicReference<AdminIdentification>()
            val done = CountDownLatch(1)

            val identifier = AdminIdentifier(
                identifyTag = {
                    started.countDown()
                    delay(1_000)
                    JSONObject().put("isAdmin", false)
                },
                timeoutMs = 5_000L
            )

            // Der "UI-Thread" startet die Erkennung. Der Netzwerkaufruf
            // muss auf Dispatchers.IO laufen und die UI-Thread-Task freigeben.
            val job = scope.launch {
                result.set(identifier.identify("tag"))
                done.countDown()
            }

            assertTrue("Administratorerkennung startet nicht", started.await(2, TimeUnit.SECONDS))

            // Herzschritt auf demselben UI-Thread: Er muss während der
            // noch laufenden Netzwerkanfrage ausgeführt werden.
            executor.submit { heartbeat.countDown() }
            assertTrue(
                "Main-Thread war während der Netzwerkanfrage blockiert",
                heartbeat.await(500, TimeUnit.MILLISECONDS)
            )

            assertTrue("Erkennung beendet sich nicht", done.await(3, TimeUnit.SECONDS))
            assertEquals(AdminIdentification.Employee, result.get())
            job.cancel()
        } finally {
            scope.coroutineContext[Job]?.cancel()
            executor.shutdownNow()
        }
    }

    @Test
    fun normaler_mitarbeiter_wird_erkannt() = runBlocking {
        val identifier = AdminIdentifier(
            identifyTag = { JSONObject().put("isAdmin", false) },
            timeoutMs = 1_000L
        )

        assertEquals(AdminIdentification.Employee, identifier.identify("tag-2"))
    }

    @Test
    fun administrator_löst_pin_dialog_aus() {
        assertEquals(
            AdminScanAction.ShowAdminPinDialog,
            adminScanAction(AdminIdentification.Admin)
        )
    }

    @Test
    fun mitarbeiter_löst_buchungslogik_aus() {
        assertEquals(
            AdminScanAction.ContinueBooking,
            adminScanAction(AdminIdentification.Employee)
        )
    }

    @Test
    fun unbekannt_löst_nichts_aus() {
        assertEquals(
            AdminScanAction.ShowUnknown,
            adminScanAction(AdminIdentification.Unknown("test"))
        )
    }

    @Test
    fun timeout_ergibt_unbekannt_und_führt_zu_keiner_buchung() = runBlocking {
        var bookingStarted = false
        val identifier = AdminIdentifier(
            identifyTag = {
                delay(2_000)
                JSONObject().put("isAdmin", false)
            },
            timeoutMs = 200L
        )

        val result = identifier.identify("tag-5")
        assertTrue(result is AdminIdentification.Unknown)

        // Entspricht der Aktion in handleTag: Nur ein bestätigter
        // Mitarbeiter würde eine Buchung starten.
        if (result is AdminIdentification.Employee) bookingStarted = true
        assertFalse("Nach Timeout darf nicht gebucht werden", bookingStarted)
    }

    @Test
    fun serverfehler_ergibt_unbekannt_und_führt_zu_keiner_buchung() = runBlocking {
        var bookingStarted = false
        val identifier = AdminIdentifier(
            identifyTag = { throw IOException("Verbindung fehlgeschlagen") },
            timeoutMs = 1_000L
        )

        val result = identifier.identify("tag-6")
        assertTrue(result is AdminIdentification.Unknown)

        if (result is AdminIdentification.Employee) bookingStarted = true
        assertFalse("Nach Serverfehler darf nicht gebucht werden", bookingStarted)
    }

    @Test
    fun fehlerhafte_antwort_ohne_gültiges_isadmin_ergibt_unbekannt() = runBlocking {
        val identifier = AdminIdentifier(
            identifyTag = { JSONObject().put("status", "ok") },
            timeoutMs = 1_000L
        )

        val result = identifier.identify("tag-7")
        assertTrue(result is AdminIdentification.Unknown)
    }

    @Test
    fun coroutine_abbrechnung_bricht_ab() = runBlocking {
        val started = CountDownLatch(1)
        val release = CompletableDeferred<Unit>()
        val identifier = AdminIdentifier(
            identifyTag = {
                started.countDown()
                try {
                    release.await()
                    JSONObject().put("isAdmin", true)
                } catch (e: CancellationException) {
                    throw e
                }
            },
            timeoutMs = 5_000L
        )

        val job = launch(Dispatchers.IO) { identifier.identify("tag-8") }
        assertTrue("Anfrage startet nicht", started.await(2, TimeUnit.SECONDS))

        job.cancel()
        job.join()

        assertTrue("Coroutine sollte abgebrochen sein", job.isCancelled)
    }
}

private class SingleThreadDispatcher(
    private val executor: ExecutorService
) : CoroutineDispatcher() {
    override fun dispatch(context: CoroutineContext, block: Runnable) {
        executor.execute(block)
    }
}