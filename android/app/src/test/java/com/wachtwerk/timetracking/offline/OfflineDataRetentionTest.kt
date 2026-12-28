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
        override suspend fun pending(): List<PendingOperation> =
            rows.values.filter { it.status == "pending" }.sortedWith(compareBy({ it.sequenceNo }, { it.createdAt }))
        override suspend fun open(): List<PendingOperation> =
            rows.values.filter { it.status in OfflineRetention.PROTECTED_STATUSES ||
                (it.status == "confirmed" && !OfflineRetention.isRemovable(it.status, it.serverStatus, it.receiptId)) }.toList()
        override suspend fun unresolved(): List<PendingOperation> =
            rows.values.filter { it.status == "conflict" || it.status == "rejected" || it.status == "restored_quarantine" ||
                (it.status == "confirmed" && !OfflineRetention.isRemovable(it.status, it.serverStatus, it.receiptId)) }.toList()
        override suspend fun quarantineCandidates(): List<PendingOperation> =
            rows.values.filter { (it.status in setOf("pending", "conflict", "rejected") ||
                (it.status == "confirmed" && !OfflineRetention.isRemovable(it.status, it.serverStatus, it.receiptId))) &&
                it.quarantineReceiptJson.isNullOrBlank() && it.backupStatus != "manual_export_required" }.toList()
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
            )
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
    private val exportSecret = "WWP offline restore secret 2026".toCharArray()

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
        val confirmedWithoutReceipt = op("op-no-receipt", status = "confirmed", sequenceNo = 7)
            .copy(serverStatus = "accepted", receiptId = null)
        val json = ConflictExport.exportJson(
            listOf(conflict, rejected, pending, confirmedWithoutReceipt),
            now,
            "dev-1",
            exportSecret
        )
        val root = JSONObject(json)
        assertEquals(ConflictExport.FORMAT, root.getString("format"))
        assertEquals("AES-256-GCM", root.getString("encryption"))
        assertEquals("PBKDF2-HMAC-SHA256", root.getString("kdf"))
        assertEquals(310_000, root.getInt("iterations"))
        assertFalse("kein Klartext-Manifest im Envelope", root.has("entries"))
        val verified = ConflictExport.verify(json, exportSecret)
        assertTrue(verified.ok)
        assertEquals(4, verified.count)
        assertEquals(64, verified.expectedSha256?.length)
        val entries = JSONArray(ConflictExport.parseEntries(json, exportSecret).map { ConflictExport.canonicalEntry(it) })
        val c = entries.getJSONObject(0)
        for (key in listOf("operationId", "payloadJson", "status", "createdAt", "lastAttemptAt", "errorCode",
            "deviceStatus", "serverStatus", "receiptId", "sequenceNo", "serverResponse", "deviceId",
            "conflictReason", "resolvedAt", "resolvedBy", "resolutionNote", "originalStatus",
            "restoredAt", "quarantineReceiptJson", "backupStatus", "quarantineLastAttemptAt",
            "quarantineErrorCode", "serverConfirmedEventId", "serverConfirmedAt")) {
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
        assertEquals("confirmed", entries.getJSONObject(3).getString("status"))
        assertTrue(entries.getJSONObject(3).isNull("receiptId"))
        val validConfirmed = op("op-confirmed", status = "confirmed", sequenceNo = 8)
            .copy(serverStatus = "accepted", receiptId = "event-confirmed")
        val excluded = runCatching { ConflictExport.exportJson(listOf(validConfirmed), now, "dev-1", exportSecret) }
        assertTrue("gültig bestätigte Buchung wird nicht als offen exportiert", excluded.isFailure)
    }

    @Test
    fun exportIntegrityCheckDetectsManipulation() = runBlocking {
        val rows = listOf(
            op("op-1", status = "conflict", sequenceNo = 1).copy(conflictReason = "device_blocked"),
            op("op-2", status = "rejected", sequenceNo = 2).copy(conflictReason = "bad_request")
        )
        val json = ConflictExport.exportJson(rows, now, "dev-1", exportSecret)
        val ok = ConflictExport.verify(json, exportSecret)
        assertTrue(ok.ok)
        assertEquals(2, ok.count)
        assertEquals(64, ok.expectedSha256!!.length)
        assertEquals(ok.expectedSha256, ok.actualSha256)
        val envelope = JSONObject(json)
        val ciphertext = java.util.Base64.getDecoder().decode(envelope.getString("ciphertext"))
        ciphertext[ciphertext.lastIndex] = (ciphertext.last().toInt() xor 1).toByte()
        envelope.put("ciphertext", java.util.Base64.getEncoder().encodeToString(ciphertext))
        val bad = ConflictExport.verify(envelope.toString(), exportSecret)
        assertFalse(bad.ok)
        assertNotNull(bad.error)
        assertFalse(ConflictExport.verify(json, "wrong passphrase 2026".toCharArray()).ok)
    }

    @Test
    fun restoreExportAvoidsDuplicatesAndNeverConfirms() = runBlocking {
        val source = FakeStore(listOf(
            op("op-c", status = "conflict", sequenceNo = 1).copy(conflictReason = "device_blocked"),
            op("op-r", status = "rejected", sequenceNo = 2).copy(conflictReason = "bad_request")
        ))
        val json = ConflictExport.exportJson(source.open(), now, "dev-1", exportSecret)
        // Neues Gerät: alle Zeilen sind quarantänisiert, nicht normal sendbar.
        val fresh = FakeStore()
        val imported = ConflictExport.restore(fresh, json, exportSecret)
        assertEquals(2, imported.imported)
        assertEquals("restored_quarantine", fresh.rows["op-c"]!!.status)
        assertEquals("restored_quarantine", fresh.rows["op-r"]!!.status)
        assertEquals("conflict", fresh.rows["op-c"]!!.originalStatus)
        assertEquals("rejected", fresh.rows["op-r"]!!.originalStatus)
        assertTrue("importierter Konflikt ist nicht sendbar", fresh.pending().isEmpty())
        assertTrue("wiederhergestellte Quarantäne wird nicht automatisch übertragen", fresh.quarantineCandidates().isEmpty())
        // Zweiter Import: keine Dubletten.
        val again = ConflictExport.restore(fresh, json, exportSecret)
        assertEquals(0, again.imported)
        assertEquals(2, again.skippedExisting)
        assertEquals(2, fresh.rows.size)
        // Geraet, auf dem op-r bereits bestaetigt wurde: op-r wird nicht neu angelegt.
        val confirmedDoc = FakeStore(listOf(op("op-r", status = "confirmed", sequenceNo = 2, receiptId = "ev-9", serverStatus = "accepted")))
        val partial = ConflictExport.restore(confirmedDoc, json, exportSecret)
        assertEquals(1, partial.imported)
        assertEquals(1, partial.skippedExisting)
        assertEquals(1, partial.serverConfirmed)
        assertEquals("ev-9", confirmedDoc.rows["op-r"]!!.receiptId)
        assertFalse("keine bestaetigte Doppelbuchung erzeugt", confirmedDoc.rows.values.any { it.status == "pending" && it.operationId == "op-r" })
        // Manipulierter Export wird abgelehnt.
        val broken = JSONObject(json)
        val bytes = java.util.Base64.getDecoder().decode(broken.getString("ciphertext"))
        bytes[bytes.lastIndex] = (bytes.last().toInt() xor 1).toByte()
        broken.put("ciphertext", java.util.Base64.getEncoder().encodeToString(bytes))
        val rejected = runCatching { ConflictExport.restore(FakeStore(), broken.toString(), exportSecret) }
        assertTrue("manipulierter Export wird nicht importiert", rejected.isFailure)
    }

    @Test
    fun legacyV1IsDetectedAndRequiresExplicitRestoreConfirmation() = runBlocking {
        val legacyRow = op("legacy-op", status = "pending", sequenceNo = 1)
        val entries = JSONArray().put(ConflictExport.canonicalEntry(legacyRow))
        val legacy = JSONObject()
            .put("format", ConflictExport.LEGACY_FORMAT)
            .put("exportedAt", now)
            .put("deviceId", "dev-1")
            .put("count", entries.length())
            .put("integrity", JSONObject()
                .put("algorithm", "SHA-256")
                .put("scope", "entries")
                .put("sha256", ConflictExport.sha256Hex(ConflictExport.canonicalEntries(entries))))
            .put("entries", entries)
            .toString()

        val inspection = ConflictExport.verify(legacy)
        assertTrue(inspection.ok)
        assertTrue(inspection.legacyUnencrypted)
        val refused = runCatching { ConflictExport.restore(FakeStore(), legacy) }
        assertTrue("Legacy-Import benötigt ausdrückliche Bestätigung", refused.isFailure)

        val restored = FakeStore()
        val result = ConflictExport.restore(restored, legacy, allowLegacyPlaintext = true, restoredAt = now + 5)
        assertEquals(1, result.imported)
        assertEquals("restored_quarantine", restored.rows["legacy-op"]!!.status)
        assertEquals("pending", restored.rows["legacy-op"]!!.originalStatus)
        assertTrue(restored.pending().isEmpty())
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
    fun restoreDoesNotAutoBookAndRejectsConflictingPayloadForSameOperation() = runBlocking {
        val original = FakeStore(listOf(
            op("op-same", status = "pending", sequenceNo = 1).copy(serverResponse = "server-a"),
            op("op-other", status = "rejected", sequenceNo = 2)
        ))
        val json = ConflictExport.exportJson(original.open(), now, "dev-1", exportSecret)
        val target = FakeStore()
        val imported = ConflictExport.restore(target, json, exportSecret, restoredAt = now + 10)
        assertEquals(2, imported.imported)
        assertTrue(target.pending().isEmpty())
        assertEquals("restored_quarantine", target.rows["op-same"]!!.status)
        assertEquals("pending", target.rows["op-same"]!!.originalStatus)

        val tamperedPayload = payload("op-same").replace("e-1", "e-99")
        val conflicting = ConflictExport.exportJson(listOf(op("op-same", status = "pending", sequenceNo = 1).copy(payloadJson = tamperedPayload)), now, "dev-1", exportSecret)
        val result = runCatching { ConflictExport.restore(target, conflicting, exportSecret) }
        assertTrue("Konfliktpayload darf nicht still importiert werden", result.isFailure)
        assertEquals("restored_quarantine", target.rows["op-same"]!!.status)
        assertEquals(payload("op-same"), target.rows["op-same"]!!.payloadJson)
    }

    @Test
    fun exportIncludesPendingAndRejectsWrongPassphrase() = runBlocking {
        val rows = listOf(
            op("op-p", status = "pending", sequenceNo = 1),
            op("op-c", status = "conflict", sequenceNo = 2),
            op("op-r", status = "rejected", sequenceNo = 3)
        )
        val json = ConflictExport.exportJson(rows, now, "dev-1", exportSecret)
        val parsed = ConflictExport.parseEntries(json, exportSecret)
        assertEquals(listOf("op-p","op-c","op-r"), parsed.map { it.operationId })
        assertTrue(parsed.all { it.status == "restored_quarantine" })
        assertFalse(ConflictExport.verify(json, "wrong-password-123".toCharArray()).ok)
    }

    @Test
    fun alreadyServerConfirmedFromQuarantineDoesNotChangeLocalBookingStatus() = runBlocking {
        fun opWithDevice(id: String, status: String, seq: Long) = op(id, status = status, sequenceNo = seq).copy(
            payloadJson = """{"operationId":"$id","action":"check_in","employeeId":"e-1","siteId":"site-1","deviceId":"dev-1","at":"2026-12-01T07:00:00Z"}"""
        )
        val pending = opWithDevice("op-a1", "pending", 1)
        val conflict = opWithDevice("op-a2", "conflict", 2)
        val store = FakeStore(listOf(pending, conflict))
        val transport = object : QuarantineBatchTransport {
            override suspend fun upload(records: org.json.JSONArray): org.json.JSONObject {
                val receipts = org.json.JSONArray()
                for (i in 0 until records.length()) {
                    val r = records.getJSONObject(i)
                    receipts.put(org.json.JSONObject()
                        .put("operationId", r.getString("operationId"))
                        .put("deviceId", r.getString("deviceId"))
                        .put("sha256", "a".repeat(64))
                        .put("storageStatus", "already_server_confirmed")
                        .put("timeTrackingStatus", "accepted")
                        .put("eventId", "evt-${r.getString("operationId")}"))
                }
                return org.json.JSONObject().put("receipts", receipts)
            }
        }
        val outcome = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now)
        assertEquals(2, outcome.attempted)
        assertEquals(2, outcome.serverConfirmed)
        assertEquals("pending", store.rows["op-a1"]!!.status)
        assertEquals("conflict", store.rows["op-a2"]!!.status)
        assertNull("no booking receipt invented by quarantine path", store.rows["op-a1"]!!.receiptId)
        assertEquals("evt-op-a1", store.rows["op-a1"]!!.serverConfirmedEventId)
        assertEquals("server_confirmed", store.rows["op-a1"]!!.backupStatus)
        assertEquals(now, store.rows["op-a1"]!!.serverConfirmedAt)

        // idempotent replay
        val second = QuarantineSyncEngine(store).runOnce(transport, currentDeviceId = "dev-1", now = now + 1)
        assertEquals(2, second.serverConfirmed)
        assertEquals("pending", store.rows["op-a1"]!!.status)
        assertNull(store.rows["op-a1"]!!.receiptId)
        assertEquals("evt-op-a1", store.rows["op-a1"]!!.serverConfirmedEventId)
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
}
