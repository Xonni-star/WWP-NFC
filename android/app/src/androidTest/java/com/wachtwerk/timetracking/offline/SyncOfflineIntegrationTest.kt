package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.work.BackoffPolicy
import androidx.work.Configuration
import androidx.work.ExistingWorkPolicy
import androidx.work.ListenableWorker
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.testing.TestDriver
import androidx.work.testing.WorkManagerTestInitHelper
import androidx.room.Room
import com.google.common.util.concurrent.ListenableFuture
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID
import java.util.concurrent.Executor
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Instrumentierter Integrationstest für die Offline-Synchronisierung.
 *
 * Es laufen die echten Komponenten zusammen:
 * - Room-Datenbank [OfflineDatabase] (echte SQLite-Datei, je Test ein eigener Name),
 * - lokale Warteschlange [SyncQueue],
 * - [SyncWorker] inkl. [SyncBatchProcessor]-Entscheidung,
 * - [WorkManager] im Testmodus mit echtem TestScheduler,
 * - ein injizierbarer [SyncBatchTransport]-Fake statt des Netzwerks.
 *
 * Der Fake modelliert einen Server mit serverseitiger Idempotenz
 * (Operation-ID -> Receipt) und kann Offline, Teilschläge, dauerhafte Fehler,
 * einen Gerätewiderruf (403) sowie einen Abbruch nach Server-Commit vor der
 * Antwort simulieren.
 *
 * Der Test ersetzt keinen echten Hardwaretest; er belegt die Abläufe auf
 * echter Android-/Room-/WorkManager-Ebene ohne Produktionsdaten.
 */
@RunWith(AndroidJUnit4::class)
class SyncOfflineIntegrationTest {

    private companion object {
        const val WORK_PREFIX = "sync-it-"
    }

    private lateinit var context: Context
    private lateinit var database: OfflineDatabase
    private lateinit var databaseName: String
    private lateinit var fake: FakeSyncTransport
    private lateinit var workManager: WorkManager
    private var testDriver: TestDriver? = null

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        fake = FakeSyncTransport()

        // WorkManager im Testmodus; der Worker erhält den Fake-Transport.
        // Die Produktionskonfiguration (DefaultSyncBatchTransport) bleibt unverändert.
        val configuration = Configuration.Builder()
            .setWorkerFactory(object : WorkerFactory() {
                override fun createWorker(
                    appContext: Context,
                    workerClassName: String,
                    params: WorkerParameters
                ): ListenableWorker = SyncWorker(appContext, params, fake)
            })
            .build()
        WorkManagerTestInitHelper.initializeTestWorkManager(
            context,
            configuration,
            WorkManagerTestInitHelper.ExecutorsMode.PRESERVE_EXECUTORS
        )
        workManager = WorkManager.getInstance(context)
        testDriver = WorkManagerTestInitHelper.getTestDriver(context)

