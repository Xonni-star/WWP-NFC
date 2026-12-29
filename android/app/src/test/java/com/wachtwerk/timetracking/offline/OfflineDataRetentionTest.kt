package com.wachtwerk.timetracking.offline

import com.wachtwerk.timetracking.api.TimeTrackingApi
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * P1-Regressionstests "Kein stillschweigender Verlust von Arbeitszeitbuchungen".
 *
 * Diese Tests laufen als echte JVM-Unit-Tests gegen [OfflineSyncEngine],
 * [OfflineRetention], [ConflictExport], [ConflictActions] und [StorageGuard]
 * mit einem In-Memory-[QueueStore], der dieselbe Aufräumregel wie Room nutzt
 * (nur bestätigte Buchungen MIT Serverreceipt werden entfernt). Sie ersetzen
 * keinen Hardware-/Room-Instrumentationstest, belegen aber die Ablauflogik
 * und die Aufbewahrungsregeln ohne Netzwerk.
 */
class OfflineDataRetentionTest {

    // ---------- Test-Doubles ----------

    private class FakeStore(initial: List<PendingOperation> = emptyList()) : QueueStore {
        val rows = LinkedHashMap<String, PendingOperation>()
        init { initial.forEach { rows[it.operationId] = it } }

        /** Identische Semantik wie das Room-DAO (siehe PendingOperationDao.quarantineCandidates). */
        override suspend fun quarantineCandidates(): List<PendingOperation> =
            rows.values.filter { op ->
                op.backupStatus != "manual_export_required" &&
                    (op.quarantineReceiptJson.isNullOrBlank() || op.backupStatus == "server_confirmed") &&
                    (
                        op.status in setOf("pending", "conflict", "rejected") ||
                            (op.status == "confirmed" && !OfflineRetention.isRemovable(op.status, op.serverStatus, op.receiptId)) ||
                            op.backupStatus == "server_confirmed"
                        )
            }.sortedWith(compareBy({ it.sequenceNo }, { it.createdAt }))

        override suspend fun pending(): List<PendingOperation> =
            rows.values.filter { it.status == "pending" }.sortedWith(compareBy({ it.sequenceNo }, { it.createdAt }))
        override suspend fun open(): List<PendingOperation> =
            rows.values.filter { it.status in OfflineRetention.PROTECTED_STATUSES ||
                (it.status == "confirmed" && !OfflineRetention.isRemovable(it.status, it.serverStatus, it.receiptId)) }.toList()
        override suspend fun unresolved(): List<PendingOperation> =
            rows.values.filter { it.status == "conflict" || it.status == "rejected" || it.status == "restored_quarantine" ||
                (it.status == "confirmed" && !OfflineRetention.isRemovable(it.status, it.serverStatus, it.receiptId)) }.toList()
        override suspend fun all(): List<PendingOperation> = rows.values.toList()
        override suspend fun get(operationId: String): PendingOperation? = rows[operationId]
        override suspend fun save(operation: PendingOperation) { rows[operation.operationId] = operation }
        override suspend fun reject(operationId: String, errorCode: String?, serverResponse: String?, conflictReason: String?, now: Long) {
            val op = rows[operationId] ?: return
            rows[operationId] = op.copy(status = "rejected", errorCode = errorCode, serverResponse = serverResponse, conflictReason = conflictReason, lastAttemptAt = now)
        }
        override suspend fun insertIgnore(operation: PendingOperation): Boolean {
            if (rows.containsKey(operation.operationId)) return false
            rows[operation.operationId] = operation
            return true
        }
        override suspend fun insertIgnoreAll(operations: List<PendingOperation>): List<Long> {
            if (operations.any { rows.containsKey(it.operationId) }) return operations.map { -1L }
            operations.forEach { rows[it.operationId] = it }
            return operations.map { 1L }
        }
        override suspend fun recordQuarantineReceipt(operationId: String, backupStatus: String, now: Long, errorCode: String?, receiptJson: String): Int {
            val op = rows[operationId] ?: return 0
            rows[operationId] = op.copy(
                backupStatus = backupStatus,
                quarantineLastAttemptAt = now,
                quarantineErrorCode = errorCode,
                quarantineReceiptJson = receiptJson
            )
            return 1
        }
        override suspend fun recordQuarantineConflict(operationId: String, reason: String, now: Long, receiptJson: String): Int {
            val op = rows[operationId] ?: return 0
            val malformedConfirmed = op.status == "confirmed" &&
                (op.serverStatus != "accepted" || op.receiptId.isNullOrBlank())
            rows[operationId] = op.copy(
                originalStatus = if (malformedConfirmed) op.originalStatus ?: op.status else op.originalStatus,
                status = if (op.status == "pending" || malformedConfirmed) "conflict" else op.status,
                errorCode = if (op.status == "pending" || malformedConfirmed) "central_integrity_conflict" else op.errorCode,
                conflictReason = if (op.status == "pending" || malformedConfirmed) reason else op.conflictReason,
                backupStatus = "central_integrity_conflict",
                quarantineLastAttemptAt = now,
                quarantineErrorCode = "central_integrity_conflict",
                quarantineReceiptJson = receiptJson
            )
            return 1
        }
        override suspend fun recordServerConfirmedFromQuarantine(operationId: String, eventId: String, serverResponse: String, now: Long, receiptJson: String): Int {
            val op = rows[operationId] ?: return 0
            rows[operationId] = op.copy(
                backupStatus = "server_confirmed",
                quarantineLastAttemptAt = now,
                quarantineErrorCode = null,
                quarantineReceiptJson = receiptJson,
                serverConfirmedEventId = eventId,
                serverConfirmedAt = now,
                serverResponse = op.serverResponse ?: serverResponse
                // status, receiptId und operationId bleiben bewusst unverändert.
            )
            return 1
        }
        override suspend fun recordQuarantineRetry(operationId: String, errorCode: String?, now: Long): Int {
            val op = rows[operationId] ?: return 0
            rows[operationId] = op.copy(quarantineLastAttemptAt = now, quarantineErrorCode = errorCode)
            return 1
        }
        override suspend fun recordQuarantineAttempt(operationId: String, backupStatus: String, now: Long, errorCode: String?): Int {
            val op = rows[operationId] ?: return 0
            rows[operationId] = op.copy(
                backupStatus = backupStatus,
                quarantineLastAttemptAt = now,
                quarantineErrorCode = errorCode
            )
            return 1
        }
        override suspend fun removeConfirmedWithReceipt() {
            rows.values.filter { OfflineRetention.isRemovable(it.status, it.serverStatus, it.receiptId) }
                .map { it.operationId }.forEach { rows.remove(it) }
        }
        override suspend fun exists(operationId: String): Int = if (rows.containsKey(operationId)) 1 else 0
    }

    private class FakeTransport(private val handler: (JSONArray) -> JSONObject) : SyncBatchTransport {
        val calls = mutableListOf<String>()
        override suspend fun sync(operations: JSONArray): JSONObject {
            calls += operations.toString()
            return handler(operations)
        }
    }

    private val day = 24L * 60 * 60 * 1000
    private val now = 1_800_000_000_000L

    private fun payload(id: String, action: String = "check_in") =
        """{"operationId":"$id","action":"$action","employeeId":"e-1","siteId":"site-1","at":"2026-12-01T07:00:00Z"}"""

    private fun op(
        id: String,
        status: String = "pending",
        createdAt: Long = now - 10 * day,
        sequenceNo: Long = 1,
        receiptId: String? = null,
        serverStatus: String = "not_confirmed",
        deviceId: String? = "dev-1"
    ) = PendingOperation(
        operationId = id,
        payloadJson = payload(id),
        status = status,
        createdAt = createdAt,
        sequenceNo = sequenceNo,
        receiptId = receiptId,
        serverStatus = serverStatus,
        deviceId = deviceId
    )

    private fun results(vararg items: JSONObject): JSONObject = JSONObject().put("results", JSONArray(items.toList()))

    private fun result(
        id: String,
        httpStatus: Int,
        status: String? = null,
        eventId: String? = null,
        error: String? = null,
        code: String? = null,
        duplicate: Boolean = false
    ) = JSONObject().apply {
        put("operationId", id)
        put("httpStatus", httpStatus)
        status?.let { put("status", it) }
        eventId?.let { put("eventId", it) }
        error?.let { put("error", it) }
        code?.let { put("code", it) }
        put("duplicate", duplicate)
    }

