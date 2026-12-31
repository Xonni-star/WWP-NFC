package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.util.UUID

/**
 * Echte Regressionstests für P1-02: Die ausgewählte Buchungsaktion muss im
 * Offline-Payload und bei jeder späteren Synchronisierung unverändert bleiben.
 *
 * Es laufen die echten Komponenten zusammen:
 * - Room-Datenbank (echte SQLite-Datei, geschlossen und neu geöffnet),
 * - SyncQueue mit stabiler Operation-ID,
 * - OfflineSyncEngine/SyncBatchProcessor,
 * - ein Fake-Transport, der die Aktion protokolliert und serverseitig
 *   idempotente Buchungen und Zustandsablehnungen modelliert.
 *
 * Der Test ersetzt keinen echten Server-/Hardwaretest; er belegt die
 * Aktion-durch-halte-Logik auf Android-/Room-Ebene ohne Produktionsdaten.
 */
@RunWith(AndroidJUnit4::class)
class RequestedActionOfflineSyncTest {

    private companion object {
        const val DEVICE_ID = "test-device"
    }

    private lateinit var context: Context
    private lateinit var database: OfflineDatabase
    private lateinit var databaseName: String
    private lateinit var fake: ActionAwareFakeTransport

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        databaseName = "requested-action-${UUID.randomUUID()}.db"
        database = Room.databaseBuilder(context, OfflineDatabase::class.java, databaseName).build()
        installDatabase(database)
        fake = ActionAwareFakeTransport()
    }

    @After
    fun tearDown() {
        database.close()
        clearDatabaseInstance()
        context.deleteDatabase(databaseName)
    }

    @Test
    fun jedeAktion_wirdImPayloadOfflineGespeichertUndBeimSyncExaktUebertragen() = runBlocking {
        val cases = listOf(
            ActionCase("check_in", "checked_out"),
            ActionCase("check_out", "checked_in"),
            ActionCase("break_start", "checked_in"),
            ActionCase("break_end", "on_break")
        )

        for ((action, initialState) in cases) {
            val tag = "TAG-$action"
            val operationId = "OP-$action"
            val payload = bookingPayload(operationId, tag, action)

            val stored = SyncQueue.enqueue(context, operationId, payload, DEVICE_ID)
            assertTrue("Aktion $action muss lokal gespeichert werden", stored is EnqueueResult.Stored)

            // App-Neustart: Datenbank schließen und aus der Datei neu öffnen.
            reopenDatabase()
            val row = database.pendingOperations().get(operationId)
            assertNotNull("Offline-Zeile muss nach dem Reopen existieren", row)
            val storedPayload = JSONObject(row!!.payloadJson)
            assertEquals("operationId bleibt", operationId, storedPayload.getString("operationId"))
            assertEquals("requestedAction bleibt", action, storedPayload.getString("requestedAction"))
            assertEquals("deviceId bleibt", DEVICE_ID, storedPayload.getString("deviceId"))
            assertEquals("tagId bleibt", tag, storedPayload.getString("tagId"))
            assertTrue("sequenceNo bleibt", storedPayload.has("sequenceNo"))
            assertTrue("clientTime bleibt", storedPayload.has("clientTime"))

            fake.seedState(tag, initialState)
            val outcome = OfflineSyncEngine(RoomQueueStore(database.pendingOperations())).runOnce(fake)

            assertEquals("Aktion $action muss bestätigt werden", 1, outcome.confirmed)
            assertEquals("Keine Ablehnung für $action", 0, outcome.rejected)
            assertEquals(
                "Server muss genau die Aktion $action buchen",
                action,
                fake.booked.single { it.operationId == operationId }.action
            )
            assertEquals("Warteschlange ist nach Receipt leer", 0, SyncQueue.pendingCount(context))

            // Erneuter Sendeversuch mit derselben Operation-ID: Dublett, keine
            // zweite Buchung, Receipt bleibt derselbe.
            SyncQueue.enqueue(context, operationId, payload, DEVICE_ID)
            val retry = OfflineSyncEngine(RoomQueueStore(database.pendingOperations())).runOnce(fake)
            assertEquals("Erneuter Versuch bestätigt über Dublett", 1, retry.confirmed)
            assertEquals("Keine Doppelbuchung", 1, fake.booked.count { it.operationId == operationId })
            assertEquals("Receipt bleibt derselbe", fake.booked.single { it.operationId == operationId }.eventId,
                fake.receipts.getValue(operationId))
        }
    }

    @Test
    fun unzulässigeAktionWirdAbgelehntUndBleibtNachvollziehbar() = runBlocking {
        val tag = "TAG-REJECT"
        val operationId = "OP-REJECT"
        val payload = bookingPayload(operationId, tag, "check_out")
        SyncQueue.enqueue(context, operationId, payload, DEVICE_ID)

        // Mitarbeiter ist bereits ausgehen; "Gehen" ist nicht erlaubt.
        fake.seedState(tag, "checked_out")
        val outcome = OfflineSyncEngine(RoomQueueStore(database.pendingOperations())).runOnce(fake)

        assertEquals("Keine Buchung", 0, outcome.confirmed)
        assertEquals("Aktion wird abgelehnt", 1, outcome.rejected)
        assertEquals("Kein Serverbuchungseintrag", 0, fake.booked.count { it.operationId == operationId })

        val row = database.pendingOperations().get(operationId)
        assertNotNull("Abgelehnter Vorgang muss erhalten bleiben", row)
        assertEquals("Status rejected", "rejected", row!!.status)
        val stored = JSONObject(row.payloadJson)
        assertEquals("Aktion bleibt im abgelehnten Payload", "check_out", stored.getString("requestedAction"))
        assertEquals("Operation-ID bleibt", operationId, stored.getString("operationId"))

        // Abgelehnte Vorgänge werden nicht automatisch erneut gesendet.
        val attemptsBefore = fake.attempts.size
        OfflineSyncEngine(RoomQueueStore(database.pendingOperations())).runOnce(fake)
        assertEquals("Kein automatischer erneuter Versuch", attemptsBefore, fake.attempts.size)
    }

    @Test
    fun mehrereOfflineBuchungenInEinemBatch_behaltenJedeAktion() = runBlocking {
        val cases = listOf(
            BatchCase("check_in", "checked_out", "TAG-BATCH-1"),
            BatchCase("break_start", "checked_in", "TAG-BATCH-2"),
            BatchCase("break_end", "on_break", "TAG-BATCH-3"),
            BatchCase("check_out", "checked_in", "TAG-BATCH-4")
        )
        cases.forEach { case ->
            fake.seedState(case.tag, case.initialState)
            SyncQueue.enqueue(context, "OP-${case.tag}", bookingPayload("OP-${case.tag}", case.tag, case.action), DEVICE_ID)
        }
        reopenDatabase()

        val outcome = OfflineSyncEngine(RoomQueueStore(database.pendingOperations())).runOnce(fake)

        assertEquals("Alle vier Aktionen werden bestätigt", 4, outcome.confirmed)
        assertEquals(0, outcome.rejected)
        val bookedActions = fake.booked.map { it.action }.toSet()
        assertEquals(setOf("check_in", "break_start", "break_end", "check_out"), bookedActions)
        cases.forEach { case ->
            assertTrue(
                "Aktion ${case.action} für ${case.tag} muss gebucht sein",
                fake.booked.any { it.action == case.action && it.operationId == "OP-${case.tag}" }
            )
        }
    }

    @Test
    fun teilweiseErfolgreicherBatch_buchttNurErlaubteUndBehaeltAbgelehnte() = runBlocking {
        val okTag = "TAG-OK-1"
        val rejectTag = "TAG-REJ-1"
        val okTag2 = "TAG-OK-2"
        fake.seedState(okTag, "checked_out")
        fake.seedState(rejectTag, "checked_out")
        fake.seedState(okTag2, "checked_in")

        SyncQueue.enqueue(context, "OP-PARTIAL-1", bookingPayload("OP-PARTIAL-1", okTag, "check_in"), DEVICE_ID)
        SyncQueue.enqueue(context, "OP-PARTIAL-2", bookingPayload("OP-PARTIAL-2", rejectTag, "check_out"), DEVICE_ID)
        SyncQueue.enqueue(context, "OP-PARTIAL-3", bookingPayload("OP-PARTIAL-3", okTag2, "check_out"), DEVICE_ID)
        reopenDatabase()

        val outcome = OfflineSyncEngine(RoomQueueStore(database.pendingOperations())).runOnce(fake)

        assertEquals("Zwei Vorgänge werden bestätigt", 2, outcome.confirmed)
        assertEquals("Ein Vorgang wird abgelehnt", 1, outcome.rejected)
        assertEquals("Genau die erlaubten Aktionen sind gebucht", setOf("check_in", "check_out"), fake.booked.map { it.action }.toSet())
        assertEquals("Keine Doppelbuchung", 2, fake.booked.size)

        val rejected = database.pendingOperations().get("OP-PARTIAL-2")
        assertNotNull("Abgelehnter Vorgang muss erhalten bleiben", rejected)
        assertEquals("Status rejected", "rejected", rejected!!.status)
        assertEquals("Aktion bleibt im abgelehnten Payload", "check_out",
            JSONObject(rejected.payloadJson).getString("requestedAction"))

        // Der abgelehnte Vorgang wird nicht automatisch erneut gesendet.
        val attemptsBefore = fake.attempts.size
        OfflineSyncEngine(RoomQueueStore(database.pendingOperations())).runOnce(fake)
        assertEquals("Kein automatischer erneuter Versuch", attemptsBefore, fake.attempts.size)
    }

    @Test
    fun abbruchVorDerUbertragung_laesstDieQueueUnveraendert() = runBlocking {
        val tag = "TAG-BEFORE-SEND"
        fake.seedState(tag, "checked_out")
        val operationId = "OP-BEFORE-SEND"
        SyncQueue.enqueue(context, operationId, bookingPayload(operationId, tag, "check_in"), DEVICE_ID)
        reopenDatabase()

        fake.failNextSync = true
        val first = OfflineSyncEngine(RoomQueueStore(database.pendingOperations())).runOnce(fake)
        assertEquals("Keine Bestätigung", 0, first.confirmed)
        val row = database.pendingOperations().get(operationId)
        assertNotNull("Vorgang muss nach dem Abbruch erhalten bleiben", row)
        assertEquals("Vorgang bleibt pending", "pending", row!!.status)
        assertEquals("Operation-ID bleibt", operationId, JSONObject(row.payloadJson).getString("operationId"))

        fake.failNextSync = false
        val retry = OfflineSyncEngine(RoomQueueStore(database.pendingOperations())).runOnce(fake)
        assertEquals("Erneuter Versuch bestätigt", 1, retry.confirmed)
        assertEquals("Genau eine Buchung", 1, fake.booked.count { it.operationId == operationId })
    }

    @Test
    fun abbruchNachCommitVorReceipt_wiederholtDieselbeOperationUndBuchtNichtDoppelt() = runBlocking {
        val tag = "TAG-AFTER-COMMIT"
        fake.seedState(tag, "checked_out")
        val operationId = "OP-AFTER-COMMIT"
        SyncQueue.enqueue(context, operationId, bookingPayload(operationId, tag, "check_in"), DEVICE_ID)
        reopenDatabase()

        fake.failAfterCommitOperationId = operationId
        val first = OfflineSyncEngine(RoomQueueStore(database.pendingOperations())).runOnce(fake)
        assertEquals("Der Abbruch lässt den Vorgang offen", 0, first.confirmed)
        val row = database.pendingOperations().get(operationId)
        assertNotNull("Vorgang muss nach dem Abbruch erhalten bleiben", row)
        assertEquals("Vorgang bleibt pending", "pending", row!!.status)

        // Der Server hat bereits gebucht; der nächste Versuch meldet das Dublett.
        fake.failAfterCommitOperationId = null
        val retry = OfflineSyncEngine(RoomQueueStore(database.pendingOperations())).runOnce(fake)
        assertEquals("Erneuter Versuch bestätigt", 1, retry.confirmed)
        assertEquals("Keine Doppelbuchung", 1, fake.booked.count { it.operationId == operationId })
        assertEquals("Aktion bleibt check_in", "check_in", fake.booked.single { it.operationId == operationId }.action)
        assertEquals("Receipt bleibt derselbe",
            fake.receipts.getValue(operationId),
            fake.booked.single { it.operationId == operationId }.eventId)
    }

    private fun bookingPayload(operationId: String, tagId: String, requestedAction: String): JSONObject =
        JSONObject()
            .put("operationId", operationId)
            .put("sequenceNo", 1L)
            .put("deviceId", DEVICE_ID)
            .put("tagId", tagId)
            .put("clientTime", "2026-12-31T08:00:00Z")
            .put("requestedAction", requestedAction)

    private fun reopenDatabase() {
        database.close()
        database = Room.databaseBuilder(context, OfflineDatabase::class.java, databaseName).build()
        installDatabase(database)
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

    private data class ActionCase(val action: String, val initialState: String)
    private data class BatchCase(val action: String, val initialState: String, val tag: String)

    /**
     * Fake-Server mit serverseitiger Idempotenz und einer kleinen
     * Zustandsmaschine pro Ausweis. Er protokolliert die tatsächlich
     * übertragene Aktion und bucht genau diese Aktion.
     */
    private class ActionAwareFakeTransport : SyncBatchTransport {
        data class Booking(val operationId: String, val action: String, val eventId: String)

        val attempts = mutableListOf<Pair<String, String>>()
        val booked = mutableListOf<Booking>()
        val receipts = mutableMapOf<String, String>()
        private val states = mutableMapOf<String, String>()
        var failNextSync = false
        var failAfterCommitOperationId: String? = null

        fun seedState(tagId: String, state: String) {
            states[tagId] = state
        }

        override suspend fun sync(operations: JSONArray): JSONObject {
            if (failNextSync) {
                failNextSync = false
                throw IOException("Verbindungsabbruch vor der Übertragung")
            }
            val results = JSONArray()
            for (index in 0 until operations.length()) {
                val operation = operations.getJSONObject(index)
                val operationId = operation.getString("operationId")
                val action = operation.optString("requestedAction")
                attempts += operationId to action

                val existingReceipt = receipts[operationId]
                if (existingReceipt != null) {
                    // Serverseitiges Dublett: gleiche Operation-ID, bestehender Receipt.
                    results.put(resultItem(operationId, 200, "accepted", existingReceipt, null, null, true))
                    continue
                }

                val tagId = operation.getString("tagId")
                val currentState = states[tagId] ?: "checked_out"
                val allowed = when (action) {
                    "check_in" -> currentState == "checked_out"
                    "check_out" -> currentState == "checked_in" || currentState == "on_break"
                    "break_start" -> currentState == "checked_in"
                    "break_end" -> currentState == "on_break"
                    else -> false
                }
                if (!allowed) {
                    results.put(resultItem(operationId, 409, null, null,
                        "requested_action_not_allowed", "Aktion ist im aktuellen Zustand nicht erlaubt", false))
                    continue
                }

                val newState = when (action) {
                    "check_in" -> "checked_in"
                    "check_out" -> "checked_out"
                    "break_start" -> "on_break"
                    "break_end" -> "checked_in"
                    else -> currentState
                }
                states[tagId] = newState
                val eventId = "event-$operationId-$action"
                receipts[operationId] = eventId
                booked += Booking(operationId, action, eventId)
                if (failAfterCommitOperationId == operationId) {
                    // Der Server hat committet, die Antwort kommt aber nicht an.
                    // Der nächste Versuch muss über die Operation-ID dasselbe
                    // Dublett erhalten und darf nicht erneut buchen.
                    throw IOException("Verbindungsabbruch nach Server-Commit vor Receipt")
                }
                results.put(resultItem(operationId, 201, "accepted", eventId, null, null, false))
            }
            return JSONObject().put("results", results)
        }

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
}