        databaseName = "sync-it-${UUID.randomUUID()}.db"
        database = Room.databaseBuilder(context, OfflineDatabase::class.java, databaseName).build()
        installDatabase(database)
    }

    @After
    fun tearDown() {
        runBlocking {
            workManager.cancelAllWork()
            delay(300)
        }
        database.close()
        clearDatabaseInstance()
        context.deleteDatabase(databaseName)
    }

    // ------------------------------------------------------------------ Tests

    @Test
    fun onlineMehrereBuchungenWerdenEinmalMitReceiptSynchronisiert() = runBlocking {
        // Serverseitig wiederholte Ergebniszeile dürfen keine zweite
        // Bestätigung erzeugen (Dedupe auf Operation-ID).
        fake.duplicateResultRows = true
        enqueueOperations(5, "op")

        val info = enqueueAndRun("online")

        assertEquals("Work muss erfolgreich sein", WorkInfo.State.SUCCEEDED, info.state)
        assertEquals("Genau ein Synchronisierungsversuch", 1, fake.attempts.size)
        assertEquals(5, fake.attempts.single().size)
        assertEquals("Server hat jede Buchung genau einmal", 5, fake.serverBookingCount)
        assertEquals("Lokale Warteschlange ist leer", 0, SyncQueue.pendingCount(context))
        assertEquals(0, database.pendingOperations().conflictCount())
        assertEquals(0, database.pendingOperations().rejectedCount())
        assertEquals("Fünf Receipts sind serverseitig vorhanden", 5, fake.receiptCount)
    }

    @Test
    fun offlineBleibtGespeichertundSyncNachWiederherstellung() = runBlocking {
        fake.networkError = true
        enqueueOperations(3, "op")

        val info = enqueueAndRun("offline")

        assertEquals("Nach Wiederherstellung muss der Work erfolgreich sein", WorkInfo.State.SUCCEEDED, info.state)
        assertEquals("Zwei Versuche: Offline, dann erfolgreich", 2, fake.attempts.size)
        assertEquals("Erster Versuch enthält alle drei Buchungen", listOf("op-0", "op-1", "op-2"), fake.attempts[0])
        assertEquals("Derselbe Datensatz wird erneut gesendet", listOf("op-0", "op-1", "op-2"), fake.attempts[1])
        assertEquals("Server hat genau drei Buchungen (keine Doppelbuchung)", 3, fake.serverBookingCount)
        assertEquals(0, SyncQueue.pendingCount(context))
    }

    @Test
    fun appNeustartReopenDatenbankUndAutomatischeSynchronisierung() = runBlocking {
        enqueueOperations(2, "vor")
        assertEquals(
            "Erste Synchronisierung",
            WorkInfo.State.SUCCEEDED,
            enqueueAndRun("vorher").state
        )
        assertEquals(2, fake.serverBookingCount)

        // App-Neustart simulieren: Datenbank schließen und aus der Datei neu öffnen.
        database.close()
        database = Room.databaseBuilder(context, OfflineDatabase::class.java, databaseName).build()
        installDatabase(database)
        assertEquals("Nach dem Reopen sind keine offenen Buchungen mehr", 0, SyncQueue.pendingCount(context))

        enqueueOperations(2, "nach")
        val info = enqueueAndRun("nachher")

        assertEquals("Neue Buchungen werden nach dem Reopen synchronisiert", WorkInfo.State.SUCCEEDED, info.state)
        assertEquals("Beide neuen Buchungen liegen auf dem Server", 4, fake.serverBookingCount)
        assertEquals("Der zweite Sync sendet nur die neuen Operationen", listOf("nach-0", "nach-1"), fake.attempts.last())
        assertEquals(0, SyncQueue.pendingCount(context))
    }

    @Test
    fun teilweiserBatchWiederholttNurDenOffenenTeil() = runBlocking {
        // op-1 antwortet zunächst mit 503 (transient, ohne Commit).
        fake.overrides["op-1"] = FakeSyncTransport.Override.Ambiguous(503)
        fake.consumeOverridesAfterFirstAttempt = true
        enqueueOperations(3, "op")

        val info = enqueueAndRun("teilweise")

        assertEquals("Nach dem Retry muss der Work erfolgreich sein", WorkInfo.State.SUCCEEDED, info.state)
        assertEquals("Erster Versuch mit allen drei Operationen", listOf("op-0", "op-1", "op-2"), fake.attempts[0])
        assertEquals("Nur der offene Teil wird erneut gesendet", listOf("op-1"), fake.attempts[1])
        assertEquals("Drei Buchungen, op-1 nur einmal auf dem Server", 3, fake.serverBookingCount)
        assertEquals(0, SyncQueue.pendingCount(context))
        assertEquals(0, database.pendingOperations().rejectedCount())
    }

    @Test
    fun dauerhafteFehlerWerdenAbgelehntUndNichtGeloeschent() = runBlocking {
        listOf("op-0", "op-1", "op-2").forEach { id ->
            fake.overrides[id] = FakeSyncTransport.Override.Reject(
                code = "no_shift_assignment",
                error = "Keine gültige serverseitige Dienstplanzuordnung",
                httpStatus = 422
            )
        }
        enqueueOperations(3, "op")

        val info = enqueueAndRun("dauerhaft")

        // Deterministische Ablehnung: kein endloser Retry, aber auch keine Löschung.
        assertEquals("Work muss erfolgreich abgeschlossen sein (kein Retry)", WorkInfo.State.SUCCEEDED, info.state)
        assertEquals(0, SyncQueue.pendingCount(context))
        assertEquals(3, database.pendingOperations().rejectedCount())
        assertEquals(0, fake.serverBookingCount)
        assertEquals(
            "Abgelehnte Vorgänge bleiben als Rejected erhalten",
            listOf("op-0", "op-1", "op-2"),
            rejectedOperationIds()
        )
    }

    @Test
    fun geraetewiderruf403HaeltAlleAlsKonfliktOhneLoeschung() = runBlocking {
        listOf("op-0", "op-1", "op-2").forEach { id ->
            fake.overrides[id] = FakeSyncTransport.Override.Reject(
                code = "device_blocked",
                error = "Gerät ist gesperrt oder nicht mehr freigegeben",
                httpStatus = 403
            )
        }
        enqueueOperations(3, "op")

        val info = enqueueAndRun("widerruf")

        assertEquals(
            "Worker endet mit failure: keine stille Erfolgsmeldung",
            WorkInfo.State.FAILED,
            info.state
        )
        assertEquals(3, database.pendingOperations().conflictCount())
        assertEquals(0, SyncQueue.pendingCount(context))
        assertEquals(0, fake.serverBookingCount)
        assertEquals(
            "Alle Vorgänge bleiben als Konflikt erhalten (keine stille Löschung)",
            listOf("op-0", "op-1", "op-2"),
            conflictOperationIds()
        )
    }

    @Test
    fun abbruchNachCommitDannDublettOhneDoppelbuchung() = runBlocking {
        // Der Server committet, die Antwort geht aber verloren.
        fake.loseResponseAfterCommit = true
        enqueueOperations(2, "op")

        val info = enqueueAndRun("abbruch")

        assertEquals("Nach dem späteren Dublett muss der Work erfolgreich sein", WorkInfo.State.SUCCEEDED, info.state)
        assertEquals("Zwei Versuche: verlorene Antwort, dann Dublett", 2, fake.attempts.size)
        assertEquals("Server hat jede Buchung genau einmal", 2, fake.serverBookingCount)
        assertEquals(0, SyncQueue.pendingCount(context))
        assertEquals(0, database.pendingOperations().conflictCount())
        assertEquals(0, database.pendingOperations().rejectedCount())
        assertEquals("Zwei Receipts auf dem Server", 2, fake.receiptCount)
    }

    @Test
    fun unbekannteErgebniszeilenWerdenIgnoriert() = runBlocking {
        // Die Serverantwort enthält eine Zeile für eine nicht lokale Operation.
        fake.extraUnknownOperationId = "fremd-op"
        enqueueOperations(2, "op")

        val info = enqueueAndRun("unbekannt")

        assertEquals("Bekannte Operationen bleiben unberührt", WorkInfo.State.SUCCEEDED, info.state)
        assertEquals(2, fake.serverBookingCount)
        assertEquals(0, SyncQueue.pendingCount(context))
    }

    // -------------------------------------------------------------- Hilfen

    private fun enqueueOperations(count: Int, prefix: String) = runBlocking {
        repeat(count) { index ->
            SyncQueue.enqueue(
                context,
                "$prefix-$index",
                JSONObject()
                    .put("operationId", "$prefix-$index")
                    .put("eventType", if (index % 2 == 0) "check_in" else "check_out")
                    .put("employeeId", "test-$prefix")
                    .put("tagId", "TEST-TAG-$prefix")
                    .put("clientTime", "2026-12-25T08:00:00Z")
            )
        }
    }

    private suspend fun enqueueAndRun(tag: String, backoffSeconds: Long = 1L): WorkInfo {
        val name = WORK_PREFIX + tag
        val request = OneTimeWorkRequestBuilder<SyncWorker>()
            .setBackoffCriteria(BackoffPolicy.LINEAR, backoffSeconds * 1000L, TimeUnit.SECONDS)
            .build()
        workManager.enqueueUniqueWork(name, ExistingWorkPolicy.KEEP, request)
        return awaitTerminal(name)
    }

    private suspend fun awaitTerminal(name: String, timeoutSeconds: Long = 30): WorkInfo {
        val deadline = System.currentTimeMillis() + timeoutSeconds * 1000
        while (System.currentTimeMillis() < deadline) {
            val infos = workManager.getWorkInfosForUniqueWork(name).await()
            val terminal = infos.firstOrNull {
                it.state == WorkInfo.State.SUCCEEDED ||
                    it.state == WorkInfo.State.FAILED ||
                    it.state == WorkInfo.State.CANCELLED
            }
            if (terminal != null) return terminal
            // Der TestScheduler ist nicht zeitbasiert: einen angehebbenen Retry
            // freigeben, damit er im Test läuft (Produktion behält ihren Backoff).
            val running = infos.firstOrNull {
                it.state == WorkInfo.State.ENQUEUED || it.state == WorkInfo.State.BLOCKED
            }
            val runningId = running?.id
            if (runningId != null && (running?.runAttemptCount ?: 0) > 0) {
                testDriver?.setInitialDelayMet(runningId)
                testDriver?.setAllConstraintsMet(runningId)
            }
            delay(150)
        }
        throw AssertionError("Synchronisierung '$name' hat innerhalb von ${timeoutSeconds}s nicht abgeschlossen")
    }

    private fun <T> ListenableFuture<T>.await(): T {
        val latch = CountDownLatch(1)
        val result = AtomicReference<T>()
        val error = AtomicReference<Throwable>()
        addListener(
            Runnable {
                try {
                    result.set(get())
                } catch (throwable: Throwable) {
                    error.set(throwable)
                } finally {
                    latch.countDown()
                }
            },
            Executor { it.run() }
        )
        assertTrue("Zeitüberschreitung beim Warten auf WorkManager-Antwort", latch.await(20, TimeUnit.SECONDS))
        error.get()?.let { throw it }
        return result.get()
    }

    private fun rejectedOperationIds(): List<String> = queryOperationIds("rejected")

    private fun conflictOperationIds(): List<String> = queryOperationIds("conflict")

    private fun queryOperationIds(status: String): List<String> =
        database.openHelper.readableDatabase
            .query("SELECT operationId FROM pending_operations WHERE status = '$status' ORDER BY operationId")
            .use { cursor ->
                buildList {
                    while (cursor.moveToNext()) add(cursor.getString(0))
                }
            }

    private fun installDatabase(target: OfflineDatabase) {
        val field = OfflineDatabase::class.java.getDeclaredField("instance")
        field.isAccessible = true
        field.set(null, target)
    }

    private fun clearDatabaseInstance() {
        val field = OfflineDatabase::class.java.getDeclaredField("instance")
        field.isAccessible = true
        field.set(null, null)
    }
}