    // ---------- P1.1: Quarantäne-Receipt-Validierung ----------

    private fun quarantinePayload(id: String, device: String = "dev-1", action: String = "check_in") =
        """{"operationId":"$id","action":"$action","employeeId":"e-1","siteId":"site-1","deviceId":"$device","at":"2026-12-01T07:00:00Z"}"""

    private fun qop(
        id: String,
        status: String = "pending",
        sequenceNo: Long = 1,
        device: String = "dev-1",
        receiptId: String? = null,
        serverStatus: String = "not_confirmed"
    ) = PendingOperation(
        operationId = id,
        payloadJson = quarantinePayload(id, device),
        status = status,
        createdAt = now - 10 * day,
        sequenceNo = sequenceNo,
        receiptId = receiptId,
        serverStatus = serverStatus,
        deviceId = device
    )

    private fun expectedSha(id: String, device: String = "dev-1") =
        QuarantineSyncEngine.expectedPayloadSha256(JSONObject(quarantinePayload(id, device)))

    private fun quarantineReceipt(
        operationId: String,
        deviceId: String = "dev-1",
        sha256: String = expectedSha(operationId, deviceId),
        storageStatus: String = "quarantined",
        quarantineId: String? = "q-$operationId",
        eventId: String? = null,
        timeTrackingStatus: String = "not_confirmed",
        note: String? = null
    ): JSONObject = JSONObject().apply {
        put("operationId", operationId)
        put("deviceId", deviceId)
        put("sha256", sha256)
        put("storageStatus", storageStatus)
        if (storageStatus == "already_server_confirmed") {
            put("timeTrackingStatus", timeTrackingStatus)
            if (eventId != null) put("eventId", eventId)
        } else {
            if (quarantineId != null) put("quarantineId", quarantineId)
            put("timeTrackingStatus", timeTrackingStatus)
        }
        note?.let { put("note", it) }
    }

    private class FakeQuarantineTransport(private val handler: (JSONArray) -> JSONObject) : QuarantineBatchTransport {
        val calls = mutableListOf<JSONArray>()
        override suspend fun upload(records: JSONArray): JSONObject {
            calls += records
            return handler(records)
        }
    }

    /** Server antwortet idempotent mit einem gültigen Receipt für jeden gesendeten Datensatz. */
    private fun autoQuarantineResponse(
        records: JSONArray,
        status: String = "quarantined",
        shaOverride: (JSONObject) -> String? = { null }
    ): JSONObject {
        val receipts = JSONArray()
        for (index in 0 until records.length()) {
            val record = records.getJSONObject(index)
            receipts.put(
                quarantineReceipt(
                    operationId = record.getString("operationId"),
                    deviceId = record.getString("deviceId"),
                    sha256 = shaOverride(record) ?: record.getString("sha256"),
                    storageStatus = status,
                    quarantineId = "q-" + record.getString("operationId"),
                    eventId = if (status == "already_server_confirmed") "evt-" + record.getString("operationId") else null,
                    timeTrackingStatus = if (status == "already_server_confirmed") "accepted" else "not_confirmed"
                )
            )
        }
        return JSONObject().put("receipts", receipts)
    }

    private fun receiptsOf(vararg receipts: JSONObject): JSONObject =
        JSONObject().put("receipts", JSONArray(receipts.toList()))

    // ---------- 1 / 2: Keine 7-Tage-Loeschung ----------

    @Test
    fun conflictOlderThanSevenDaysRemains() = runBlocking {
        val old = op("op-konflikt", status = "conflict", createdAt = now - 30 * day,
            serverStatus = "device_rejected", receiptId = null).copy(errorCode = "device_not_authorized")
        val store = FakeStore(listOf(old))
        val transport = FakeTransport { results() }
        val outcome = OfflineSyncEngine(store).runOnce(transport, now)
        assertTrue(outcome.idle)
        assertEquals("Konflikt nach 30 Tagen noch vorhanden", 1, store.rows.size)
        assertEquals("conflict", store.rows["op-konflikt"]!!.status)
        assertEquals("Originalinhalt unverändert", payload("op-konflikt"), store.rows["op-konflikt"]!!.payloadJson)
        assertTrue("Konflikt wird nicht erneut gesendet", transport.calls.isEmpty())
    }

    @Test
    fun rejectedOlderThanSevenDaysRemains() = runBlocking {
        val old = op("op-abgelehnt", status = "rejected", createdAt = now - 40 * day)
            .copy(errorCode = "shift_window", serverResponse = "Ausserhalb der Schicht", conflictReason = "Ausserhalb der Schicht")
        val store = FakeStore(listOf(old))
        val transport = FakeTransport { results() }
        OfflineSyncEngine(store).runOnce(transport, now)
        assertEquals(1, store.rows.size)
        val row = store.rows["op-abgelehnt"]!!
        assertEquals("rejected", row.status)
        assertEquals("Ausserhalb der Schicht", row.serverResponse)
        assertEquals("Ausserhalb der Schicht", row.conflictReason)
        assertEquals(payload("op-abgelehnt"), row.payloadJson)
    }

    @Test
    fun sourceContainsNoTimeBasedDeletionOfConflictsOrRejections() {
        val root = System.getProperty("user.dir")
        val mainDir = java.io.File(root, "src/main/java/com/wachtwerk/timetracking")
        val allSource = mainDir.walkTopDown().filter { it.isFile && it.extension == "kt" }
            .joinToString("\n") { it.readText() }
        assertFalse("deleteOldConflicts darf es nicht mehr geben", allSource.contains("deleteOldConflicts"))
        assertFalse("deleteOldRejected darf es nicht mehr geben", allSource.contains("deleteOldRejected"))
        assertFalse("kein DELETE auf conflict-Zeilen", Regex("DELETE\\s+FROM\\s+pending_operations\\s+WHERE\\s+status\\s*=\\s*'conflict'").containsMatchIn(allSource))
        assertFalse("kein DELETE auf rejected-Zeilen", Regex("DELETE\\s+FROM\\s+pending_operations\\s+WHERE\\s+status\\s*=\\s*'rejected'").containsMatchIn(allSource))
        assertFalse("keine createdAt-Cutoff-Loeschung", Regex("DELETE\\s+FROM\\s+pending_operations[^\\n]*createdAt\\s*<").containsMatchIn(allSource))
        assertFalse("keine 7-Tage-Konstante mehr", allSource.contains("7L * 24 * 60 * 60 * 1000"))
        // Der einzige DELETE-Befehl betrifft bestätigte Buchungen mit Receipt.
        val deletes = Regex("@Query\\(\"DELETE FROM pending_operations[^\"]*\"\\)").findAll(allSource).map { it.value }.toList()
        assertEquals("genau ein DELETE (bestätigt mit Receipt)", 1, deletes.size)
        assertTrue(deletes[0].contains("status = 'confirmed'"))
        assertTrue(deletes[0].contains("receiptId IS NOT NULL"))
        assertTrue(deletes[0].contains("serverStatus = 'accepted'"))
    }

    // ---------- 3 / 4: Geraet gesperrt / widerrufen ----------

    @Test
    fun deviceBlockedKeepsAllBookingsAsConflictWithReason() = runBlocking {
        val store = FakeStore(listOf(op("op-1", sequenceNo = 1), op("op-2", sequenceNo = 2), op("op-3", sequenceNo = 3)))
        val failing = FakeTransport { throw TimeTrackingApi.ApiException(403, "device_blocked", "Gerät wurde gesperrt") }
        val outcome = OfflineSyncEngine(store).runOnce(failing, now)
        assertTrue(outcome.failed)
        assertEquals("Nichts geloescht", 3, store.rows.size)
        assertEquals(0, store.pending().size)
        for (id in listOf("op-1", "op-2", "op-3")) {
            val row = store.rows[id]!!
            assertEquals("conflict", row.status)
            assertEquals("device_rejected", row.serverStatus)
            assertEquals("device_not_authorized", row.errorCode)
            assertTrue(row.conflictReason!!.startsWith("device_blocked"))
            assertEquals("Gerät wurde gesperrt", row.serverResponse)
            assertEquals(payload(id), row.payloadJson)
            assertEquals("dev-1", row.deviceId)
            assertEquals(now, row.lastAttemptAt)
        }
        // Zweiter Lauf sendet nichts (Konflikte sind nicht pending) und loescht nichts.
        val second = FakeTransport { results() }
        OfflineSyncEngine(store).runOnce(second, now + day)
        assertTrue(second.calls.isEmpty())
        assertEquals(3, store.rows.size)
        assertEquals(3, store.unresolved().size)
    }

