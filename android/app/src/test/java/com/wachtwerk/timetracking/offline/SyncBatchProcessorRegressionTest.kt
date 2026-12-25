package com.wachtwerk.timetracking.offline

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Regressionstests für die Batch-Bewertung von [SyncBatchProcessor].
 *
 * Die Fälle stammen aus dem Work Order (Priorität 4, Abschnitt 5) und decken
 * die kritischen Grenzfälle ab: fehlendes Receipt, wiederholte Ergebniszeilen,
 * unbekannte Operation-IDs, ambiguous Antworten (202/204/leer) und die
 * Statuscode-Matrix 202/404/409/422/500 sowie gemischt erfolgreiche und
 * abgelehnte Batches.
 *
 * Der Netzwerkabbruch nach einem Server-Commit vor der Antwort wird hier
 * modelliert: die erste Antwort ist verloren (keine Ergebniszeilen), der
 * weitere Versuch liefert einen serverseitigen Dublett-Eintrag mit Receipt.
 * Dies belegt, dass die Operation-ID die Identität bleibt und keine zweite
 * Buchung entsteht; die eigentliche Transaktion prüft der
 * Instrumented-Test (OfflineQueueIntegrationTest).
 */
class SyncBatchProcessorRegressionTest {

    private val processor = SyncBatchProcessor()

    private fun operation(
        id: String,
        status: String = "pending",
        receiptId: String? = null
    ) = PendingOperation(
        operationId = id,
        payloadJson = """{"operationId":"$id"}""",
        status = status,
        createdAt = 1_000L,
        receiptId = receiptId
    )

    private fun result(
        id: String,
        httpStatus: Int,
        status: String? = null,
        eventId: String? = null,
        error: String? = null,
        code: String? = null,
        duplicate: Boolean = false
    ) = SyncResultItem(
        operationId = id,
        status = status,
        httpStatus = httpStatus,
        eventId = eventId,
        error = error,
        code = code,
        errorCode = null,
        duplicate = duplicate,
        raw = """{"operationId":"$id","httpStatus":$httpStatus}"""
    )

    private fun outputs(plan: SyncBatchPlan): List<String> =
        plan.confirmed.map { it.operationId } +
            plan.retry.map { it.operationId } +
            plan.rejected.map { it.operation.operationId } +
            plan.deviceBlocked.map { it.operationId }

    // ---------------------------------------------------------------- Receipt

    @Test
    fun akzeptierteNeueOperationOhneReceiptWirdNichtBestaetigt() {
        val plan = processor.plan(
            pending = listOf(operation("op-1")),
            results = listOf(result("op-1", 200, status = "accepted")),
            now = 2_000L
        )

        // Ohne Serverreceipt ist keine Bestätigung belegt: Die Operation muss
        // wiederholt werden, damit der Server ihr eine Receipt-ID mitliefert.
        assertTrue("Kein stiller Erfolg ohne Receipt", plan.confirmed.isEmpty())
        assertEquals(1, plan.retry.size)
        assertEquals("op-1", plan.retry.single().operationId)
        assertNull(plan.retry.single().receiptId)
        assertEquals("missing_receipt", plan.retry.single().errorCode)
        assertTrue(plan.shouldRetry)
        assertFalse(plan.deviceNotAuthorized)
    }

    @Test
    fun akzeptierteOperationMitVorhandenemReceiptBleibtBestaetigt() {
        val plan = processor.plan(
            pending = listOf(operation("op-1", receiptId = "alt-receipt")),
            results = listOf(result("op-1", 200, status = "accepted")),
            now = 2_100L
        )

        assertEquals(1, plan.confirmed.size)
        assertEquals("alt-receipt", plan.confirmed.single().receiptId)
        assertFalse(plan.shouldRetry)
    }

    @Test
    fun dublettOhneReceiptWirdAuchNichtBestaetigt() {
        val plan = processor.plan(
            pending = listOf(operation("op-1")),
            results = listOf(result("op-1", 200, status = "duplicate", duplicate = true)),
            now = 2_200L
        )

        assertTrue(plan.confirmed.isEmpty())
        assertEquals(1, plan.retry.size)
        assertEquals("missing_receipt", plan.retry.single().errorCode)
        assertTrue(plan.shouldRetry)
    }

    @Test
    fun spateresDublettMitReceiptBestaetigtGenauEineSache() {
        val operation = operation("op-1")
        val verloren = processor.plan(
            pending = listOf(operation),
            results = emptyList(), // Antwort nach Commit war untergegangen
            now = 2_300L
        )
        assertTrue(verloren.shouldRetry)
        assertTrue(verloren.confirmed.isEmpty())

        val wiederholt = processor.plan(
            pending = listOf(operation), // DB-Zeile bleibt unverändert pending
            results = listOf(result("op-1", 200, status = "duplicate", eventId = "später-receipt", duplicate = true)),
            now = 2_400L
        )
        assertEquals(1, wiederholt.confirmed.size)
        assertEquals("später-receipt", wiederholt.confirmed.single().receiptId)
        assertFalse(wiederholt.shouldRetry)
        assertEquals(listOf("op-1"), outputs(wiederholt))
    }