/**
 * Fake-Server für den Sync-Batch mit serverseitiger Idempotenz.
 *
 * Belegt nur die für den Test nötigen Antwortformen, die der Produktions-
 * Server auch liefert (operationId, httpStatus, status, eventId, duplicate,
 * code, error). Es enthält keine echten Mitarbeiter- oder Dokumentdaten.
 */
private class FakeSyncTransport : SyncBatchTransport {

    sealed class Override {
        data class Reject(
            val code: String,
            val error: String,
            val httpStatus: Int = 422
        ) : Override()

        data class Ambiguous(val httpStatus: Int) : Override()
    }

    private val receipts = LinkedHashMap<String, String>()
    val attempts = mutableListOf<List<String>>()
    val overrides = mutableMapOf<String, Override>()

    /** Simuliert einen Netzwerkabbruch (Exception ohne HTTP-Antwort). */
    var networkError = false

    /** Simuliert: Server committet, Antwort verloren. */
    var loseResponseAfterCommit = false

    /** Zusätzliche Ergebniszeile für eine nicht lokale Operation. */
    var extraUnknownOperationId: String? = null

    /** Dieselbe Ergebniszeile wird zweimal gesendet (Dedupe-Test). */
    var duplicateResultRows = false

    /** Override nach dem ersten Versuch verbrauchen (z. B. transitorisches 503). */
    var consumeOverridesAfterFirstAttempt = false