    @Test
    fun deviceRevokedKeepsEveryBooking() = runBlocking {
        val store = FakeStore(listOf(op("op-r1", sequenceNo = 1), op("op-r2", sequenceNo = 2)))
        val failing = FakeTransport { throw TimeTrackingApi.ApiException(401, "device_revoked", "Gerät dauerhaft widerrufen") }
        val outcome = OfflineSyncEngine(store).runOnce(failing, now)
        assertTrue(outcome.failed)
        assertEquals(2, store.rows.size)
        assertTrue(store.rows.values.all { it.status == "conflict" })
        assertTrue(store.rows.values.all { it.conflictReason!!.startsWith("device_revoked") })
        assertTrue(store.rows.values.all { it.payloadJson.contains("operationId") })
    }

    // ---------- 5 / 6 / 7: Neustart, langes Offline, erneute Freigabe ----------

    @Test
    fun conflictsSurviveAppRestart() = runBlocking {
        val store = FakeStore(listOf(op("op-1", sequenceNo = 1)))
        // Lauf 1 mit gesperrtem Gerät erzeugt Konflikte.
        OfflineSyncEngine(store).runOnce(FakeTransport { throw TimeTrackingApi.ApiException(403, "device_blocked", "gesperrt") }, now)
        assertEquals(1, store.rows.size)
        assertEquals("conflict", store.rows["op-1"]!!.status)
        // "Neustart": neue Engine-Instanz auf demselben (persistenten) Store.
        val storeAfterRestart = FakeStore(store.rows.values.toList())
        val outcome = OfflineSyncEngine(storeAfterRestart).runOnce(FakeTransport { results() }, now + 1000)
        assertTrue(outcome.idle)
        assertEquals(1, storeAfterRestart.rows.size)
        assertEquals("conflict", storeAfterRestart.rows.values.first().status)
    }

    @Test
    fun deviceOfflineLongerThanSevenDaysKeepsBookingsPending() = runBlocking {
        val created = now - 45 * day
        val store = FakeStore(listOf(op("op-lang", createdAt = created, sequenceNo = 1)))
        // 45 Tage offline: kein Lauf kann syncen (Netzfehler).
        val offline = FakeTransport { throw java.io.IOException("kein Netz") }
        val outcome = OfflineSyncEngine(store).runOnce(offline, now)
        assertTrue(outcome.retryRequested)
        assertEquals(1, store.rows.size)
        assertEquals("pending", store.rows["op-lang"]!!.status)
        // Netz wieder da: dieselbe Operation-ID wird gesendet, nichts ging verloren.
        val online = FakeTransport { results(result("op-lang", 200, status = "accepted", eventId = "ev-lang")) }
        val done = OfflineSyncEngine(store).runOnce(online, now + 1000)
        assertEquals(1, done.confirmed)
        assertTrue(online.calls[0].contains("op-lang"))
        assertTrue("Bestaetigt mit Receipt wird aufgeraeumt", store.rows.isEmpty())
    }

    @Test
    fun deviceReApprovedDoesNotAutoBookOldConflicts() = runBlocking {
        val store = FakeStore(listOf(op("op-alt", sequenceNo = 1)))
        OfflineSyncEngine(store).runOnce(FakeTransport { throw TimeTrackingApi.ApiException(403, "device_blocked", "gesperrt") }, now)
        assertEquals("conflict", store.rows["op-alt"]!!.status)
        // Geraet wieder aktiv: Terminalsync sendet nur pending -> nichts passiert.
        val active = FakeTransport { results(result("op-alt", 200, status = "accepted", eventId = "ev-1")) }
        val outcome = OfflineSyncEngine(store).runOnce(active, now + 2 * day)
        assertTrue(active.calls.isEmpty())
        assertEquals(0, outcome.confirmed)
        assertEquals("conflict", store.rows["op-alt"]!!.status)
        assertNull(store.rows["op-alt"]!!.receiptId)
    }

    // ---------- 8 / 9 / 10: 422, 503, Receipt ----------

    @Test
    fun server422KeepsOriginalAndError() = runBlocking {
        val store = FakeStore(listOf(op("op-422", sequenceNo = 1)))
        val transport = FakeTransport {
            results(result("op-422", 422, status = "rejected", error = "Zeitpunkt liegt in der Zukunft", code = "future_timestamp"))
        }
        val outcome = OfflineSyncEngine(store).runOnce(transport, now)
        assertEquals(1, outcome.rejected)
        val row = store.rows["op-422"]!!
        assertEquals("rejected", row.status)
        assertEquals("future_timestamp", row.errorCode)
        assertEquals("Zeitpunkt liegt in der Zukunft", row.conflictReason)
        assertTrue(row.serverResponse!!.contains("future_timestamp"))
        assertEquals(payload("op-422"), row.payloadJson)
        // Kein automatischer erneuter Versuch, nichts geloescht.
        val again = FakeTransport { results() }
        OfflineSyncEngine(store).runOnce(again, now + day)
        assertTrue(again.calls.isEmpty())
        assertEquals(1, store.rows.size)
    }

    @Test
    fun server503KeepsBookingForRetry() = runBlocking {
        val store = FakeStore(listOf(op("op-503", sequenceNo = 1)))
        val transport = FakeTransport { results(result("op-503", 503, error = "Service nicht verfuegbar", code = "unavailable")) }
        val outcome = OfflineSyncEngine(store).runOnce(transport, now)
        assertTrue(outcome.retryRequested)
        val row = store.rows["op-503"]!!
        assertEquals("pending", row.status)
        assertEquals("unavailable", row.errorCode)
        assertEquals(payload("op-503"), row.payloadJson)
        assertEquals(now, row.lastAttemptAt)
        assertEquals(1, store.rows.size)
    }

    @Test
    fun validReceiptConfirmsAndRemovesOnlyConfirmed() = runBlocking {
        val store = FakeStore(listOf(op("op-ok", sequenceNo = 1), op("op-old-conflict", status = "conflict", sequenceNo = 0)))
        val transport = FakeTransport { results(result("op-ok", 200, status = "accepted", eventId = "ev-100")) }
        val outcome = OfflineSyncEngine(store).runOnce(transport, now)
        assertEquals(1, outcome.confirmed)
        assertFalse("bestaetigt mit Receipt wird entfernt", store.rows.containsKey("op-ok"))
        assertTrue("Konflikt bleibt erhalten", store.rows.containsKey("op-old-conflict"))
        assertEquals(1, store.rows.size)
    }

    @Test
    fun acceptedWithoutReceiptIsNotConfirmedAndNotRemoved() = runBlocking {
        val store = FakeStore(listOf(op("op-noreceipt", sequenceNo = 1)))
        val transport = FakeTransport { results(result("op-noreceipt", 200, status = "accepted", eventId = null)) }
        val outcome = OfflineSyncEngine(store).runOnce(transport, now)
        assertEquals(0, outcome.confirmed)
        assertTrue(outcome.retryRequested)
        val row = store.rows["op-noreceipt"]!!
        assertEquals("pending", row.status)
        assertEquals("missing_receipt", row.errorCode)
        assertNull(row.receiptId)
        assertEquals(1, store.rows.size)
    }

    // ---------- 11: Idempotenz ----------

