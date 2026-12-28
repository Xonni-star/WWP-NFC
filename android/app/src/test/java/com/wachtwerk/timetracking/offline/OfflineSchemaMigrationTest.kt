package com.wachtwerk.timetracking.offline

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.sql.Connection
import java.sql.DriverManager

/**
 * Test 15 (P1): Migration einer bestehenden Room-Datenbank (Schema 3 -> 4).
 *
 * Führt die EXAKTEN SQL-Anweisungen aus [OfflineDatabase.MIGRATION_3_4_SQL]
 * (dieselbe Liste nutzt die Room-Migration) gegen eine echte SQLite-Datei aus
 * und prüft, dass alle vorhandenen Datensätze unverändert erhalten bleiben und
 * die neuen Spalten leer (NULL) sind. Zusätzlich: vollständige Kette 1 -> 4.
 */
class OfflineSchemaMigrationTest {

    private val v1Schema = """
        CREATE TABLE pending_operations (
            operationId TEXT NOT NULL PRIMARY KEY,
            payloadJson TEXT NOT NULL,
            status TEXT NOT NULL,
            createdAt INTEGER NOT NULL,
            lastAttemptAt INTEGER,
            errorCode TEXT
        )
    """.trimIndent()

    private val v3Schema = """
        CREATE TABLE pending_operations (
            operationId TEXT NOT NULL PRIMARY KEY,
            payloadJson TEXT NOT NULL,
            status TEXT NOT NULL,
            createdAt INTEGER NOT NULL,
            lastAttemptAt INTEGER,
            errorCode TEXT,
            deviceStatus TEXT NOT NULL DEFAULT 'pending',
            serverStatus TEXT NOT NULL DEFAULT 'not_confirmed',
            receiptId TEXT,
            sequenceNo INTEGER NOT NULL DEFAULT 0,
            serverResponse TEXT
        )
    """.trimIndent()

    private fun open(): Connection = DriverManager.getConnection("jdbc:sqlite::memory:")

    private fun seedV3(db: Connection) {
        db.createStatement().use { it.execute(v3Schema) }
        val sql = "INSERT INTO pending_operations (operationId, payloadJson, status, createdAt, lastAttemptAt, errorCode, deviceStatus, serverStatus, receiptId, sequenceNo, serverResponse) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
        db.prepareStatement(sql).use { st ->
            st.setString(1, "op-konflikt"); st.setString(2, """{"operationId":"op-konflikt","action":"check_in"}""")
            st.setString(3, "conflict"); st.setLong(4, 1000L); st.setLong(5, 1500L); st.setString(6, "device_not_authorized")
            st.setString(7, "device_bound"); st.setString(8, "device_rejected"); st.setNull(9, java.sql.Types.VARCHAR)
            st.setLong(10, 7L); st.setString(11, """{"error":"device_blocked"}"""); st.executeUpdate()
            st.setString(1, "op-abgelehnt"); st.setString(2, """{"operationId":"op-abgelehnt","action":"check_out"}""")
            st.setString(3, "rejected"); st.setLong(4, 2000L); st.setLong(5, 2500L); st.setString(6, "shift_window")
            st.setString(7, "device_bound"); st.setString(8, "not_confirmed"); st.setNull(9, java.sql.Types.VARCHAR)
            st.setLong(10, 8L); st.setString(11, "Ausserhalb der Schicht"); st.executeUpdate()
            st.setString(1, "op-offen"); st.setString(2, """{"operationId":"op-offen","action":"check_in"}""")
            st.setString(3, "pending"); st.setLong(4, 3000L); st.setNull(5, java.sql.Types.BIGINT); st.setNull(6, java.sql.Types.VARCHAR)
            st.setString(7, "device_bound"); st.setString(8, "not_confirmed"); st.setNull(9, java.sql.Types.VARCHAR)
            st.setLong(10, 9L); st.setNull(11, java.sql.Types.VARCHAR); st.executeUpdate()
        }
    }

