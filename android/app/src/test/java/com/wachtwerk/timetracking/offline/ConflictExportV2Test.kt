package com.wachtwerk.timetracking.offline

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.Base64
import kotlinx.coroutines.runBlocking

/**
 * P1.1: Verschlüsselter Export v2 (AES-256-GCM/PBKDF2-HMAC-SHA256 310000)
 * und sichere Wiederherstellung auf einem Ersatzgerät.
 *
 * Abdeckung:
 * - Verschlüsselung, Zufall (Salt/Nonce), AAD, Manifest-Integrität, Tampererkennung
 * - Passphrase-Prüfung, Bestätigung/ Länge, falsches Passwort, Altformat v1
 * - Import: original Operation-IDs/Zeiten/Geräteidentität, kein automatisches
 *   Senden/Neubuchen, Idempotenz, Konflikt/Abbruch ohne Teilimport, Teilergebnisse
 * - keine Passwort-/Schlüsselmaterialien in Datei, Datenbank oder Fehlermeldungen
 *
 * Die Tests laufen als JVM-Unit-Tests (org.json + JCE), ohne Android-Context.
 * Sie ersetzen keinen echten Gerätetest, belegen aber die Ablauf- und
 * Kryptologilogik deterministisch.
 */
class ConflictExportV2Test {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private companion object {
        const val NOW = 1_700_000_000_000L
        const val PASSPHRASE = "test-geheimnis-123"
        const val OLD_DEVICE = "device-old"
        const val NEW_DEVICE = "device-new"
    }

    // ---------------------------------------------------------------- Test-Doubles

    /**
     * In-Memory-Queue mit identischer Semantik wie das Room-DAO:
     * restaurierte Zeilen (restoredAt != null) sind nie automatisch sendbar
     * und keine Quarantäne-Upload-Kandidaten.
     */
    private open class FakeStore(initial: List<PendingOperation> = emptyList()) : QueueStore {
        val rows = LinkedHashMap<String, PendingOperation>()
        var failInserts = false
        init { initial.forEach { rows[it.operationId] = it } }

        private fun isRemovable(op: PendingOperation): Boolean =
            op.status == "confirmed" && op.serverStatus == "accepted" && !op.receiptId.isNullOrBlank()

        override suspend fun pending(): List<PendingOperation> =
            rows.values.filter { it.status == "pending" && it.restoredAt == null }
                .sortedWith(compareBy({ it.sequenceNo }, { it.createdAt }))

        override suspend fun open(): List<PendingOperation> = rows.values.filter {
            it.status in setOf("pending", "conflict", "rejected", "restored_quarantine") ||
                it.restoredAt != null || !isRemovable(it)
        }.sortedWith(compareBy({ it.sequenceNo }, { it.createdAt }))

        override suspend fun unresolved(): List<PendingOperation> = rows.values.filter {
            it.status in setOf("conflict", "rejected", "restored_quarantine") ||
                it.restoredAt != null || !isRemovable(it)
        }.sortedWith(compareBy({ it.sequenceNo }, { it.createdAt }))

        override suspend fun quarantineCandidates(): List<PendingOperation> =
            rows.values.filter {
                it.backupStatus != "manual_export_required" &&
                    it.restoredAt == null &&
                    (it.quarantineReceiptJson.isNullOrBlank() || it.backupStatus == "server_confirmed") &&
                    (
                        it.status in setOf("pending", "conflict", "rejected") ||
                            (it.status == "confirmed" && !isRemovable(it)) ||
                            it.backupStatus == "server_confirmed"
                        )
            }.sortedWith(compareBy({ it.sequenceNo }, { it.createdAt }))

        override suspend fun all(): List<PendingOperation> = rows.values.toList()
        override suspend fun get(operationId: String): PendingOperation? = rows[operationId]
        override suspend fun save(operation: PendingOperation) { rows[operation.operationId] = operation }
        override suspend fun exists(operationId: String): Int = if (rows.containsKey(operationId)) 1 else 0

        override suspend fun reject(
            operationId: String,
            errorCode: String?,
            serverResponse: String?,
            conflictReason: String?,
            now: Long
        ) {
            val op = rows[operationId] ?: return
            rows[operationId] = op.copy(
                status = "rejected",
                errorCode = errorCode,
                serverResponse = serverResponse,
                conflictReason = conflictReason,
                lastAttemptAt = now
            )
        }

        override suspend fun insertIgnore(operation: PendingOperation): Boolean {
            if (rows.containsKey(operation.operationId)) return false
            rows[operation.operationId] = operation
            return true
        }

        override suspend fun insertIgnoreAll(operations: List<PendingOperation>): List<Long> {
            if (failInserts) throw IllegalStateException("Disk voll")
            if (operations.any { rows.containsKey(it.operationId) }) return operations.map { -1L }
            operations.forEach { rows[it.operationId] = it }
            return operations.map { 1L }
        }

        override suspend fun recordQuarantineReceipt(
            operationId: String,
            backupStatus: String,
            now: Long,
            errorCode: String?,
            receiptJson: String
        ): Int {
            val op = rows[operationId] ?: return 0
            rows[operationId] = op.copy(backupStatus = backupStatus, quarantineLastAttemptAt = now, quarantineErrorCode = errorCode, quarantineReceiptJson = receiptJson)
            return 1
        }