    val receiptCount: Int get() = receipts.size

    val serverBookingCount: Int get() = receipts.size

    override suspend fun sync(operations: JSONArray): JSONObject {
        val ids = List(operations.length()) { index ->
            operations.getJSONObject(index).getString("operationId")
        }
        attempts += ids

        if (networkError) {
            networkError = false
            throw java.io.IOException("Simulierter Netzwerkabbruch vor der Antwort")
        }

        if (loseResponseAfterCommit) {
            loseResponseAfterCommit = false
            // Der Server hat die Buchungen gespeichert, die Client-Antwort fehlt.
            ids.forEach { id -> receipts.getOrPut(id) { newReceipt(id) } }
            throw java.io.IOException("Verbindung nach Server-Commit abgebrochen")
        }

        val results = JSONArray()
        ids.forEach { id ->
            var override = overrides[id]
            if (override != null && consumeOverridesAfterFirstAttempt) {
                overrides.remove(id)
            }
            when (override) {
                is Override.Reject -> results.put(
                    resultItem(id, override.httpStatus, null, null, override.code, override.error, false)
                )
                is Override.Ambiguous -> results.put(
                    resultItem(id, override.httpStatus, null, null, null, null, false)
                )
                null -> {
                    val existing = receipts[id]
                    if (existing != null) {
                        // Serverseitiges Dublett: gleiche Operation-ID, bestehender Receipt.
                        results.put(resultItem(id, 200, "duplicate", existing, null, null, true))
                        if (duplicateResultRows) {
                            results.put(resultItem(id, 200, "duplicate", existing, null, null, true))
                        }
                    } else {
                        val receipt = newReceipt(id)
                        receipts[id] = receipt
                        results.put(resultItem(id, 201, "accepted", receipt, null, null, false))
                        if (duplicateResultRows) {
                            results.put(resultItem(id, 201, "accepted", receipt, null, null, false))
                        }
                    }
                }
            }
        }

        extraUnknownOperationId?.let { unknown ->
            results.put(resultItem(unknown, 200, "accepted", "event-fremd", null, null, false))
        }

        return JSONObject().put("results", results)
    }

    private fun newReceipt(operationId: String): String = "receipt-$operationId-${receipts.size + 1}"

    private fun resultItem(
        operationId: String,
        httpStatus: Int,
        status: String?,
        eventId: String?,
        code: String?,
        error: String?,
        duplicate: Boolean
    ): JSONObject = JSONObject()
        .put("operationId", operationId)
        .put("httpStatus", httpStatus)
        .apply {
            if (status != null) put("status", status)
            if (eventId != null) put("eventId", eventId)
            if (code != null) put("code", code)
            if (error != null) put("error", error)
            put("duplicate", duplicate)
        }
}