package com.wachtwerk.timetracking.offline

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Unit-Tests für die Batch-Entscheidung von SyncWorker.
 *
 * Diese Tests simulieren Serverantworten. Sie ersetzen keinen echten
 * Hardware- oder Integrationstest; sie belegen aber die kritische
 * Idempotenz-Logik (Bestätigung, Retry, Ablehnung, Gerätesperre) ohne
 * Netzwerk und Datenbank.
 */
class SyncBatchProcessorTest {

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
        raw = "{\"operationId\":\"$id\",\"httpStatus\":$httpStatus}"
    )

    @Test
    fun acceptedAndDuplicateResultsAreConfirmedWithReceipt() {
        val plan = processor.plan(
            pending = listOf(operation("op-1"), operation("op-2")),
            results = listOf(
                result("op-1", 200, status = "accepted", eventId = "event-1"),
                result("op-2", 201, status = "duplicate", eventId = "event-2", duplicate = true)
            ),
            now = 5_000L
        )

        assertEquals(2, plan.confirmed.size)
        assertTrue(plan.retry.isEmpty())
        assertTrue(plan.rejected.isEmpty())
        assertFalse(plan.shouldRetry)
        assertFalse(plan.deviceNotAuthorized)

        val first = plan.confirmed.first { it.operationId == "op-1" }
        assertEquals("confirmed", first.status)
        assertEquals("accepted", first.serverStatus)
        assertEquals("event-1", first.receiptId)
        assertEquals(5_000L, first.lastAttemptAt)

        val duplicate = plan.confirmed.first { it.operationId == "op-2" }
        assertEquals("confirmed", duplicate.status)
        assertEquals("event-2", duplicate.receiptId)
    }

    @Test
    fun partialSuccessKeepsRetryableOperationPendingForNextAttempt() {
        val plan = processor.plan(
            pending = listOf(operation("op-1"), operation("op-2")),
            results = listOf(
                result("op-1", 200, status = "accepted", eventId = "event-1"),
                result("op-2", 503, error = "temporarily unavailable")
            ),
            now = 6_000L
        )

        assertEquals(1, plan.confirmed.size)
        assertEquals(1, plan.retry.size)
        assertTrue(plan.rejected.isEmpty())
        assertTrue(plan.shouldRetry)

        val retry = plan.retry.single()
        assertEquals("op-2", retry.operationId)
        assertEquals("pending", retry.status)
        assertEquals("server_error", retry.errorCode)
        assertNull(retry.receiptId)
        assertEquals(6_000L, retry.lastAttemptAt)
    }

    @Test
    fun deterministicRejectionIsAuditedAndNotRetried() {
        val plan = processor.plan(
            pending = listOf(operation("op-1")),
            results = listOf(
                result("op-1", 400, code = "shift_window", error = "Outside shift")
            ),
            now = 7_000L
        )

        assertTrue(plan.confirmed.isEmpty())
        assertTrue(plan.retry.isEmpty())
        assertEquals(1, plan.rejected.size)
        assertFalse(plan.shouldRetry)

        val rejected = plan.rejected.single()
        assertEquals("op-1", rejected.operation.operationId)
        assertEquals("shift_window", rejected.code)
        assertEquals("Outside shift", plan.lastError)
        assertTrue(rejected.serverResponse.contains("op-1"))
    }

    @Test
    fun missingResultForcesRetryWithoutMarkingTheOperationAsHandled() {
        val plan = processor.plan(
            pending = listOf(operation("op-1"), operation("op-2")),
            results = listOf(result("op-1", 200, status = "accepted", eventId = "event-1")),
            now = 8_000L
        )

        assertEquals(1, plan.confirmed.size)
        // op-2 kommt in keiner Ergebnismenge vor: der Worker lässt sie unverändert
        // pending im Offline-Database und wiederholt den Batch.
        val allOutputs = plan.confirmed + plan.retry + plan.rejected.map { it.operation.operationId } + plan.deviceBlocked
        assertTrue(allOutputs.none { it == "op-2" })
        assertTrue(plan.shouldRetry)
    }

    @Test
    fun emptyResultsAlwaysRetry() {
        val plan = processor.plan(
            pending = listOf(operation("op-1")),
            results = emptyList(),
            now = 9_000L
        )

        assertTrue(plan.shouldRetry)
        assertTrue(plan.confirmed.isEmpty())
        assertTrue(plan.retry.isEmpty())
        assertTrue(plan.rejected.isEmpty())
    }

    @Test
    fun deviceUnauthorizedHoldsOperationsAsConflictsAndStopsRetry() {
        val plan = processor.plan(
            pending = listOf(operation("op-1"), operation("op-2")),
            results = listOf(
                result("op-1", 401, error = "device revoked"),
                result("op-2", 403, error = "device blocked")
            ),
            now = 10_000L
        )

        assertEquals(2, plan.deviceBlocked.size)
        assertTrue(plan.confirmed.isEmpty())
        assertTrue(plan.retry.isEmpty())
        assertTrue(plan.rejected.isEmpty())
        assertTrue(plan.deviceNotAuthorized)
        assertFalse(plan.shouldRetry)

        plan.deviceBlocked.forEach { blocked ->
            assertEquals("conflict", blocked.status)
            assertEquals("device_rejected", blocked.serverStatus)
            assertEquals("device_not_authorized", blocked.errorCode)
        }
    }

    @Test
    fun unknownResultDoesNotCountAsHandledForPendingOperations() {
        val plan = processor.plan(
            pending = listOf(operation("op-1"), operation("op-2")),
            results = listOf(
                result("op-1", 200, status = "accepted", eventId = "event-1"),
                result("op-unbekannt", 200, status = "accepted", eventId = "event-x")
            ),
            now = 11_000L
        )

        assertEquals(1, plan.confirmed.size)
        assertTrue(plan.retry.isEmpty())
        assertTrue(plan.shouldRetry)
    }

    @Test
    fun retryableStatuses408And429RemainPending() {
        val plan = processor.plan(
            pending = listOf(operation("op-1"), operation("op-2")),
            results = listOf(
                result("op-1", 408),
                result("op-2", 429)
            ),
            now = 12_000L
        )

        assertEquals(2, plan.retry.size)
        assertTrue(plan.retry.all { it.status == "pending" && it.errorCode == "server_error" })
        assertTrue(plan.shouldRetry)
    }

    @Test
    fun confirmedOperationKeepsExistingReceiptWhenServerSendsNone() {
        val plan = processor.plan(
            pending = listOf(operation("op-1", receiptId = "old-receipt")),
            results = listOf(result("op-1", 200, status = "accepted")),
            now = 13_000L
        )

        assertEquals("old-receipt", plan.confirmed.single().receiptId)
    }

    @Test
    fun retryClearsStaleReceiptWhenServerSendsNone() {
        val plan = processor.plan(
            pending = listOf(operation("op-1", receiptId = "old-receipt")),
            results = listOf(result("op-1", 500)),
            now = 14_000L
        )

        assertNull(plan.retry.single().receiptId)
    }
}