    @Test
    fun migration3To4PreservesEveryRowAndAddsDurableConflictColumns() {
        val db = open()
        db.use {
            seedV3(it)
            OfflineDatabase.MIGRATION_3_4_SQL.forEach { sql -> it.createStatement().use { st -> st.execute(sql) } }

            val columns = mutableSetOf<String>()
            it.createStatement().use { st ->
                st.executeQuery("PRAGMA table_info(pending_operations)").use { rs ->
                    while (rs.next()) columns += rs.getString("name")
                }
            }
            for (expected in listOf("deviceId", "conflictReason", "resolvedAt", "resolvedBy", "resolutionNote")) {
                assertTrue("neue Spalte $expected fehlt", expected in columns)
            }
            assertTrue("alte Spalten erhalten", columns.containsAll(listOf("operationId", "payloadJson", "status", "createdAt", "lastAttemptAt", "errorCode", "deviceStatus", "serverStatus", "receiptId", "sequenceNo", "serverResponse")))

            it.createStatement().use { st ->
                st.executeQuery("SELECT operationId, payloadJson, status, createdAt, lastAttemptAt, errorCode, deviceStatus, serverStatus, receiptId, sequenceNo, serverResponse, deviceId, conflictReason, resolvedAt, resolvedBy, resolutionNote FROM pending_operations ORDER BY sequenceNo").use { rs ->
                    val ids = mutableListOf<String>()
                    while (rs.next()) {
                        ids += rs.getString("operationId")
                        when (rs.getString("operationId")) {
                            "op-konflikt" -> {
                                assertEquals("""{"operationId":"op-konflikt","action":"check_in"}""", rs.getString("payloadJson"))
                                assertEquals("conflict", rs.getString("status"))
                                assertEquals(1000L, rs.getLong("createdAt"))
                                assertEquals(1500L, rs.getLong("lastAttemptAt"))
                                assertEquals("device_not_authorized", rs.getString("errorCode"))
                                assertEquals("device_rejected", rs.getString("serverStatus"))
                                assertEquals(7L, rs.getLong("sequenceNo"))
                                assertEquals("""{"error":"device_blocked"}""", rs.getString("serverResponse"))
                            }
                            "op-abgelehnt" -> {
                                assertEquals("rejected", rs.getString("status"))
                                assertEquals("shift_window", rs.getString("errorCode"))
                                assertEquals("Ausserhalb der Schicht", rs.getString("serverResponse"))
                                assertEquals(8L, rs.getLong("sequenceNo"))
                            }
                            "op-offen" -> {
                                assertEquals("pending", rs.getString("status"))
                                assertTrue(rs.getObject("lastAttemptAt") == null)
                                assertEquals(9L, rs.getLong("sequenceNo"))
                            }
                        }
                        assertNull("deviceId nach Migration leer", rs.getObject("deviceId"))
                        assertNull("conflictReason nach Migration leer", rs.getObject("conflictReason"))
                        assertNull(rs.getObject("resolvedAt"))
                        assertNull(rs.getObject("resolvedBy"))
                        assertNull(rs.getObject("resolutionNote"))
                    }
                    assertEquals(listOf("op-konflikt", "op-abgelehnt", "op-offen"), ids)
                }
            }
            // Neue Spalten sind beschreibbar (Konfliktgrund, Pruefvermerk).
            it.createStatement().use { st ->
                st.executeUpdate("UPDATE pending_operations SET conflictReason = 'device_blocked', deviceId = 'dev-1' WHERE operationId = 'op-konflikt'")
                st.executeQuery("SELECT conflictReason, deviceId FROM pending_operations WHERE operationId = 'op-konflikt'").use { rs ->
                    assertTrue(rs.next())
                    assertEquals("device_blocked", rs.getString("conflictReason"))
                    assertEquals("dev-1", rs.getString("deviceId"))
                }
            }
            // Anzahl unveraendert (nichts geloescht/geduppelt).
            it.createStatement().use { st ->
                st.executeQuery("SELECT COUNT(*) FROM pending_operations").use { rs ->
                    assertTrue(rs.next()); assertEquals(3, rs.getInt(1))
                }
            }
        }
    }

    @Test
    fun migration4To5PreservesEveryRowAndAddsQuarantineColumns() {
        val db = open()
        db.use {
            seedV3(it)
            OfflineDatabase.MIGRATION_3_4_SQL.forEach { sql -> it.createStatement().use { st -> st.execute(sql) } }
            it.createStatement().use { st ->
                st.executeUpdate("UPDATE pending_operations SET deviceId='dev-1', conflictReason='device_blocked' WHERE operationId='op-konflikt'")
            }
            OfflineDatabase.MIGRATION_4_5_SQL.forEach { sql -> it.createStatement().use { st -> st.execute(sql) } }

            val columns = mutableSetOf<String>()
            it.createStatement().use { st ->
                st.executeQuery("PRAGMA table_info(pending_operations)").use { rs ->
                    while (rs.next()) columns += rs.getString("name")
                }
            }
            for (expected in listOf("originalStatus", "restoredAt", "quarantineReceiptJson", "backupStatus", "quarantineLastAttemptAt", "quarantineErrorCode")) {
                assertTrue("neue Spalte $expected fehlt", expected in columns)
            }
            it.createStatement().use { st ->
                st.executeQuery("SELECT COUNT(*), SUM(CASE WHEN operationId='op-konflikt' AND conflictReason='device_blocked' AND deviceId='dev-1' THEN 1 ELSE 0 END) FROM pending_operations").use { rs ->
                    assertTrue(rs.next())
                    assertEquals(3, rs.getInt(1))
                    assertEquals(1, rs.getInt(2))
                }
                st.executeQuery("SELECT backupStatus, quarantineReceiptJson, restoredAt FROM pending_operations WHERE operationId='op-offen'").use { rs ->
                    assertTrue(rs.next())
                    assertEquals("not_backed_up", rs.getString("backupStatus"))
                    assertNull(rs.getObject("quarantineReceiptJson"))
                    assertNull(rs.getObject("restoredAt"))
                }
            }
        }
    }