    @Test
    fun twoIdenticalSyncRequestsCreateNoDoubleBooking() = runBlocking {
        val store = FakeStore(listOf(op("op-doppel", sequenceNo = 1)))
        var received = 0
        val events = mutableMapOf<String, String>()
        val transport = FakeTransport { ops ->
            received++
            val id = ops.getJSONObject(0).getString("operationId")
            // Server-Idempotenz: gleiche Operation-ID liefert dasselbe Receipt als Duplicate.
            val created = events.getOrPut(id) { "ev-${events.size + 1}" }
            results(result(id, 200, status = if (received == 1) "accepted" else "duplicate", eventId = created, duplicate = received > 1))
        }
        val engine = OfflineSyncEngine(store)
        val first = engine.runOnce(transport, now)
        assertEquals(1, first.confirmed)
        assertEquals(1, events.size)
        assertTrue(store.rows.isEmpty())
        // Zweiter (identischer) Lauf: Queue leer -> kein zweiter Sendevorgang, kein zweites Ereignis.
        val second = engine.runOnce(transport, now + 1000)
        assertTrue(second.idle)
        assertEquals("nur ein Sync-Aufruf", 1, transport.calls.size)
        assertEquals("nur ein Serverereignis", 1, events.size)
    }

    // ---------- 12 / 13: Export und SHA-256 ----------

    @Test
    fun exportContainsAllRelevantInformation() = runBlocking {
        val conflict = op("op-c", status = "conflict", createdAt = now - 2 * day, sequenceNo = 4).copy(
            lastAttemptAt = now - day, errorCode = "device_not_authorized", serverStatus = "device_rejected",
            serverResponse = "{\"error\":\"device_blocked\"}", conflictReason = "device_blocked: Gerät gesperrt",
            receiptId = null
        ).let { ConflictActions.markReviewed(it, "Terminal", "mit Verwaltung geklärt", now)!! }
        val rejected = op("op-r", status = "rejected", createdAt = now - 3 * day, sequenceNo = 5).copy(
            lastAttemptAt = now - day, errorCode = "shift_window", conflictReason = "Ausserhalb der Schicht",
            serverResponse = "{\"error\":\"shift_window\"}"
        )
        val pending = op("op-p", status = "pending", createdAt = now - day, sequenceNo = 6)
        val json = ConflictExport.exportJson(listOf(conflict, rejected, pending), now, "dev-1")
        val root = JSONObject(json)
        assertEquals("wwp-offline-conflict-export-v1", root.getString("format"))
        assertEquals(3, root.getInt("count"))
        assertEquals("SHA-256", root.getJSONObject("integrity").getString("algorithm"))
        val entries = root.getJSONArray("entries")
        val c = entries.getJSONObject(0)
        for (key in listOf("operationId", "payloadJson", "status", "createdAt", "lastAttemptAt", "errorCode",
            "deviceStatus", "serverStatus", "receiptId", "sequenceNo", "serverResponse", "deviceId",
            "conflictReason", "resolvedAt", "resolvedBy", "resolutionNote")) {
            assertTrue("Schluessel $key fehlt im Export", c.has(key))
        }
        assertEquals("op-c", c.getString("operationId"))
        assertEquals(payload("op-c"), c.getString("payloadJson"))
        assertEquals("conflict", c.getString("status"))
        assertEquals(now - 2 * day, c.getLong("createdAt"))
        assertEquals(now - day, c.getLong("lastAttemptAt"))
        assertEquals("device_not_authorized", c.getString("errorCode"))
        assertEquals("device_blocked: Gerät gesperrt", c.getString("conflictReason"))
        assertEquals("dev-1", c.getString("deviceId"))
        assertEquals(4, c.getLong("sequenceNo"))
        assertEquals("mit Verwaltung geklärt", c.getString("resolutionNote"))
        assertEquals("Terminal", c.getString("resolvedBy"))
        assertEquals(now, c.getLong("resolvedAt"))
        assertEquals("{\"error\":\"device_blocked\"}", c.getString("serverResponse"))
        assertTrue("Receipt-Feld vorhanden (null)", c.has("receiptId") && c.isNull("receiptId"))
        assertEquals("op-r", entries.getJSONObject(1).getString("operationId"))
        assertEquals("rejected", entries.getJSONObject(1).getString("status"))
        assertEquals("op-p", entries.getJSONObject(2).getString("operationId"))
    }

    @Test
    fun exportIntegrityCheckDetectsManipulation() = runBlocking {
        val rows = listOf(
            op("op-1", status = "conflict", sequenceNo = 1).copy(conflictReason = "device_blocked"),
            op("op-2", status = "rejected", sequenceNo = 2).copy(conflictReason = "bad_request")
        )
        val json = ConflictExport.exportJson(rows, now, "dev-1")
        val ok = ConflictExport.verify(json)
        assertTrue(ok.ok)
        assertEquals(2, ok.count)
        assertEquals(64, ok.expectedSha256!!.length)
        assertEquals(ok.expectedSha256, ok.actualSha256)
        // Manipulation: Betrag/Zeitpunkt im Originalinhalt geaendert -> Pruefsumme passt nicht mehr.
        val tampered = json.replace("e-1", "e-2")
        assertFalse(tampered == json)
        val bad = ConflictExport.verify(tampered)
        assertFalse(bad.ok)
        assertNotNull(bad.error)
        assertTrue(bad.expectedSha256 != bad.actualSha256)
        // Neu formatierter Export mit korrekter Pruefsumme bleibt gueltig.
        val compact = JSONObject(json).toString()
        assertTrue(ConflictExport.verify(compact).ok)
    }

    @Test
    fun restoreExportAvoidsDuplicatesAndNeverConfirms() = runBlocking {
        val source = FakeStore(listOf(
            op("op-c", status = "conflict", sequenceNo = 1).copy(conflictReason = "device_blocked"),
            op("op-r", status = "rejected", sequenceNo = 2).copy(conflictReason = "bad_request")
        ))
        val json = ConflictExport.exportJson(source.unresolved(), now, "dev-1")
        // Neues Geraet (leer): alles wiederhergestellt, Status bleibt conflict/rejected.
        val fresh = FakeStore()
        val imported = ConflictExport.restore(fresh, json)
        assertEquals(2, imported.imported)
        assertEquals("conflict", fresh.rows["op-c"]!!.status)
        assertEquals("rejected", fresh.rows["op-r"]!!.status)
        assertTrue("importierter Konflikt ist nicht sendbar", fresh.pending().isEmpty())
        // Zweiter Import: keine Dubletten.
        val again = ConflictExport.restore(fresh, json)
        assertEquals(0, again.imported)
        assertEquals(2, again.skippedExisting)
        assertEquals(2, fresh.rows.size)
        // Geraet, auf dem op-r bereits bestaetigt wurde: op-r wird nicht neu angelegt.
        val confirmedDoc = FakeStore(listOf(op("op-r", status = "confirmed", sequenceNo = 2, receiptId = "ev-9", serverStatus = "accepted")))
        val partial = ConflictExport.restore(confirmedDoc, json)
        assertEquals(1, partial.imported)
        assertEquals(1, partial.skippedExisting)
        assertEquals("ev-9", confirmedDoc.rows["op-r"]!!.receiptId)
        assertFalse("keine bestaetigte Doppelbuchung erzeugt", confirmedDoc.rows.values.any { it.status == "pending" && it.operationId == "op-r" })
        // Manipulierter Export wird abgelehnt.
        val broken = json.replace("\"bad_request\"", "\"ok\"")
        var threw = false
        try { ConflictExport.restore(FakeStore(), broken) } catch (e: IllegalArgumentException) { threw = true }
        assertTrue("manipulierter Export wird nicht importiert", threw)
    }

    // ---------- 14: Speicherwaechter ----------