    // ------------------------------------------------------------ Dedupe

    @Test
    fun wiederholteErgebniszeilenErzeugenNurEineBestaetigungProOperation() {
        val plan = processor.plan(
            pending = listOf(operation("op-1"), operation("op-2")),
            results = listOf(
                result("op-1", 201, status = "accepted", eventId = "event-1"),
                result("op-1", 201, status = "accepted", eventId = "event-1"),
                result("op-2", 200, status = "duplicate", eventId = "event-2", duplicate = true)
            ),
            now = 2_500L
        )

        assertEquals("genau eine Bestätigung pro Operation", 2, plan.confirmed.size)
        assertEquals(setOf("op-1", "op-2"), plan.confirmed.map { it.operationId }.toSet())
        assertEquals("event-1", plan.confirmed.first { it.operationId == "op-1" }.receiptId)
        assertEquals("event-2", plan.confirmed.first { it.operationId == "op-2" }.receiptId)
        assertFalse(plan.shouldRetry)
    }

    @Test
    fun wiederholteFehlermeldungenErzeugenNurEinRetry() {
        val plan = processor.plan(
            pending = listOf(operation("op-1")),
            results = listOf(
                result("op-1", 503, error = "temporarily unavailable"),
                result("op-1", 503, error = "temporarily unavailable")
            ),
            now = 2_600L
        )

        assertEquals(1, plan.retry.size)
        assertEquals("op-1", plan.retry.single().operationId)
        assertTrue(plan.shouldRetry)
    }

    // -------------------------------------------------------- Unbekannte IDs

    @Test
    fun unbekannteOperationIdBestaetigtNichtsUndLaesstDieBatchAntwortUnvollstaendig() {
        val plan = processor.plan(
            pending = listOf(operation("op-1"), operation("op-2")),
            results = listOf(
                result("op-1", 200, status = "accepted", eventId = "event-1"),
                result("gibt-es-nicht", 200, status = "accepted", eventId = "event-x")
            ),
            now = 2_700L
        )

        assertEquals(1, plan.confirmed.size)
        assertEquals("op-1", plan.confirmed.single().operationId)
        // op-2 hat keine Ergebniszeile -> nicht als bearbeitet werten.
        assertTrue(plan.retry.none { it.operationId == "op-2" })
        assertTrue(plan.shouldRetry)
        assertFalse(plan.confirmed.any { it.operationId == "gibt-es-nicht" })
    }

    @Test
    fun nurUnbekannteIdsFuehrenZuNeuenVersuchOhneBestaetigung() {
        val plan = processor.plan(
            pending = listOf(operation("op-1")),
            results = listOf(result("fremd", 200, status = "accepted", eventId = "event-fremd")),
            now = 2_800L
        )

        assertTrue(plan.confirmed.isEmpty())
        assertTrue(plan.retry.isEmpty())
        assertTrue(plan.shouldRetry)
    }

    // ----------------------------------------------------- Ambigue Antworten

    @Test
    fun ambiguous204WirdWiederholtUndNichtAbgelehnt() {
        val plan = processor.plan(
            pending = listOf(operation("op-1")),
            results = listOf(result("op-1", 204)),
            now = 2_900L
        )

        assertEquals(1, plan.retry.size)
        assertEquals("op-1", plan.retry.single().operationId)
        assertEquals("ambiguous_status", plan.retry.single().errorCode)
        assertTrue(plan.rejected.isEmpty())
        assertTrue(plan.shouldRetry)
    }

    @Test
    fun ambiguous202WirdWiederholtUndNichtAbgelehnt() {
        val plan = processor.plan(
            pending = listOf(operation("op-1")),
            results = listOf(result("op-1", 202, status = "pending")),
            now = 3_000L
        )

        assertEquals(1, plan.retry.size)
        assertEquals("ambiguous_status", plan.retry.single().errorCode)
        assertTrue(plan.rejected.isEmpty())
        assertTrue(plan.shouldRetry)
    }

    @Test
    fun ambigue2xxOhneBestaetigungsstatusWirdNichtBestaetigt() {
        val plan = processor.plan(
            pending = listOf(operation("op-1")),
            results = listOf(result("op-1", 200, status = "queued", eventId = "event-queued")),
            now = 3_100L
        )

        assertTrue(plan.confirmed.isEmpty())
        assertEquals(1, plan.retry.size)
        assertTrue(plan.shouldRetry)
    }