        override suspend fun recordQuarantineConflict(
            operationId: String,
            reason: String,
            now: Long,
            receiptJson: String
        ): Int {
            val op = rows[operationId] ?: return 0
            rows[operationId] = op.copy(backupStatus = "central_integrity_conflict", quarantineErrorCode = "central_integrity_conflict", quarantineReceiptJson = receiptJson, quarantineLastAttemptAt = now, conflictReason = reason)
            return 1
        }

        override suspend fun recordServerConfirmedFromQuarantine(
            operationId: String,
            eventId: String,
            serverResponse: String,
            now: Long,
            receiptJson: String
        ): Int {
            val op = rows[operationId] ?: return 0
            rows[operationId] = op.copy(backupStatus = "server_confirmed", serverConfirmedEventId = eventId, serverConfirmedAt = now, quarantineReceiptJson = receiptJson)
            return 1
        }

        override suspend fun recordQuarantineRetry(operationId: String, errorCode: String?, now: Long): Int {
            val op = rows[operationId] ?: return 0
            rows[operationId] = op.copy(quarantineLastAttemptAt = now, quarantineErrorCode = errorCode)
            return 1
        }

        override suspend fun recordQuarantineAttempt(
            operationId: String,
            backupStatus: String,
            now: Long,
            errorCode: String?
        ): Int {
            val op = rows[operationId] ?: return 0
            rows[operationId] = op.copy(backupStatus = backupStatus, quarantineLastAttemptAt = now, quarantineErrorCode = errorCode)
            return 1
        }

        override suspend fun removeConfirmedWithReceipt() {
            rows.entries.removeAll { isRemovable(it.value) }
        }

        // Synchrone Zugriffe für Assertions außerhalb von Coroutinen.
        fun getSync(operationId: String): PendingOperation? = rows[operationId]
        fun pendingSync(): List<PendingOperation> =
            rows.values.filter { it.status == "pending" && it.restoredAt == null }
                .sortedWith(compareBy({ it.sequenceNo }, { it.createdAt }))
        fun openSync(): List<PendingOperation> = rows.values.filter {
            it.status in setOf("pending", "conflict", "rejected", "restored_quarantine") ||
                it.restoredAt != null || !isRemovable(it)
        }.sortedWith(compareBy({ it.sequenceNo }, { it.createdAt }))
        fun unresolvedSync(): List<PendingOperation> = rows.values.filter {
            it.status in setOf("conflict", "rejected", "restored_quarantine") ||
                it.restoredAt != null || !isRemovable(it)
        }.sortedWith(compareBy({ it.sequenceNo }, { it.createdAt }))
        fun candidatesSync(): List<PendingOperation> = rows.values.filter {
            it.backupStatus != "manual_export_required" &&
                it.restoredAt == null &&
                (it.quarantineReceiptJson.isNullOrBlank() || it.backupStatus == "server_confirmed") &&
                (
                    it.status in setOf("pending", "conflict", "rejected") ||
                        (it.status == "confirmed" && !isRemovable(it)) ||
                        it.backupStatus == "server_confirmed"
                    )
                }.sortedWith(compareBy({ it.sequenceNo }, { it.createdAt }))
        fun allSync(): List<PendingOperation> = rows.values.toList()
    }

    /** Store, der beim Schreiben mit einem Speicherfehler abbricht. */
    private class FailingStore(initial: List<PendingOperation> = emptyList()) : FakeStore(initial) {
        override suspend fun insertIgnoreAll(operations: List<PendingOperation>): List<Long> {
            throw IllegalStateException("Disk voll")
        }
    }

    // ---------------------------------------------------------------- Helpers

    private fun payload(id: String, deviceId: String = OLD_DEVICE, timestamp: Long = 1_700_000_000_000L): String =
        JSONObject()
            .put("operationId", id)
            .put("deviceId", deviceId)
            .put("action", "check_in")
            .put("timestamp", timestamp)
            .toString()

    private fun row(
        id: String,
        status: String = "pending",
        deviceId: String = OLD_DEVICE,
        sequenceNo: Long = 1L,
        createdAt: Long = NOW,
        lastAttemptAt: Long? = null,
        errorCode: String? = null,
        originalStatus: String? = null,
        restoredAt: Long? = null,
        backupStatus: String = "not_backed_up",
        serverConfirmedEventId: String? = null,
        serverConfirmedAt: Long? = null,
        quarantineReceiptJson: String? = null,
        receiptId: String? = null,
        serverStatus: String = "not_confirmed",
        deviceStatus: String = "device_bound",
        payloadJson: String = payload(id, deviceId)
    ): PendingOperation = PendingOperation(
        operationId = id,
        payloadJson = payloadJson,
        status = status,
        createdAt = createdAt,
        lastAttemptAt = lastAttemptAt,
        errorCode = errorCode,
        sequenceNo = sequenceNo,
        deviceId = deviceId,
        deviceStatus = deviceStatus,
        serverStatus = serverStatus,
        receiptId = receiptId,
        originalStatus = originalStatus,
        restoredAt = restoredAt,
        backupStatus = backupStatus,
        serverConfirmedEventId = serverConfirmedEventId,
        serverConfirmedAt = serverConfirmedAt,
        quarantineReceiptJson = quarantineReceiptJson
    )

    private fun envelopeOf(json: String): JSONObject = JSONObject(json)

    private fun saltNonce(envelope: JSONObject): Pair<ByteArray, ByteArray> =
        Base64.getDecoder().decode(envelope.getString("salt")) to Base64.getDecoder().decode(envelope.getString("nonce"))