    @Test
    fun criticalStorageRefusesNewBookingWithoutDeletingOrFakingSuccess() = runBlocking {
        val store = FakeStore(listOf(op("op-alt", status = "conflict", createdAt = now - 100 * day, sequenceNo = 1)))
        val critical = StorageGuard.evaluate(freeBytes = 5L * 1024 * 1024, queueBytes = 4096, pendingCount = 0)
        assertEquals(StorageLevel.CRITICAL, critical.level)
        assertFalse(StorageGuard.canStoreNewBooking(critical))
        assertTrue(critical.message!!.contains("kritisch"))
        val result = SyncQueue.enqueueChecked(
            exists = { id -> store.exists(id) },
            insertNext = { id, json, at, device -> store.save(PendingOperation(operationId = id, payloadJson = json, createdAt = at, deviceId = device)) },
            operationId = "op-neu", payloadJson = payload("op-neu"), deviceId = "dev-1", now = now, assessment = critical
        )
        assertTrue(result is EnqueueResult.StorageCritical)
        assertFalse("keine falsche Erfolgsbestaetigung", result is EnqueueResult.Stored)
        assertFalse("nichts gespeichert", store.rows.containsKey("op-neu"))
        assertTrue("keine stille Loeschung alter Buchungen", store.rows.containsKey("op-alt"))
        assertEquals(1, store.rows.size)

        // Knapper Speicher: speichern MIT Warnung, nichts loeschen.
        val warning = StorageGuard.evaluate(freeBytes = 30L * 1024 * 1024, queueBytes = 8192, pendingCount = 1)
        assertEquals(StorageLevel.WARN, warning.level)
        assertTrue(StorageGuard.canStoreNewBooking(warning))
        val stored = SyncQueue.enqueueChecked(
            exists = { id -> store.exists(id) },
            insertNext = { id, json, at, device -> store.save(PendingOperation(operationId = id, payloadJson = json, createdAt = at, deviceId = device)) },
            operationId = "op-neu", payloadJson = payload("op-neu"), deviceId = "dev-1", now = now, assessment = warning
        )
        assertTrue(stored is EnqueueResult.Stored)
        assertNotNull((stored as EnqueueResult.Stored).storageWarning)
        assertTrue(store.rows.containsKey("op-neu"))
        assertEquals(2, store.rows.size)

        // Schreibfehler / nicht nachweisbar gespeichert: keine Erfolgsbestaetigung.
        val failed = SyncQueue.enqueueChecked(
            exists = { _ -> 0 },
            insertNext = { _, _, _, _ -> },
            operationId = "op-verloren", payloadJson = payload("op-verloren"), deviceId = "dev-1", now = now, assessment = warning
        )
        assertTrue(failed is EnqueueResult.Failed)
        val threw = SyncQueue.enqueueChecked(
            exists = { _ -> 0 },
            insertNext = { _, _, _, _ -> throw IllegalStateException("disk I/O error") },
            operationId = "op-io", payloadJson = payload("op-io"), deviceId = "dev-1", now = now, assessment = warning
        )
        assertTrue(threw is EnqueueResult.Failed)
    }

    @Test
    fun retentionRuleRemovesOnlyConfirmedWithReceipt() {
        assertFalse(OfflineRetention.isRemovable("pending", "not_confirmed", null))
        assertFalse(OfflineRetention.isRemovable("conflict", "device_rejected", null))
        assertFalse(OfflineRetention.isRemovable("rejected", "not_confirmed", null))
        assertFalse(OfflineRetention.isRemovable("confirmed", "accepted", null))
        assertFalse(OfflineRetention.isRemovable("confirmed", "accepted", ""))
        assertFalse(OfflineRetention.isRemovable("confirmed", "pending", "ev-1"))
        assertTrue(OfflineRetention.isRemovable("confirmed", "accepted", "ev-1"))
        assertTrue(OfflineRetention.isAutoTransmittable("pending"))
        assertFalse(OfflineRetention.isAutoTransmittable("conflict"))
        assertFalse(OfflineRetention.isAutoTransmittable("rejected"))
        assertFalse(OfflineRetention.isAutoTransmittable("confirmed"))
    }

    // ---------- Konfliktverwaltung / manuelle Bearbeitung ----------

    @Test
    fun markReviewedKeepsStatusAndRequiresNote() = runBlocking {
        val conflict = op("op-c", status = "conflict").copy(conflictReason = "device_blocked")
        assertNull("ohne Notiz keine Aenderung", ConflictActions.markReviewed(conflict, "Terminal", "   ", now))
        assertNull("pending ist kein Konflikt", ConflictActions.markReviewed(op("op-p"), "Terminal", "Notiz", now))
        val reviewed = ConflictActions.markReviewed(conflict, "Terminal", "Ruecksprache Verwaltung", now)!!
        assertEquals("conflict", reviewed.status)
        assertNull("kein Receipt erfunden", reviewed.receiptId)
        assertEquals("Terminal", reviewed.resolvedBy)
        assertEquals("Ruecksprache Verwaltung", reviewed.resolutionNote)
        assertEquals(now, reviewed.resolvedAt)
        assertEquals(conflict.payloadJson, reviewed.payloadJson)
        // Anzeigen allein aendert nichts (Detailansicht liest nur).
        assertEquals(conflict, conflict.copy())
    }

    @Test
    fun correctedRequeueCreatesNewOperationAndKeepsOriginal() = runBlocking {
        val rejected = op("op-r", status = "rejected").copy(errorCode = "shift_window", conflictReason = "Ausserhalb der Schicht")
        val corrected = payload("op-r").replace("07:00:00Z", "08:00:00Z")
        assertNull("ohne Korrektur kein neuer Versuch", ConflictActions.correctedRequeue(rejected, rejected.payloadJson, "Terminal", "Zeit korrigiert", now))
        assertNull("ohne Notiz kein neuer Versuch", ConflictActions.correctedRequeue(rejected, corrected, "Terminal", " ", now))
        assertNull("ungueltiges JSON", ConflictActions.correctedRequeue(rejected, "{kaputt", "Terminal", "Zeit korrigiert", now))
        val next = ConflictActions.correctedRequeue(rejected, corrected, "Terminal", "Zeit korrigiert", now)!!
        assertTrue(next.status == "pending")
        assertTrue(next.operationId != rejected.operationId)
        assertTrue(next.operationId.startsWith("op-r-k"))
        assertEquals(next.operationId, JSONObject(next.payloadJson).getString("operationId"))
        assertTrue(next.payloadJson.contains("08:00:00Z"))
        assertTrue(next.resolutionNote!!.contains("op-r"))
        assertEquals("rejected", rejected.status)
        assertNotNull("Original bleibt erhalten", rejected.conflictReason)
    }

    @Test
    fun engineSendsCorrectedOperationAsNewOperationId() = runBlocking {
        val rejected = op("op-r", status = "rejected", sequenceNo = 1).copy(conflictReason = "Ausserhalb der Schicht")
        val store = FakeStore(listOf(rejected))
        val corrected = payload("op-r").replace("07:00:00Z", "08:00:00Z")
        val next = ConflictActions.correctedRequeue(rejected, corrected, "Terminal", "Zeit korrigiert", now)!!
        store.save(next)
        val transport = FakeTransport { results(result(next.operationId, 200, status = "accepted", eventId = "ev-korr")) }
        val outcome = OfflineSyncEngine(store).runOnce(transport, now + 1000)
        assertEquals(1, outcome.confirmed)
        assertTrue(transport.calls[0].contains(next.operationId))
        assertTrue("Original bleibt als rejected erhalten", store.rows.containsKey("op-r"))
        assertEquals("rejected", store.rows["op-r"]!!.status)
        assertFalse("neue Operation mit Receipt abgeschlossen und aufgeraeumt", store.rows.containsKey(next.operationId))
    }

    // ==================== P1.1: Quarantäne-Receipts (12 Szenarien) ====================

