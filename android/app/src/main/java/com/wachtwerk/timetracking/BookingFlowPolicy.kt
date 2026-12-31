package com.wachtwerk.timetracking

import com.wachtwerk.timetracking.api.TimeTrackingApi
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.CancellationException
import javax.net.ssl.SSLException
import kotlinx.coroutines.TimeoutCancellationException

/**
 * Reine Entscheidungslogik des Buchungsflusses, ohne Android-UI.
 *
 * P1-Regeln:
 * - Ein NFC-Scan bucht nie automatisch. Die Bestätigung bleibt eine separate
 *   Nutzerentscheidung.
 * - Ein Offline-Fallback ist nur bei einem tatsächlich vorübergehenden
 *   Netzwerk-/Serverfehler und nur für Standard-Ausweise möglich.
 * - Sichere Ausweise, 401/403, unbekannte Ausweise, ungültige Zuordnungen,
 *   Abbrüche und nicht transiente Fehler führen nie in die Offline-Warteschlange.
 */
object BookingFlowPolicy {
    enum class OfflineFallback { NONE, CONFIRM }

    /**
     * Baut den Buchungspayload mit der ausdrücklich gewählten Aktion.
     * Die Aktion wird bereits hier gespeichert und muss später beim
     * Offline-Sync unverändert an den Server gehen.
     */
    fun buildBookingPayload(
        operationId: String,
        sequenceNo: Long,
        deviceId: String,
        tagId: String,
        clientTime: String,
        requestedAction: String
    ): JSONObject = JSONObject()
        .put("operationId", operationId)
        .put("sequenceNo", sequenceNo)
        .put("deviceId", deviceId)
        .put("tagId", tagId)
        .put("clientTime", clientTime)
        .put("requestedAction", requestedAction)

    /**
     * true nur für tatsächlich vorübergehende Netzwerk-/Serverfehler.
     * Abbrüche, SSL-Fehler, 401/403, unbekannte Ausweise und Geschäftsfehler
     * sind keine Offline-Kandidaten.
     */
    fun isTransientFailure(error: Throwable): Boolean {
        // Der 15-Sekunden-Timeout von withTimeout ist ein Netzwerkzeitlimit.
        if (error is TimeoutCancellationException) return true
        // Eigener Coroutine-/Activity-Abbruch ist kein Offline-Fallback.
        if (error is CancellationException) return false
        // TLS-/Zertifikatsfehler sind keine vorübergehende Verfügbarkeit.
        if (error is SSLException) return false
        val api = error as? TimeTrackingApi.ApiException
        if (api != null) {
            return api.httpStatus == 408 || api.httpStatus == 429 || api.httpStatus >= 500
        }
        return error is IOException
    }

    /** true nur für Standard-Ausweise bei transientem Fehler; sonst NONE. */
    fun offlineFallback(error: Throwable, tagType: String?): OfflineFallback =
        if (tagType == "standard" && isTransientFailure(error)) OfflineFallback.CONFIRM else OfflineFallback.NONE
}