    private fun reSeal(manifest: JSONObject, passphrase: CharArray, salt: ByteArray, nonce: ByteArray, aad: String = ConflictExport.aad()): String =
        ConflictExport.sealManifest(manifest, passphrase, salt, nonce, aad)

    // ---------------------------------------------------------------- Verschlüsselung

    @Test
    fun v2ExportIstVerschluesseltMitVerbindlichenParametern() {
        val rows = listOf(row("op-1", status = "conflict"), row("op-2", status = "rejected", sequenceNo = 2L))
        val json = ConflictExport.exportJson(rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val root = envelopeOf(json)

        assertEquals(ConflictExport.FORMAT, root.getString("format"))
        assertEquals(2, root.getInt("formatVersion"))
        assertEquals("AES-256-GCM", root.getString("encryption"))
        assertEquals("PBKDF2-HMAC-SHA256", root.getString("kdf"))
        assertEquals(310_000, root.getInt("iterations"))
        assertEquals(16, Base64.getDecoder().decode(root.getString("salt")).size)
        assertEquals(12, Base64.getDecoder().decode(root.getString("nonce")).size)
        assertFalse("Kein Klartext-entries im Envelope", root.has("entries"))
        assertFalse("Kein Klartext-payloadJson", json.contains("payloadJson"))
        assertFalse("Kein Passwort im Export", json.contains(PASSPHRASE))
        assertFalse("Kein Schlüsselmaterial im Export", json.contains("PRIVATE KEY") || json.contains("keystore") || json.contains("privateKey"))
        // Chiffrat ist nicht der Klartext und enthält die Operation-ID nicht im Klartext.
        assertFalse(json.contains("op-1"))
        assertTrue(ConflictExport.verify(json, PASSPHRASE.toCharArray()).ok)
    }

    @Test
    fun zweiExporteDerselbenDatenSindUnterscheidbarDurchZufaelligenSaltUndNonce() {
        val rows = listOf(row("op-1", status = "conflict"), row("op-2", status = "pending", sequenceNo = 2L))
        val first = ConflictExport.exportJson(rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val second = ConflictExport.exportJson(rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())

        assertNotEquals("Zufälliger Salt/Nonce muss jedes Chiffrat unterscheiden", first, second)
        val e1 = envelopeOf(first)
        val e2 = envelopeOf(second)
        assertNotEquals(e1.getString("salt"), e2.getString("salt"))
        assertNotEquals(e1.getString("nonce"), e2.getString("nonce"))
        assertNotEquals(e1.getString("ciphertext"), e2.getString("ciphertext"))

        // Beide Chiffrate entschlüsseln sich zu denselben Einträgen.
        val m1 = ConflictExport.openManifest(e1, PASSPHRASE.toCharArray())
        val m2 = ConflictExport.openManifest(e2, PASSPHRASE.toCharArray())
        assertEquals(m1.toString(), m2.toString())
        assertTrue(ConflictExport.verify(first, PASSPHRASE.toCharArray()).ok)
        assertTrue(ConflictExport.verify(second, PASSPHRASE.toCharArray()).ok)
    }

    @Test
    fun exportUndImportErhaltenOriginalOperationIdsZeitenUndGerteidentitat() {
        val original = row(
            "op-42",
            status = "conflict",
            deviceId = OLD_DEVICE,
            sequenceNo = 7L,
            createdAt = NOW - 1000L,
            originalStatus = "conflict"
        ).copy(
            lastAttemptAt = NOW - 500L,
            errorCode = "device_not_authorized",
            deviceStatus = "device_blocked",
            serverStatus = "device_rejected",
            conflictReason = "Gerät gesperrt",
            resolvedAt = NOW - 100L,
            resolvedBy = "Terminal",
            resolutionNote = "geprüft"
        )
        val json = ConflictExport.exportJson(listOf(original), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val store = FakeStore()
        val result = runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 1) }

        assertEquals(1, result.imported)
        val imported = store.getSync("op-42")!!
        assertEquals("op-42", imported.operationId)
        assertEquals("conflict", imported.status)
        assertEquals("conflict", imported.originalStatus)
        assertEquals(NOW - 1000L, imported.createdAt)
        assertEquals(NOW - 500L, imported.lastAttemptAt)
        assertEquals(7L, imported.sequenceNo)
        assertEquals(OLD_DEVICE, imported.deviceId)
        assertEquals(OLD_DEVICE, JSONObject(imported.payloadJson).getString("deviceId"))
        assertEquals("device_not_authorized", imported.errorCode)
        assertEquals("device_blocked", imported.deviceStatus)
        assertEquals("device_rejected", imported.serverStatus)
        assertEquals("Gerät gesperrt", imported.conflictReason)
        assertEquals(NOW - 100L, imported.resolvedAt)
        assertEquals("Terminal", imported.resolvedBy)
        assertEquals("geprüft", imported.resolutionNote)
        assertEquals(NOW + 1L, imported.restoredAt)
        assertEquals("not_backed_up", imported.backupStatus)
    }

    @Test
    fun falschesPasswortWirdAbgelehntOhnePasswortInDerFehlermeldung() {
        val json = ConflictExport.exportJson(listOf(row("op-1")), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val wrong = "falsches-geheimnis-999".toCharArray()

        val check = ConflictExport.verify(json, wrong)
        assertFalse(check.ok)
        assertNotNull(check.error)
        assertFalse("Fehlermeldung darf das Passwort nicht enthalten", check.error!!.contains(PASSPHRASE))
        assertFalse(check.error!!.contains(PASSPHRASE))

        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { ConflictExport.restore(FakeStore(), json, wrong, false, NOW) }
        }
        assertThrows(IllegalArgumentException::class.java) {
            ConflictExport.parseEntries(json, wrong)
        }
    }

    @Test
    fun manipulierteCiphertextWirdAbgelehnt() {
        val json = ConflictExport.exportJson(listOf(row("op-1")), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val envelope = envelopeOf(json)
        val ciphertext = Base64.getDecoder().decode(envelope.getString("ciphertext"))
        ciphertext[0] = (ciphertext[0].toInt() xor 0x01).toByte()
        envelope.put("ciphertext", Base64.getEncoder().encodeToString(ciphertext))

        val check = ConflictExport.verify(envelope.toString(), PASSPHRASE.toCharArray())
        assertFalse(check.ok)
        assertNotNull(check.error)
    }

    @Test
    fun manipulierteVerschluesselungsmetadatenWerdenAbgelehnt() {
        val rows = listOf(row("op-1"), row("op-2", sequenceNo = 2L))
        val first = ConflictExport.exportJson(rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val second = ConflictExport.exportJson(rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val e1 = envelopeOf(first)
        val e2 = envelopeOf(second)

        // Iterationszahl
        val tamperedIterations = JSONObject(e1.toString()).apply { put("iterations", 309_999) }
        assertFalse(ConflictExport.verify(tamperedIterations.toString(), PASSPHRASE.toCharArray()).ok)
        // Formatversion
        val tamperedVersion = JSONObject(e1.toString()).apply { put("formatVersion", 3) }
        assertFalse(ConflictExport.verify(tamperedVersion.toString(), PASSPHRASE.toCharArray()).ok)
        // Algorithmus
        val tamperedCipher = JSONObject(e1.toString()).apply { put("encryption", "AES-128-GCM") }
        assertFalse(ConflictExport.verify(tamperedCipher.toString(), PASSPHRASE.toCharArray()).ok)
        // KDF
        val tamperedKdf = JSONObject(e1.toString()).apply { put("kdf", "PBKDF2-HMAC-SHA1") }
        assertFalse(ConflictExport.verify(tamperedKdf.toString(), PASSPHRASE.toCharArray()).ok)
        // Salt getauscht (falscher Schlüssel)
        val swappedSalt = JSONObject(e1.toString()).apply { put("salt", e2.getString("salt")) }
        assertFalse(ConflictExport.verify(swappedSalt.toString(), PASSPHRASE.toCharArray()).ok)
        // Nonce getauscht
        val swappedNonce = JSONObject(e1.toString()).apply { put("nonce", e2.getString("nonce")) }
        assertFalse(ConflictExport.verify(swappedNonce.toString(), PASSPHRASE.toCharArray()).ok)
        // Ungültige Base64
        val brokenBase64 = JSONObject(e1.toString()).apply { put("salt", "!!!nicht-base64!!!") }
        assertFalse(ConflictExport.verify(brokenBase64.toString(), PASSPHRASE.toCharArray()).ok)
    }

    @Test
    fun manipuliertesManifestWirdDurchIntegritaetErkannt() {
        val json = ConflictExport.exportJson(listOf(row("op-1"), row("op-2", sequenceNo = 2L)), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val envelope = envelopeOf(json)
        val (salt, nonce) = saltNonce(envelope)
        val manifest = ConflictExport.openManifest(envelope, PASSPHRASE.toCharArray())

        // Metadaten ändern, ohne die Integritätsprüfung neu zu bilden.
        manifest.put("exportedAt", manifest.getLong("exportedAt") + 1)
        val tampered = reSeal(manifest, PASSPHRASE.toCharArray(), salt, nonce)
        val check = ConflictExport.verify(tampered, PASSPHRASE.toCharArray())
        assertFalse(check.ok)
        assertTrue(check.error!!.contains("Integrität", ignoreCase = true))

        // Eintrag ändern, ohne Integrity neu zu bilden.
        val manifest2 = ConflictExport.openManifest(envelope, PASSPHRASE.toCharArray())
        val entries = manifest2.getJSONArray("entries")
        val first = entries.getJSONObject(0)
        first.put("createdAt", first.getLong("createdAt") + 1)
        manifest2.put("entries", entries)
        val tampered2 = reSeal(manifest2, PASSPHRASE.toCharArray(), salt, nonce)
        assertFalse(ConflictExport.verify(tampered2, PASSPHRASE.toCharArray()).ok)
    }

    @Test
    fun falscheAadWirdAbgelehnt() {
        val json = ConflictExport.exportJson(listOf(row("op-1")), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val envelope = envelopeOf(json)
        val (salt, nonce) = saltNonce(envelope)
        val manifest = ConflictExport.openManifest(envelope, PASSPHRASE.toCharArray())

        val wrongAad = reSeal(manifest, PASSPHRASE.toCharArray(), salt, nonce, aad = "ANDERE-AAD")
        val check = ConflictExport.verify(wrongAad, PASSPHRASE.toCharArray())
        assertFalse(check.ok)
        assertTrue(check.error!!.contains("Wiederherstellungsgeheimnis falsch", ignoreCase = true))
    }

    @Test
    fun verifizierungOhnePassphraseFuerV2WirdAbgelehnt() {
        val json = ConflictExport.exportJson(listOf(row("op-1")), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val check = ConflictExport.verify(json, null)
        assertFalse(check.ok)
        assertTrue(check.error!!.contains("Geheimnis", ignoreCase = true))
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { ConflictExport.restore(FakeStore(), json, null, false, NOW) }
        }
        assertThrows(IllegalArgumentException::class.java) {
            ConflictExport.parseEntries(json, null)
        }
    }

    @Test
    fun kurzesPasswortWirdAbgelehnt() {
        val rows = listOf(row("op-1"))
        assertThrows(IllegalArgumentException::class.java) {
            ConflictExport.exportJson(rows, NOW, NEW_DEVICE, "kurz".toCharArray())
        }
        assertThrows(IllegalArgumentException::class.java) {
            ConflictExport.exportJson(rows, NOW, NEW_DEVICE, "12345678901".toCharArray())
        }
        // Exakt 12 Zeichen ist erlaubt.
        val ok = ConflictExport.exportJson(rows, NOW, NEW_DEVICE, "123456789012".toCharArray())
        assertTrue(ConflictExport.verify(ok, "123456789012".toCharArray()).ok)
    }

    @Test
    fun unbekanntesFormatWirdAbgelehnt() {
        assertFalse(ConflictExport.verify("{\"format\":\"wwp-unbekannt\"}").ok)
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { ConflictExport.restore(FakeStore(), "{\"format\":\"wwp-unbekannt\"}", PASSPHRASE.toCharArray(), false, NOW) }
        }
    }

    // ---------------------------------------------------------------- Altformat v1

    @Test
    fun exportV1BleibtFuerBestandsdateienLesbar() {
        val rows = listOf(row("op-1", status = "conflict"), row("op-2", status = "rejected", sequenceNo = 2L))
        val v1 = ConflictExport.exportJson(rows, NOW, OLD_DEVICE)
        val root = envelopeOf(v1)

        assertEquals(ConflictExport.LEGACY_FORMAT, root.getString("format"))
        assertFalse("v1 ist nicht verschlüsselt", root.has("encryption"))
        assertEquals(2, root.getInt("count"))
        assertTrue(ConflictExport.verify(v1).ok)
        assertFalse("v1 wird nicht als v2 ausgegeben", jsonContainsFormat(v1, ConflictExport.FORMAT))

        // v1 ohne ausdrückliche Bestätigung wird nicht importiert.
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { ConflictExport.restore(FakeStore(), v1, null, false, NOW) }
        }
    }

    @Test
    fun altformatV1MitBestaetigungWirdImportiertUndIstNieAutomatischSendbar() {
        val rows = listOf(row("op-1", status = "conflict", sequenceNo = 1L), row("op-2", status = "rejected", sequenceNo = 2L))
        val v1 = ConflictExport.exportJson(rows, NOW, OLD_DEVICE)
        val store = FakeStore()

        val result = runBlocking { ConflictExport.restore(store, v1, null, true, NOW + 5) }
        assertEquals(2, result.imported)
        assertEquals("conflict", store.getSync("op-1")!!.status)
        assertEquals("rejected", store.getSync("op-2")!!.status)
        assertNotNull(store.getSync("op-1")!!.restoredAt)
        assertEquals(NOW + 5, store.getSync("op-1")!!.restoredAt)
        assertTrue("Wiederhergestellte Zeile ist nie automatisch sendbar",
            !OfflineRetention.isAutoTransmittable("conflict", store.getSync("op-1")!!.restoredAt))
        assertTrue("pending-Queue bleibt leer", store.pendingSync().isEmpty())
        assertTrue("Keine Quarantäne-Upload-Kandidaten", store.candidatesSync().isEmpty())
        assertEquals(2, store.openSync().size)
        assertEquals(2, store.unresolvedSync().size)

        // Zweiter Import bleibt idempotent.
        val again = runBlocking { ConflictExport.restore(store, v1, null, true, NOW + 6) }
        assertEquals(0, again.imported)
        assertEquals(2, again.skippedExisting)
        assertEquals(2, store.rows.size)
    }

    @Test
    fun legacyZweArgumentVarianteNurFuerV1UndNurFuerBestandsdaten() {
        val v1 = ConflictExport.exportJson(listOf(row("op-1", status = "conflict")), NOW, OLD_DEVICE)
        val store = FakeStore()
        val result = runBlocking { ConflictExport.restore(store, v1) }
        assertEquals(1, result.imported)
        assertNotNull("v1-Bestandsdatei wird über die Legacy-Variante übernommen", store.getSync("op-1")!!.restoredAt)

        val v2 = ConflictExport.exportJson(listOf(row("op-2")), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { ConflictExport.restore(FakeStore(), v2) }
        }
    }

    @Test
    fun manipuliertesAltformatWirdAbgelehnt() {
        val v1 = ConflictExport.exportJson(listOf(row("op-1", status = "conflict", errorCode = "device_not_authorized")), NOW, OLD_DEVICE)
        val tampered = v1.replace("\"device_not_authorized\"", "\"ok\"")
        assertFalse(ConflictExport.verify(tampered).ok)
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { ConflictExport.restore(FakeStore(), tampered, null, true, NOW) }
        }
        // Fehlende Prüfsumme / falsche Anzahl
        val noHash = JSONObject(v1.toString()).remove("integrity").toString()
        assertFalse(ConflictExport.verify(noHash).ok)
    }

    private fun jsonContainsFormat(json: String, format: String): Boolean =
        runCatching { JSONObject(json).optString("format") == format }.getOrDefault(false)

    // ---------------------------------------------------------------- Import-Semantik

    @Test
    fun importIstIdempotentUndErzeugtKeineDubletten() {
        val rows = listOf(row("op-1", status = "conflict", sequenceNo = 1L), row("op-2", status = "rejected", sequenceNo = 2L))
        val json = ConflictExport.exportJson(rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val store = FakeStore()

        val first = runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 1) }
        assertEquals(2, first.imported)
        assertEquals(2, store.rows.size)

        val second = runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 2) }
        assertEquals(0, second.imported)
        assertEquals(2, second.skippedExisting)
        assertEquals(2, store.rows.size)

        val third = runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 3) }
        assertEquals(0, third.imported)
        assertEquals(2, store.rows.size)
        // Status/resolvedAt bleiben unverändert (kein stilles Überschreiben).
        assertEquals("conflict", store.getSync("op-1")!!.status)
        assertEquals(NOW + 1, store.getSync("op-1")!!.restoredAt)
    }

    @Test
    fun importBehältOriginaleStatusUndMetadaten() {
        val original = row(
            "op-meta",
            status = "conflict",
            originalStatus = "conflict",
            sequenceNo = 3L,
            lastAttemptAt = NOW - 200L,
            errorCode = "device_rejected",
            backupStatus = "centrally_backed_up",
            quarantineReceiptJson = """{"receipt":"q-1"}""",
            serverConfirmedEventId = "ev-9",
            serverConfirmedAt = NOW - 200L,
            receiptId = null,
            serverStatus = "device_rejected"
        ).copy(resolvedAt = NOW - 300L, resolvedBy = "Terminal", resolutionNote = "geprüft")
        val json = ConflictExport.exportJson(listOf(original), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val store = FakeStore()

        // Neuer Import-Zeitpunkt darf ein bereits gesetztes restoredAt nicht überschreiben.
        val result = runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 777) }
        assertEquals(1, result.imported)
        val imported = store.getSync("op-meta")!!
        assertEquals("conflict", imported.status)
        assertEquals("conflict", imported.originalStatus)
        assertEquals("centrally_backed_up", imported.backupStatus)
        assertEquals("""{"receipt":"q-1"}""", imported.quarantineReceiptJson)
        assertEquals("ev-9", imported.serverConfirmedEventId)
        assertEquals(NOW - 200L, imported.serverConfirmedAt)
        assertEquals(NOW - 300L, imported.resolvedAt)
        assertEquals("Terminal", imported.resolvedBy)
        assertEquals("geprüft", imported.resolutionNote)
        assertEquals(NOW - 200L, imported.lastAttemptAt)
    }

    @Test
    fun importErsetztDieUrsprungsGerteidentitatNicht() {
        val rowOld = row("op-dev", deviceId = OLD_DEVICE, sequenceNo = 1L)
        val json = ConflictExport.exportJson(listOf(rowOld), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())

        // Manifest trägt den Sicherungsort (neues Gerät), die Einträge die Herkunft.
        val manifest = ConflictExport.openManifest(envelopeOf(json), PASSPHRASE.toCharArray())
        assertEquals(NEW_DEVICE, manifest.getString("deviceId"))
        assertEquals(OLD_DEVICE, manifest.getJSONArray("entries").getJSONObject(0).getString("deviceId"))

        val store = FakeStore()
        runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 1) }
        val imported = store.getSync("op-dev")!!
        assertEquals(OLD_DEVICE, imported.deviceId)
        assertEquals(OLD_DEVICE, JSONObject(imported.payloadJson).getString("deviceId"))
        assertEquals("pending", imported.originalStatus)
        assertEquals("pending", imported.status)
    }

    @Test
    fun importMitAbweichendemPayloadAbbrichtOhneJedenSchreibvorgang() {
        val existing = row("op-2", status = "conflict", sequenceNo = 2L, payloadJson = payload("op-2", OLD_DEVICE, NOW - 1L))
        val store = FakeStore(listOf(existing))
        val incoming = row("op-1", status = "pending", sequenceNo = 1L)
        val conflicting = row("op-2", status = "pending", sequenceNo = 2L, payloadJson = payload("op-2", OLD_DEVICE, NOW - 2L))

        val json = ConflictExport.exportJson(listOf(incoming, conflicting), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val sizeBefore = store.rows.size

        val error = assertThrows(IllegalArgumentException::class.java) {
            runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 1) }
        }
        assertTrue(error.message!!.contains("abweichendem"))
        assertEquals("Präventive Prüfung: nichts geschrieben", sizeBefore, store.rows.size)
        assertNull("Kein Teilimport", store.getSync("op-1"))
    }

    @Test
    fun importMitDoppelterOperationIdImExportWirdAbgelehnt() {
        val json = ConflictExport.exportJson(listOf(row("op-1"), row("op-2", sequenceNo = 2L)), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val envelope = envelopeOf(json)
        val (salt, nonce) = saltNonce(envelope)
        val manifest = ConflictExport.openManifest(envelope, PASSPHRASE.toCharArray())
        val entries = manifest.getJSONArray("entries")
        val duplicated = JSONArray()
        for (i in 0 until entries.length()) duplicated.put(entries.get(i))
        duplicated.put(entries.getJSONObject(0)) // identische Operation-ID erneut
        manifest.put("entries", duplicated)
        manifest.put("count", duplicated.length())

        // Integrität wird für das manipulierte Manifest neu gebildet, die
        // Strukturprüfung muss die doppelte ID trotzdem verwerfen.
        val tampered = reSeal(ConflictExport.attachManifestIntegrity(manifest), PASSPHRASE.toCharArray(), salt, nonce)
        val check = ConflictExport.verify(tampered, PASSPHRASE.toCharArray())
        assertFalse(check.ok)
        assertTrue("Fehler: ${check.error}", check.error!!.contains("doppelt", ignoreCase = true))
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { ConflictExport.restore(FakeStore(), tampered, PASSPHRASE.toCharArray(), false, NOW) }
        }
    }

    @Test
    fun teilimportImportiertNurFehlendeUndZaehltBestehende() {
        val op1 = row("op-1", status = "conflict", sequenceNo = 1L)
        val op2 = row("op-2", status = "rejected", sequenceNo = 2L)
        val json = ConflictExport.exportJson(listOf(op1, op2), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val store = FakeStore(listOf(op2)) // bereits vorhanden, identischer Payload

        val result = runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 1) }
        assertEquals(1, result.imported)
        assertEquals(1, result.skippedExisting)
        assertEquals(0, result.skippedNotOpen)
        assertEquals(0, result.skippedInvalid)
        assertEquals(2, store.rows.size)
        assertEquals("conflict", store.getSync("op-1")!!.status)
        assertEquals("rejected", store.getSync("op-2")!!.status)
    }

    @Test
    fun gleicherPayloadBeiUnterschiedlichemStatusAendertDenStatusNicht() {
        val incoming = row("op-1", status = "pending", sequenceNo = 1L)
        val local = row("op-1", status = "conflict", sequenceNo = 1L) // identischer Payload
        assertEquals(incoming.payloadJson, local.payloadJson)
        val json = ConflictExport.exportJson(listOf(incoming), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val store = FakeStore(listOf(local))

        val result = runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 1) }
        assertEquals(0, result.imported)
        assertEquals(1, result.skippedExisting)
        assertEquals("conflict", store.getSync("op-1")!!.status)
    }

    @Test
    fun wiederhergestelltePendingZeilenSindNieAutomatischSendbar() {
        val json = ConflictExport.exportJson(listOf(row("op-p", status = "pending", sequenceNo = 1L)), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val store = FakeStore()

        runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 1) }
        val imported = store.getSync("op-p")!!
        // Der ursprüngliche Status bleibt sichtbar...
        assertEquals("pending", imported.status)
        // ... aber restoredAt macht die Zeile zum manuellen Prüfdatensatz.
        assertNotNull(imported.restoredAt)
        assertTrue(OfflineRetention.isRestoredImport(imported))
        assertFalse("Nie automatisch senden", OfflineRetention.isAutoTransmittable("pending", imported.restoredAt))
        assertTrue("pending() schließt restaurierte Zeilen aus", store.pendingSync().isEmpty())
        assertTrue("Keine Quarantäne-Upload-Kandidaten", store.candidatesSync().isEmpty())
        assertTrue("Sichtbar in offenen Buchungen", store.openSync().any { it.operationId == "op-p" })
        assertTrue("Sichtbar in ungeklärten Buchungen", store.unresolvedSync().any { it.operationId == "op-p" })
        // Die Ein-Argument-Prüfung bleibt für echte pending-Zeilen erhalten.
        assertTrue(OfflineRetention.isAutoTransmittable("pending"))
        assertFalse(OfflineRetention.isAutoTransmittable("conflict"))
    }

    @Test
    fun passphraseTauchtNichtInDatenbankUndImExportEnvelopeAuf() {
        val rows = listOf(row("op-1", status = "conflict"), row("op-2", status = "rejected", sequenceNo = 2L))
        val json = ConflictExport.exportJson(rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val store = FakeStore()
        runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 1) }

        val serialized = store.rows.values.joinToString("\n") { it.toString() }
        assertFalse("Passphrase darf nicht in den Datenbankzeilen stehen", serialized.contains(PASSPHRASE))
        assertFalse("Passphrase darf nicht im Export-Envelope stehen", json.contains(PASSPHRASE))
        // Auch Fehlermeldungen enthalten kein Passwort.
        val wrong = "anderes-geheimnis-42".toCharArray()
        val check = ConflictExport.verify(json, wrong)
        assertFalse(check.ok)
        assertFalse(check.error!!.contains(PASSPHRASE))
        assertFalse(check.error!!.contains("anderes-geheimnis-42"))
    }

    @Test
    fun exportDateiEnthaeltNurVerschluesselteInhalteUndKeinKlartextTempFile() {
        val dir = tempFolder.newFolder("export")
        val marker = "GEHEIMNMELDUNG-XYZ-123"
        val rows = listOf(
            row("op-1", status = "conflict").copy(payloadJson = payload("op-1", OLD_DEVICE).replace("check_in", marker))
        )
        val file = SyncQueue.writeEncryptedExport(dir, rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())

        assertEquals("Nur eine Datei", 1, dir.listFiles()!!.size)
        assertTrue("Nur .wwpnfc", file.name.endsWith(".wwpnfc"))
        assertFalse("Keine Klartext-.json", dir.listFiles()!!.any { it.name.endsWith(".json") })
        val content = file.readText()
        assertFalse("Kein Klartext-Payload", content.contains(marker))
        assertFalse("Kein Klartext-payloadJson", content.contains("payloadJson"))
        assertFalse("Kein Klartext-operationId", content.contains("\"operationId\""))
        assertTrue("Chiffrat ist verschlüsselt", ConflictExport.verify(content, PASSPHRASE.toCharArray()).ok)
        assertEquals(1, ConflictExport.parseEntries(content, PASSPHRASE.toCharArray()).size)
        assertFalse("Passphrase nicht in Datei", content.contains(PASSPHRASE))
    }

    @Test
    fun exportDateiBeiWiederholungHatAnderesChiffratBeiGleichenDaten() {
        val dir = tempFolder.newFolder("export2")
        val rows = listOf(row("op-1", status = "conflict"), row("op-2", status = "pending", sequenceNo = 2L))
        val first = SyncQueue.writeEncryptedExport(dir, rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val second = SyncQueue.writeEncryptedExport(dir, rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())

        assertNotEquals(first.readText(), second.readText())
        assertTrue(ConflictExport.verify(first.readText(), PASSPHRASE.toCharArray()).ok)
        assertTrue(ConflictExport.verify(second.readText(), PASSPHRASE.toCharArray()).ok)
        assertEquals(2, ConflictExport.parseEntries(first.readText(), PASSPHRASE.toCharArray()).size)
        assertEquals(2, ConflictExport.parseEntries(second.readText(), PASSPHRASE.toCharArray()).size)
    }

    @Test
    fun importNachNeustartMitNeuerStoreInstanzIstStabil() {
        val rows = listOf(row("op-1", status = "conflict", sequenceNo = 1L), row("op-2", status = "rejected", sequenceNo = 2L))
        val json = ConflictExport.exportJson(rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())

        val firstStore = FakeStore()
        runBlocking { ConflictExport.restore(firstStore, json, PASSPHRASE.toCharArray(), false, NOW + 1) }

        // Simuliert Neustart/Neuinstallation mit denselben persistierten Zeilen.
        val restartedStore = FakeStore(firstStore.allSync())
        val again = runBlocking { ConflictExport.restore(restartedStore, json, PASSPHRASE.toCharArray(), false, NOW + 2) }
        assertEquals(0, again.imported)
        assertEquals(2, again.skippedExisting)
        assertEquals(2, restartedStore.rows.size)
        assertEquals("conflict", restartedStore.getSync("op-1")!!.status)
        assertEquals(NOW + 1, restartedStore.getSync("op-1")!!.restoredAt)
    }

    @Test
    fun abgeschnitteneOderKaputteExportdateiWirdAbgelehnt() {
        val json = ConflictExport.exportJson(listOf(row("op-1"), row("op-2", sequenceNo = 2L)), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())

        val abgeschnitten = json.drop(json.length - 8)
        assertFalse("Abgeschnittes Chiffrat/JSON wird abgelehnt", ConflictExport.verify(abgeschnitten, PASSPHRASE.toCharArray()).ok)
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { ConflictExport.restore(FakeStore(), abgeschnitten, PASSPHRASE.toCharArray(), false, NOW) }
        }

        assertFalse("Leere Datei", ConflictExport.verify("").ok)
        assertFalse("Kein JSON", ConflictExport.verify("kein json").ok)
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { ConflictExport.restore(FakeStore(), "kein json", PASSPHRASE.toCharArray(), false, NOW) }
        }
    }

    @Test
    fun fehlgeschlagenerInsertLaesstDieWarteschlangeUnveraendert() {
        val json = ConflictExport.exportJson(listOf(row("op-1"), row("op-2", sequenceNo = 2L)), NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val store = FailingStore()

        assertThrows(IllegalStateException::class.java) {
            runBlocking { ConflictExport.restore(store, json, PASSPHRASE.toCharArray(), false, NOW + 1) }
        }
        assertTrue("Keine Teilinsertion", store.rows.isEmpty())
    }

    @Test
    fun exportEnthaeltKeineSchluesselmaterialienAlsMetadaten() {
        val rows = listOf(row("op-1", status = "conflict"), row("op-2", status = "pending", sequenceNo = 2L))
        val json = ConflictExport.exportJson(rows, NOW, NEW_DEVICE, PASSPHRASE.toCharArray())
        val manifest = ConflictExport.openManifest(envelopeOf(json), PASSPHRASE.toCharArray())

        val manifestKeys = JSONObject(manifest.toString()).keys().asSequence().toList()
        assertFalse(manifestKeys.any { it.equals("key", ignoreCase = true) || it.contains("privateKey", ignoreCase = true) || it.contains("keystore", ignoreCase = true) })
        val entries = manifest.getJSONArray("entries")
        for (i in 0 until entries.length()) {
            val entryKeys = entries.getJSONObject(i).keys().asSequence().toList()
            assertFalse("Schlüsselmaterial in Eintrag $i", entryKeys.any {
                it.equals("key", ignoreCase = true) || it.contains("privateKey", ignoreCase = true) || it.contains("keystore", ignoreCase = true)
            })
        }
        // Kein Keystore-/Privat-Schlüssel-Text im Chiffrat-Container.
        assertFalse(json.contains("BEGIN PRIVATE KEY"))
        assertFalse(json.contains("keystore"))
    }
}