    @Test
    fun fullMigrationChain1To4PreservesRows() {
        val db = open()
        db.use {
            it.createStatement().use { st -> st.execute(v1Schema) }
            val insert = "INSERT INTO pending_operations (operationId, payloadJson, status, createdAt) VALUES (?,?,?,?)"
            it.prepareStatement(insert).use { st ->
                st.setString(1, "op-alt-1"); st.setString(2, """{"operationId":"op-alt-1"}"""); st.setString(3, "pending"); st.setLong(4, 500L); st.executeUpdate()
                st.setString(1, "op-alt-2"); st.setString(2, """{"operationId":"op-alt-2"}"""); st.setString(3, "confirmed"); st.setLong(4, 600L); st.executeUpdate()
            }
            (OfflineDatabase.MIGRATION_1_2_SQL + OfflineDatabase.MIGRATION_2_3_SQL + OfflineDatabase.MIGRATION_3_4_SQL)
                .forEach { sql -> it.createStatement().use { st -> st.execute(sql) } }
            it.createStatement().use { st ->
                st.executeQuery("SELECT operationId, payloadJson, status, createdAt, deviceStatus, serverStatus, sequenceNo, deviceId FROM pending_operations ORDER BY createdAt").use { rs ->
                    assertTrue(rs.next())
                    assertEquals("op-alt-1", rs.getString("operationId"))
                    assertEquals("pending", rs.getString("status"))
                    assertEquals(500L, rs.getLong("createdAt"))
                    assertEquals("pending", rs.getString("deviceStatus"))
                    assertEquals("not_confirmed", rs.getString("serverStatus"))
                    assertEquals(0L, rs.getLong("sequenceNo"))
                    assertNull(rs.getObject("deviceId"))
                    assertTrue(rs.next())
                    assertEquals("op-alt-2", rs.getString("operationId"))
                    assertEquals("confirmed", rs.getString("status"))
                    assertTrue(!rs.next())
                }
            }
        }
    }

    @Test
    fun migration5To6AddsServerConfirmationMetadataWithoutChangingStatus() {
        val db = open()
        db.use {
            seedV3(it)
            (OfflineDatabase.MIGRATION_3_4_SQL + OfflineDatabase.MIGRATION_4_5_SQL).forEach { sql ->
                it.createStatement().use { st -> st.execute(sql) }
            }
            it.createStatement().use { st ->
                st.executeUpdate("UPDATE pending_operations SET status='pending', serverStatus='not_confirmed', receiptId=NULL WHERE operationId='op-offen'")
            }
            OfflineDatabase.MIGRATION_5_6_SQL.forEach { sql -> it.createStatement().use { st -> st.execute(sql) } }
            it.createStatement().use { st ->
                st.executeQuery("SELECT status, serverStatus, receiptId, serverConfirmedEventId, serverConfirmedAt FROM pending_operations WHERE operationId='op-offen'").use { rs ->
                    assertTrue(rs.next())
                    assertEquals("pending", rs.getString("status"))
                    assertEquals("not_confirmed", rs.getString("serverStatus"))
                    assertNull(rs.getObject("receiptId"))
                    assertNull(rs.getObject("serverConfirmedEventId"))
                    assertNull(rs.getObject("serverConfirmedAt"))
                }
                st.executeQuery("SELECT COUNT(*) FROM pending_operations").use { rs ->
                    assertTrue(rs.next()); assertEquals(3, rs.getInt(1))
                }
            }
        }
    }

    @Test
    fun fullMigrationChain1To6PreservesRows() {
        val db = open()
        db.use {
            it.createStatement().use { st -> st.execute(v1Schema) }
            val insert = "INSERT INTO pending_operations (operationId, payloadJson, status, createdAt) VALUES (?,?,?,?)"
            it.prepareStatement(insert).use { st ->
                st.setString(1, "op-alt-1"); st.setString(2, """{"operationId":"op-alt-1"}"""); st.setString(3, "pending"); st.setLong(4, 500L); st.executeUpdate()
            }
            (OfflineDatabase.MIGRATION_1_2_SQL + OfflineDatabase.MIGRATION_2_3_SQL + OfflineDatabase.MIGRATION_3_4_SQL + OfflineDatabase.MIGRATION_4_5_SQL + OfflineDatabase.MIGRATION_5_6_SQL)
                .forEach { sql -> it.createStatement().use { st -> st.execute(sql) } }
            it.createStatement().use { st ->
                st.executeQuery("SELECT operationId,status,backupStatus,quarantineReceiptJson,serverConfirmedEventId,serverConfirmedAt FROM pending_operations WHERE operationId='op-alt-1'").use { rs ->
                    assertTrue(rs.next())
                    assertEquals("op-alt-1", rs.getString("operationId"))
                    assertEquals("pending", rs.getString("status"))
                    assertEquals("not_backed_up", rs.getString("backupStatus"))
                    assertNull(rs.getObject("quarantineReceiptJson"))
                    assertNull(rs.getObject("serverConfirmedEventId"))
                    assertNull(rs.getObject("serverConfirmedAt"))
                }
            }
        }
    }
}
