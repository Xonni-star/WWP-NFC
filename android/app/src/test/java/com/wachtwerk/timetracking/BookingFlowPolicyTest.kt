package com.wachtwerk.timetracking

import com.wachtwerk.timetracking.api.TimeTrackingApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.CancellationException
import javax.net.ssl.SSLException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

/**
 * Regressionstests für P1-01: Die reine Entscheidungslogik darf einen
 * Offline-Fallback nur bei tatsächlich transienten Netzwerk-/Serverfehlern
 * und nur für Standard-Ausweise anbieten. Sichere Ausweise, 401/403,
 * unbekannte Ausweise, Abbrüche und Geschäftsfehler führen nie dazu.
 */
class BookingFlowPolicyTest {

    private fun apiError(status: Int, code: String = "error") =
        TimeTrackingApi.ApiException(status, code, "HTTP $status")

    @Test
    fun payloadEnthieltDieGewählteAktionFürAlleVierAktionen() {
        val actions = listOf("check_in", "check_out", "break_start", "break_end")
        actions.forEach { action ->
            val payload = BookingFlowPolicy.buildBookingPayload(
                operationId = "op-$action",
                sequenceNo = 1_700_000_000_000L,
                deviceId = "device-1",
                tagId = "tag-1",
                clientTime = "2026-12-31T08:00:00Z",
                requestedAction = action
            )
            assertEquals("operationId", "op-$action", payload.getString("operationId"))
            assertEquals("sequenceNo", 1_700_000_000_000L, payload.getLong("sequenceNo"))
            assertEquals("deviceId", "device-1", payload.getString("deviceId"))
            assertEquals("tagId", "tag-1", payload.getString("tagId"))
            assertEquals("clientTime", "2026-12-31T08:00:00Z", payload.getString("clientTime"))
            assertEquals("requestedAction", action, payload.getString("requestedAction"))
        }
    }

    @Test
    fun transienteNetzwerkFehlerSindOfflineKandidat() {
        val transientErrors = listOf(
            UnknownHostException("DNS"),
            SocketTimeoutException("timeout"),
            IOException("Verbindung"),
            apiError(500, "server_error"),
            apiError(502, "bad_gateway"),
            apiError(503, "unavailable"),
            apiError(504, "timeout"),
            apiError(408, "timeout"),
            apiError(429, "rate_limited")
        )
        transientErrors.forEach { error ->
            assertEquals(
                "Transienter Fehler ${error.javaClass.simpleName} muss Offline-Bestätigung erfordern",
                BookingFlowPolicy.OfflineFallback.CONFIRM,
                BookingFlowPolicy.offlineFallback(error, "standard")
            )
        }
    }

    @Test
    fun timeoutIstOfflineKandidat() = runBlocking {
        val error = runCatching { withTimeout(1) { delay(1_000) } }.exceptionOrNull()!!
        assertTrue(error is TimeoutCancellationException)
        assertEquals(
            BookingFlowPolicy.OfflineFallback.CONFIRM,
            BookingFlowPolicy.offlineFallback(error, "standard")
        )
    }

    @Test
    fun unzulässigeFehlerFuehrenNieZumOfflineFallback() {
        val blockedErrors = listOf(
            apiError(401, "device_revoked"),
            apiError(403, "device_blocked"),
            apiError(404, "tag_not_found"),
            apiError(409, "requested_action_not_allowed"),
            apiError(422, "no_shift_assignment"),
            SSLException("TLS"),
            IllegalArgumentException("Ungültige Eingabe"),
            CancellationException("Activity abgebrochen")
        )
        blockedErrors.forEach { error ->
            assertEquals(
                "Nicht transienter Fehler ${error.javaClass.simpleName} darf nicht offline speichern",
                BookingFlowPolicy.OfflineFallback.NONE,
                BookingFlowPolicy.offlineFallback(error, "standard")
            )
        }
    }

    @Test
    fun sichererAusweisErhaeltNiemalsEinUnsichererOfflineFallback() {
        val errors = listOf(
            UnknownHostException("DNS"),
            SocketTimeoutException("timeout"),
            apiError(500, "server_error"),
            apiError(429, "rate_limited")
        )
        errors.forEach { error ->
            assertEquals(
                "Sicherer Ausweis darf nie offline fallbacken",
                BookingFlowPolicy.OfflineFallback.NONE,
                BookingFlowPolicy.offlineFallback(error, "secure")
            )
        }
        assertEquals(
            "Unbekannter Tag-Typ darf nicht als Standard gelten",
            BookingFlowPolicy.OfflineFallback.NONE,
            BookingFlowPolicy.offlineFallback(IOException("netz"), null)
        )
    }

    @Test
    fun payloadEnthältKeineZusätzlicheAktion() {
        val payload = BookingFlowPolicy.buildBookingPayload(
            operationId = "op-1",
            sequenceNo = 1L,
            deviceId = "device-1",
            tagId = "tag-1",
            clientTime = "2026-12-31T08:00:00Z",
            requestedAction = "break_start"
        )
        assertFalse(payload.has("requestedActions"))
        assertFalse(payload.has("eventType"))
        assertEquals("break_start", payload.getString("requestedAction"))
    }
}