    @Test
    fun leereErgebnismitEiner204ZeileBleibtUnvollstaendig() {
        val plan = processor.plan(
            pending = listOf(operation("op-1"), operation("op-2")),
            results = listOf(result("op-1", 204)),
            now = 3_200L
        )

        assertTrue(plan.confirmed.isEmpty())
        assertEquals(1, plan.retry.size)
        assertEquals("op-1", plan.retry.single().operationId)
        assertTrue(plan.shouldRetry)
    }

    // ---------------------------------------------------------- Statusmatrix

    @Test
    fun statuscodeMatrixBestimmtRetryAbwehrUndGerätesperre() {
        val pending = listOf(
            "op-404", "op-409", "op-422", "op-400",
            "op-500", "op-503", "op-408", "op-429",
            "op-202", "op-204", "op-401", "op-403"
        ).map { operation(it) }

        val plan = processor.plan(
            pending = pending,
            results = listOf(
                result("op-404", 404, code = "tag_not_found", error = "Tag nicht gefunden"),
                result("op-409", 409, code = "invalid_state_transition", error = "Ungültiger Übergang"),
                result("op-422", 422, code = "no_shift_assignment", error = "Kein Schichtzuordnung"),
                result("op-400", 400, code = "invalid_client_time", error = "Ungültige Zeit"),
                result("op-500", 500),
                result("op-503", 503),
                result("op-408", 408),
                result("op-429", 429),
                result("op-202", 202),
                result("op-204", 204),
                result("op-401", 401, error = "Gerät widerrufen"),
                result("op-403", 403, error = "Gerät gesperrt")
            ),
            now = 3_300L
        )

        // Deterministische Ablehnungen: 400/404/409/422 werden archiviert, nicht wiederholt.
        assertEquals(4, plan.rejected.size)
        assertEquals(setOf("op-400", "op-404", "op-409", "op-422"), plan.rejected.map { it.operation.operationId }.toSet())
        // Ambigue/transient: 202/204/408/429/5xx bleiben pending und werden erneut gesendet.
        assertEquals(6, plan.retry.size)
        assertEquals(
            setOf("op-202", "op-204", "op-408", "op-429", "op-500", "op-503"),
            plan.retry.map { it.operationId }.toSet()
        )
        // Gerätewiderruf: alle betroffenen Operationen als Konflikt, keine stille Löschung.
        assertEquals(2, plan.deviceBlocked.size)
        assertTrue(plan.deviceNotAuthorized)
        assertFalse(plan.shouldRetry)
        assertTrue(plan.confirmed.isEmpty())
        assertTrue(outputs(plan).containsAll(pending.map { it.operationId }))
    }

    @Test
    fun serverfehler500WirdErneutGesendetMitDerselbenOperationId() {
        val plan = processor.plan(
            pending = listOf(operation("op-1")),
            results = listOf(result("op-1", 500, error = "Internal Server Error")),
            now = 3_400L
        )

        val retry = plan.retry.single()
        assertEquals("op-1", retry.operationId)
        assertEquals("server_error", retry.errorCode)
        assertNull(retry.receiptId)
        assertTrue(plan.shouldRetry)
    }

    // ----------------------------------------------------------- Gemischt

    @Test
    fun gemischterBatchMitErfolgAblehnungUndRetry() {
        val plan = processor.plan(
            pending = listOf(operation("op-1"), operation("op-2"), operation("op-3"), operation("op-4")),
            results = listOf(
                result("op-1", 201, status = "accepted", eventId = "event-1"),
                result("op-2", 422, code = "no_shift_assignment", error = "Kein Schichtzuordnung"),
                result("op-3", 503),
                result("op-4", 200, status = "accepted", eventId = "event-4")
            ),
            now = 3_500L
        )

        assertEquals(2, plan.confirmed.size)
        assertEquals(setOf("op-1", "op-4"), plan.confirmed.map { it.operationId }.toSet())
        assertEquals(1, plan.rejected.size)
        assertEquals("op-2", plan.rejected.single().operation.operationId)
        assertEquals(1, plan.retry.size)
        assertEquals("op-3", plan.retry.single().operationId)
        assertTrue(plan.shouldRetry)
        // Die abgelehnte Operation darf nicht erneut gesendet werden.
        assertFalse(plan.retry.any { it.operationId == "op-2" })
        assertFalse(plan.confirmed.any { it.operationId == "op-2" })
    }

    @Test
    fun gemischterBatchOhneJedeErgebniszeileIstKeinErfolg() {
        val plan = processor.plan(
            pending = listOf(operation("op-1"), operation("op-2")),
            results = listOf(result("op-2", 500)),
            now = 3_600L
        )

        assertTrue(plan.confirmed.isEmpty())
        assertEquals(1, plan.retry.size)
        assertTrue(plan.shouldRetry)
    }
}