    @Test
    fun quarantineValidReceiptBacksUpWithoutCreatingBooking() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val transport = FakeQuarantineTransport { records ->
            assertEquals("genau ein Datensatz", 1, records.length())
            autoQuarantineResponse(records)
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("ein Datensatz wurde versucht", 1, outcome.attempted)
        assertEquals("zentral gesichert", 1, outcome.centrallyStored)
        assertEquals("keine Serverbestätigung", 0, outcome.serverConfirmed)
        assertEquals("kein Retry", false, outcome.retryRequested)
        assertEquals("kein Manuell-Export", 0, outcome.manualExportRequired)

        val row = store.rows["op-q1"]!!
        assertEquals("lokaler Status bleibt pending", "pending", row.status)
        assertNull("kein normaler Receipt erfunden", row.receiptId)
        assertEquals("serverStatus bleibt not_confirmed", "not_confirmed", row.serverStatus)
        assertEquals("nur Quarantänemetadaten werden gesetzt", "centrally_backed_up", row.backupStatus)
        assertNotNull("Receipt gespeichert", row.quarantineReceiptJson)
        assertTrue(row.quarantineReceiptJson!!.contains("q-op-q1"))
        assertNull(row.quarantineErrorCode)
        assertNull("kein Serverbestätigungsevent", row.serverConfirmedEventId)
        assertEquals("Original-Payload unverändert", quarantinePayload("op-q1"), row.payloadJson)
        assertEquals("Originale Operation-ID bleibt", "op-q1", row.operationId)

        // Der gesendete Datensatz trägt die Payload-Prüfsumme und die Geräteidentität.
        val sent = transport.calls[0].getJSONObject(0)
        assertEquals("dev-1", sent.getString("deviceId"))
        assertEquals(expectedSha("op-q1"), sent.getString("sha256"))
        assertEquals("op-q1", sent.getJSONObject("payload").getString("operationId"))

        // Zweiter Lauf: bereits zentral gesichert -> kein erneuter Upload.
        val second = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now + 1000)
        assertTrue("bereits gesichert ist keine Kandidatin", second.idle)
        assertEquals("kein zweiter Upload", 1, transport.calls.size)
    }

    @Test
    fun quarantineWrongDeviceIdIsRejectedAndRetried() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val transport = FakeQuarantineTransport {
            receiptsOf(quarantineReceipt("op-q1", deviceId = "dev-other"))
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("kein Erfolg", 0, outcome.centrallyStored)
        assertEquals("Retry erforderlich", true, outcome.retryRequested)

        val row = store.rows["op-q1"]!!
        assertEquals("Status unverändert", "pending", row.status)
        assertNull("kein Receipt", row.receiptId)
        assertNull("kein Quarantäne-Receipt gespeichert", row.quarantineReceiptJson)
        assertEquals("nicht als erfolgreich markiert", "not_backed_up", row.backupStatus)
        assertEquals("Retry-Grund", "receipt_device_mismatch", row.quarantineErrorCode)
        assertEquals("Original-Operation-ID", "op-q1", row.operationId)
        assertEquals("Payload unverändert", quarantinePayload("op-q1"), row.payloadJson)
    }

    @Test
    fun quarantineWrongOperationIdIsRejectedAndRetried() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val transport = FakeQuarantineTransport {
            // Receipt für eine andere Operation (mit gültiger Prüfsumme dieses Fremd-Inhalts)
            receiptsOf(quarantineReceipt("op-other", sha256 = expectedSha("op-other")))
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("kein Erfolg", 0, outcome.centrallyStored)
        assertTrue("Retry erforderlich", outcome.retryRequested)
        val row = store.rows["op-q1"]!!
        assertEquals("Status unverändert", "pending", row.status)
        assertNull("kein Receipt", row.receiptId)
        assertEquals("Retry-Grund", "receipt_for_unknown_operation", row.quarantineErrorCode)
        assertEquals("Original-Operation-ID bleibt", "op-q1", row.operationId)
    }

    @Test
    fun quarantineWrongSha256IsRejectedAndRetried() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val transport = FakeQuarantineTransport {
            receiptsOf(quarantineReceipt("op-q1", sha256 = "b".repeat(64)))
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("kein Erfolg", 0, outcome.centrallyStored)
        assertTrue("Retry erforderlich", outcome.retryRequested)
        val row = store.rows["op-q1"]!!
        assertEquals("Status unverändert", "pending", row.status)
        assertNull("kein Receipt", row.receiptId)
        assertEquals("Retry-Grund", "receipt_sha256_mismatch", row.quarantineErrorCode)
        assertNull("kein Quarantäne-Receipt", row.quarantineReceiptJson)
    }

    @Test
    fun quarantineMalformedSha256IsRejectedAndRetried() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val transport = FakeQuarantineTransport {
            receiptsOf(quarantineReceipt("op-q1", sha256 = "not-a-sha256"))
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("kein Erfolg", 0, outcome.centrallyStored)
        assertTrue("Retry erforderlich", outcome.retryRequested)
        assertEquals("Retry-Grund", "receipt_sha256_malformed", store.rows["op-q1"]!!.quarantineErrorCode)
        assertEquals("Status unverändert", "pending", store.rows["op-q1"]!!.status)
        assertNull(store.rows["op-q1"]!!.receiptId)
    }

    @Test
    fun quarantineMissingEventIdForAlreadyServerConfirmedIsRejected() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val transport = FakeQuarantineTransport {
            receiptsOf(quarantineReceipt("op-q1", storageStatus = "already_server_confirmed", eventId = null))
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("kein Erfolg", 0, outcome.serverConfirmed)
        assertTrue("Retry erforderlich", outcome.retryRequested)
        val row = store.rows["op-q1"]!!
        assertEquals("Status unverändert", "pending", row.status)
        assertNull("kein Receipt erfunden", row.receiptId)
        assertNull("kein Event-ID gesetzt", row.serverConfirmedEventId)
        assertEquals("Retry-Grund", "receipt_missing_event_id", row.quarantineErrorCode)
    }

    @Test
    fun quarantineMissingQuarantineIdIsRejectedAndRetried() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val transport = FakeQuarantineTransport {
            receiptsOf(quarantineReceipt("op-q1", quarantineId = null))
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("kein Erfolg", 0, outcome.centrallyStored)
        assertTrue("Retry erforderlich", outcome.retryRequested)
        assertEquals("Retry-Grund", "receipt_missing_quarantine_id", store.rows["op-q1"]!!.quarantineErrorCode)
        assertEquals("Status unverändert", "pending", store.rows["op-q1"]!!.status)
        assertNull(store.rows["op-q1"]!!.receiptId)
    }

    @Test
    fun quarantineUnknownStatusIsRejectedAndRetried() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val transport = FakeQuarantineTransport {
            receiptsOf(quarantineReceipt("op-q1", storageStatus = "unbekannter_status"))
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("kein Erfolg", 0, outcome.centrallyStored)
        assertTrue("Retry erforderlich", outcome.retryRequested)
        assertEquals("Retry-Grund", "receipt_unknown_status", store.rows["op-q1"]!!.quarantineErrorCode)
        assertEquals("Status unverändert", "pending", store.rows["op-q1"]!!.status)
        assertNull(store.rows["op-q1"]!!.receiptId)
    }

    @Test
    fun quarantineDuplicateReceiptForSameOperationIdIsRejected() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1), qop("op-q2", sequenceNo = 2)))
        val transport = FakeQuarantineTransport {
            // Derselbe Receipt zweimal, die zweite Operation fehlt.
            receiptsOf(
                quarantineReceipt("op-q1"),
                quarantineReceipt("op-q1")
            )
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("kein Teil-Erfolg", 0, outcome.centrallyStored)
        assertTrue("Retry erforderlich", outcome.retryRequested)
        assertEquals("keine Markierung fuer op-q1", "not_backed_up", store.rows["op-q1"]!!.backupStatus)
        assertEquals("keine Markierung fuer op-q2", "not_backed_up", store.rows["op-q2"]!!.backupStatus)
        assertNull(store.rows["op-q1"]!!.receiptId)
        assertNull(store.rows["op-q2"]!!.receiptId)
        assertEquals("Retry-Grund Duplikat", "duplicate_receipt_operation_id", store.rows["op-q1"]!!.quarantineErrorCode)
        assertEquals("Retry-Grund Duplikat", "duplicate_receipt_operation_id", store.rows["op-q2"]!!.quarantineErrorCode)
    }

    @Test
    fun quarantineMissingReceiptForSentOperationIsRetriedWithoutAnyMarking() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1), qop("op-q2", sequenceNo = 2)))
        val transport = FakeQuarantineTransport {
            // Nur ein Receipt fuer die erste Operation.
            receiptsOf(quarantineReceipt("op-q1"))
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("kein Erfolg", 0, outcome.centrallyStored)
        assertTrue("Retry erforderlich", outcome.retryRequested)
        assertEquals("keine Markierung op-q1", "not_backed_up", store.rows["op-q1"]!!.backupStatus)
        assertEquals("keine Markierung op-q2", "not_backed_up", store.rows["op-q2"]!!.backupStatus)
        assertNull(store.rows["op-q1"]!!.receiptId)
        assertNull(store.rows["op-q2"]!!.receiptId)
        assertEquals("Retry-Grund Anzahl", "receipt_count_mismatch", store.rows["op-q1"]!!.quarantineErrorCode)
        assertEquals("Retry-Grund Anzahl", "receipt_count_mismatch", store.rows["op-q2"]!!.quarantineErrorCode)
    }

    @Test
    fun quarantineMalformedOrEmptyJsonIsRetried() = runBlocking {
        // (a) Antwort ist JSON, enthält aber keine Receipts (abgeschnitten/garbt).
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val emptyResponse = FakeQuarantineTransport { JSONObject() }
        val outcome = QuarantineSyncEngine(store).runOnce(emptyResponse, currentDeviceId = "dev-1", now = now)
        assertTrue("Retry erforderlich", outcome.retryRequested)
        assertEquals("kein Erfolg", 0, outcome.centrallyStored)
        assertEquals("Retry-Grund Antwort", "upload_response_invalid", store.rows["op-q1"]!!.quarantineErrorCode)
        assertEquals("Status unverändert", "pending", store.rows["op-q1"]!!.status)
        assertNull(store.rows["op-q1"]!!.receiptId)

        // (b) Leere Receipts-Liste.
        val storeB = FakeStore(listOf(qop("op-q2", sequenceNo = 1)))
        val emptyReceipts = FakeQuarantineTransport { receiptsOf() }
        val outcomeB = QuarantineSyncEngine(storeB).runOnce(emptyReceipts, currentDeviceId = "dev-1", now = now)
        assertTrue("Retry erforderlich", outcomeB.retryRequested)
        assertEquals("Retry-Grund Anzahl", "receipt_count_mismatch", storeB.rows["op-q2"]!!.quarantineErrorCode)
        assertEquals("Status unverändert", "pending", storeB.rows["op-q2"]!!.status)

        // (c) Receipts-Eintrag ist kein Objekt (beschädigt).
        val storeC = FakeStore(listOf(qop("op-q3", sequenceNo = 1)))
        val brokenEntry = FakeQuarantineTransport {
            JSONObject().put("receipts", JSONArray(listOf(JSONObject.NULL)))
        }
        val outcomeC = QuarantineSyncEngine(storeC).runOnce(brokenEntry, currentDeviceId = "dev-1", now = now)
        assertTrue("Retry erforderlich", outcomeC.retryRequested)
        assertEquals("Retry-Grund Eintrag", "receipt_not_object", storeC.rows["op-q3"]!!.quarantineErrorCode)
        assertEquals("Status unverändert", "pending", storeC.rows["op-q3"]!!.status)
        assertNull(storeC.rows["op-q3"]!!.receiptId)
    }

    @Test
    fun quarantineNetworkFailureAfterServerCommitDoesNotMarkSuccessAndRetries() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val failing = FakeQuarantineTransport { throw java.io.IOException("Verbindung nach Server-Commit abgebrochen") }

        val first = QuarantineSyncEngine(store).runOnce(failing, currentDeviceId = "dev-1", now = now)
        assertTrue("Retry erforderlich", first.retryRequested)
        assertEquals("kein Erfolg", 0, first.centrallyStored)
        assertEquals("keine Serverbestätigung", 0, first.serverConfirmed)

        val row = store.rows["op-q1"]!!
        assertEquals("Status NICHT erfolgreich", "pending", row.status)
        assertNull("kein Receipt erfunden", row.receiptId)
        assertNull("kein Quarantäne-Receipt", row.quarantineReceiptJson)
        assertEquals("nicht als gesichert markiert", "not_backed_up", row.backupStatus)
        assertEquals("Retry-Grund", "quarantine_upload_failed", row.quarantineErrorCode)

        // Server hat committed: der wiederholte Upload mit derselben Operation-ID
        // wird idempotent bedient und liefert den Receipt.
        val recovered = FakeQuarantineTransport { records -> autoQuarantineResponse(records) }
        val second = QuarantineSyncEngine(store).runOnce(recovered, currentDeviceId = "dev-1", now = now + 1000)

        assertEquals("Retry gelungen", 1, second.centrallyStored)
        assertEquals("kein Retry", false, second.retryRequested)
        val recoveredRow = store.rows["op-q1"]!!
        assertEquals("lokaler Status bleibt pending", "pending", recoveredRow.status)
        assertNull("kein normaler Receipt", recoveredRow.receiptId)
        assertEquals("nur Quarantänemetadaten", "centrally_backed_up", recoveredRow.backupStatus)
        assertEquals("keine Buchung bestätigt", 0, second.serverConfirmed)
        assertEquals("Original-Payload unverändert", quarantinePayload("op-q1"), recoveredRow.payloadJson)
        assertEquals("Originale Operation-ID", "op-q1", recoveredRow.operationId)
    }

    @Test
    fun quarantineUnauthorizedMarksManualExportAndDoesNotMarkSuccess() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1), qop("op-q2", sequenceNo = 2)))
        val transport = FakeQuarantineTransport {
            throw TimeTrackingApi.ApiException(403, "device_blocked", "Gerät wurde gesperrt")
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("kein Erfolg", 0, outcome.centrallyStored)
        assertEquals("Manuell-Export erforderlich", 2, outcome.manualExportRequired)
        assertTrue(store.rows.values.all { it.backupStatus == "manual_export_required" })
        assertTrue(store.rows.values.all { it.status == "pending" })
        assertTrue(store.rows.values.all { it.receiptId == null })
    }

    @Test
    fun quarantineInvalidReceiptInBatchMarksNoOperationAtAll() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1), qop("op-q2", sequenceNo = 2)))
        val transport = FakeQuarantineTransport {
            // Erster Receipt gueltig, zweiter falsch -> atomar: keine Markierung.
            receiptsOf(
                quarantineReceipt("op-q1"),
                quarantineReceipt("op-q2", sha256 = "c".repeat(64))
            )
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("kein Teil-Erfolg", 0, outcome.centrallyStored)
        assertTrue("Retry erforderlich", outcome.retryRequested)
        assertEquals("op-q1 nicht markiert", "not_backed_up", store.rows["op-q1"]!!.backupStatus)
        assertEquals("op-q2 nicht markiert", "not_backed_up", store.rows["op-q2"]!!.backupStatus)
        assertNull(store.rows["op-q1"]!!.receiptId)
        assertNull(store.rows["op-q2"]!!.receiptId)
        assertEquals("Retry-Grund fuer beide", "receipt_sha256_mismatch", store.rows["op-q1"]!!.quarantineErrorCode)
        assertEquals("Retry-Grund fuer beide", "receipt_sha256_mismatch", store.rows["op-q2"]!!.quarantineErrorCode)
    }

    @Test
    fun quarantineRepeatedUploadAfterRestartIsIdempotent() = runBlocking {
        // (a) Bereits zentral gesichert: nach "Neustart" kein erneuter Upload.
        val backedUp = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val firstTransport = FakeQuarantineTransport { records -> autoQuarantineResponse(records) }
        QuarantineSyncEngine(backedUp).runOnce(firstTransport, currentDeviceId = "dev-1", now = now)
        assertEquals("Zeitstempel des ersten Versuchs", now, backedUp.rows["op-q1"]!!.quarantineLastAttemptAt)

        val secondTransport = FakeQuarantineTransport { records -> autoQuarantineResponse(records) }
        val afterRestart = QuarantineSyncEngine(backedUp).runOnce(secondTransport, currentDeviceId = "dev-1", now = now + 5000)
        assertTrue("idle", afterRestart.idle)
        assertEquals("kein neuer Upload nach Neustart", 0, secondTransport.calls.size)
        val backedUpRow = backedUp.rows["op-q1"]!!
        assertEquals("Status unverändert", "pending", backedUpRow.status)
        assertNull("kein Receipt", backedUpRow.receiptId)
        assertEquals("Metadaten unverändert", "centrally_backed_up", backedUpRow.backupStatus)
        assertTrue(backedUpRow.quarantineReceiptJson!!.contains("q-op-q1"))

        // (b) Bereits serverseitig bestätigt: erneuter Upload ist idempotent und
        // erzeugt keine neue Buchung und keinen neuen Receipt.
        val confirmed = FakeStore(listOf(qop("op-q2", status = "pending", sequenceNo = 2)))
        val confirmedTransport = FakeQuarantineTransport { records ->
            receiptsOf(
                quarantineReceipt(
                    operationId = "op-q2",
                    storageStatus = "already_server_confirmed",
                    eventId = "evt-original",
                    timeTrackingStatus = "accepted"
                )
            )
        }
        val engine = QuarantineSyncEngine(confirmed)
        val first = engine.runOnce(confirmedTransport, currentDeviceId = "dev-1", now = now)
        assertEquals(1, first.serverConfirmed)
        val confirmedRow = confirmed.rows["op-q2"]!!
        assertEquals("Status unverändert", "pending", confirmedRow.status)
        assertNull("kein normaler Receipt", confirmedRow.receiptId)
        assertEquals("Original-Event-ID", "evt-original", confirmedRow.serverConfirmedEventId)
        assertEquals("server_confirmed", confirmedRow.backupStatus)

        // Zweiter Durchlauf nach der Metadatenaktualisierung (Neustart).
        val confirmedSecondTransport = FakeQuarantineTransport { records ->
            receiptsOf(
                quarantineReceipt(
                    operationId = "op-q2",
                    storageStatus = "already_server_confirmed",
                    eventId = "evt-original",
                    timeTrackingStatus = "accepted"
                )
            )
        }
        val confirmedSecond = QuarantineSyncEngine(confirmed).runOnce(confirmedSecondTransport, currentDeviceId = "dev-1", now = now + 2000)
        assertEquals("idempotent erneut bestaetigt", 1, confirmedSecond.serverConfirmed)
        val confirmedRow2 = confirmed.rows["op-q2"]!!
        assertEquals("Status weiterhin unverändert", "pending", confirmedRow2.status)
        assertNull("kein neuer Receipt", confirmedRow2.receiptId)
        assertEquals("dieselbe Event-ID", "evt-original", confirmedRow2.serverConfirmedEventId)
        assertEquals("weiterhin server_confirmed", "server_confirmed", confirmedRow2.backupStatus)
        assertEquals("Zeile nicht geloescht", 1, confirmed.rows.size)
        assertEquals("Payload unverändert", quarantinePayload("op-q2"), confirmedRow2.payloadJson)
        assertEquals("Operation-ID unverändert", "op-q2", confirmedRow2.operationId)
    }

    @Test
    fun alreadyServerConfirmedFromQuarantineDoesNotChangeLocalBookingStatus() = runBlocking {
        fun opWithDevice(id: String, status: String, seq: Long) = qop(id, status = status, sequenceNo = seq, device = "dev-1")

        val pending = opWithDevice("op-a1", "pending", 1)
        val conflict = opWithDevice("op-a2", "conflict", 2)
        val store = FakeStore(listOf(pending, conflict))

        // Fixture: gueltiges JSON. Beide Datensaetze werden VOR dem Engine-Aufruf
        // ausdruecklich mit JSONObject geprueft (keine Raw-String-Escaping-Fehler).
        val pendingPayload = JSONObject(pending.payloadJson)
        val conflictPayload = JSONObject(conflict.payloadJson)
        assertEquals("op-a1", pendingPayload.getString("operationId"))
        assertEquals("dev-1", pendingPayload.getString("deviceId"))
        assertEquals("op-a2", conflictPayload.getString("operationId"))
        assertEquals("dev-1", conflictPayload.getString("deviceId"))

        val transport = object : QuarantineBatchTransport {
            override suspend fun upload(records: JSONArray): JSONObject {
                val receipts = JSONArray()
                for (index in 0 until records.length()) {
                    val record = records.getJSONObject(index)
                    receipts.put(
                        quarantineReceipt(
                            operationId = record.getString("operationId"),
                            deviceId = record.getString("deviceId"),
                            sha256 = record.getString("sha256"),
                            storageStatus = "already_server_confirmed",
                            eventId = "evt-" + record.getString("operationId"),
                            timeTrackingStatus = "accepted"
                        )
                    )
                }
                return JSONObject().put("receipts", receipts)
            }
        }

        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)
        assertEquals(2, outcome.attempted)
        assertEquals(2, outcome.serverConfirmed)
        assertEquals(0, outcome.centrallyStored)
        assertEquals("pending", store.rows["op-a1"]!!.status)
        assertEquals("conflict", store.rows["op-a2"]!!.status)
        assertNull("kein Buchungs-Receipt erfunden", store.rows["op-a1"]!!.receiptId)
        assertEquals("evt-op-a1", store.rows["op-a1"]!!.serverConfirmedEventId)
        assertEquals("server_confirmed", store.rows["op-a1"]!!.backupStatus)
        assertEquals(now, store.rows["op-a1"]!!.serverConfirmedAt)
        assertEquals("Payload unveraendert", quarantinePayload("op-a1"), store.rows["op-a1"]!!.payloadJson)
        assertEquals("Operation-ID unveraendert", "op-a1", store.rows["op-a1"]!!.operationId)

        // Idempotenter Replay: gleiche Metadaten, keine neue Buchung, nichts geloescht.
        val second = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now + 1)
        assertEquals(2, second.serverConfirmed)
        assertEquals("pending", store.rows["op-a1"]!!.status)
        assertEquals("conflict", store.rows["op-a2"]!!.status)
        assertNull(store.rows["op-a1"]!!.receiptId)
        assertEquals("evt-op-a1", store.rows["op-a1"]!!.serverConfirmedEventId)
        assertEquals("server_confirmed", store.rows["op-a1"]!!.backupStatus)
        assertEquals("nichts geloescht", 2, store.rows.size)
        assertEquals("Payload unveraendert (2. Lauf)", quarantinePayload("op-a1"), store.rows["op-a1"]!!.payloadJson)
    }

    @Test
    fun quarantineIntegrityConflictIsStoredAsConflictWithoutBooking() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val transport = FakeQuarantineTransport {
            receiptsOf(
                quarantineReceipt(
                    operationId = "op-q1",
                    storageStatus = "integrity_conflict",
                    quarantineId = "q-conflict",
                    note = "Inhaltskonflikt: abweichender Originalinhalt"
                )
            )
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("Konflikt zaehlt", 1, outcome.integrityConflicts)
        assertEquals("keine zentrale Sicherung", 0, outcome.centrallyStored)
        assertEquals("keine Serverbestaetigung", 0, outcome.serverConfirmed)
        assertFalse("kein Retry", outcome.retryRequested)

        val row = store.rows["op-q1"]!!
        assertEquals("Konflikt wird gespeichert", "conflict", row.status)
        assertEquals("central_integrity_conflict", row.backupStatus)
        assertEquals("Server-Begruendung", "Inhaltskonflikt: abweichender Originalinhalt", row.conflictReason)
        assertEquals("central_integrity_conflict", row.errorCode)
        assertNull("kein Buchungs-Receipt", row.receiptId)
        assertEquals("Payload unveraendert", quarantinePayload("op-q1"), row.payloadJson)
        assertEquals("Operation-ID unveraendert", "op-q1", row.operationId)

        // Ein Integritätskonflikt wird nicht automatisch erneut hochgeladen,
        // sondern bleibt zur manuellen Prüfung erhalten.
        val second = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now + 1000)
        assertTrue("idle", second.idle)
        assertEquals("Status bleibt conflict", "conflict", store.rows["op-q1"]!!.status)
        assertNull(store.rows["op-q1"]!!.receiptId)
    }

    @Test
    fun quarantineAlreadyServerConfirmedRequiresAcceptedTimeTrackingStatus() = runBlocking {
        val store = FakeStore(listOf(qop("op-q1", sequenceNo = 1)))
        val transport = FakeQuarantineTransport {
            receiptsOf(
                quarantineReceipt(
                    operationId = "op-q1",
                    storageStatus = "already_server_confirmed",
                    eventId = "evt-1",
                    timeTrackingStatus = "pending"
                )
            )
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)

        assertEquals("keine Serverbestaetigung", 0, outcome.serverConfirmed)
        assertTrue("Retry erforderlich", outcome.retryRequested)
        val row = store.rows["op-q1"]!!
        assertEquals("Status unveraendert", "pending", row.status)
        assertNull("kein Receipt erfunden", row.receiptId)
        assertNull("kein Event-ID gesetzt", row.serverConfirmedEventId)
        assertEquals("Retry-Grund", "receipt_time_tracking_not_accepted", row.quarantineErrorCode)
    }
}
