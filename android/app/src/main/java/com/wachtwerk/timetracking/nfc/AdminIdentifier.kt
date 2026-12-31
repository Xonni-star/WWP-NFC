package com.wachtwerk.timetracking.nfc

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject

/**
 * Asynchrone Administratorerkennung für NFC-Ausweise.
 *
 * Der Netzwerkaufruf läuft auf [Dispatchers.IO] und ist durch [timeoutMs]
 * begrenzt. Ein Timeout oder ein Netzwerkfehler wird bewusst als
 * [AdminIdentification.Unknown] gemeldet: Der Aufrufer darf dann nicht als
 * Mitarbeiter fortfahren und nichts buchen.
 *
 * Die Klasse ist bewusst ohne Android-Abhängigkeit, damit sie in JVM-Tests
 * mit einem Fake-Gateway ausgeführt werden kann.
 */
class AdminIdentifier(
    private val identifyTag: suspend (String) -> JSONObject,
    private val timeoutMs: Long = 8_000L,
) {
    suspend fun identify(tagId: String): AdminIdentification {
        if (timeoutMs <= 0L) {
            throw IllegalArgumentException("timeoutMs muss positiv sein")
        }
        return try {
            val isAdmin = withTimeout(timeoutMs) {
                withContext(Dispatchers.IO) {
                    val response = identifyTag(tagId)
                    val value = response.opt("isAdmin")
                    if (value !is Boolean) {
                        throw IllegalStateException(
                            "Administratorerkennung: Antwort enthält kein gültiges isAdmin"
                        )
                    }
                    value
                }
            }
            if (isAdmin) AdminIdentification.Admin else AdminIdentification.Employee
        } catch (e: TimeoutCancellationException) {
            AdminIdentification.Unknown("Zeitüberschreitung bei der Administratorerkennung")
        } catch (e: CancellationException) {
            // Activity/Coroutine-Abbruch ist kein Fachfehler: weiterwerfen,
            // damit der Aufrufer die Sperre in finally freigibt.
            throw e
        } catch (e: Exception) {
            AdminIdentification.Unknown(e.message ?: "Administratorerkennung fehlgeschlagen")
        }
    }
}

sealed interface AdminIdentification {
    /** Ausweis ist eine Administratorenkarte: PIN-Dialog erforderlich. */
    data object Admin : AdminIdentification

    /** Ausweis ist keine Administratorenkarte: normale Buchungslogik. */
    data object Employee : AdminIdentification

    /**
     * Erkennung nicht bestätigt (Timeout/Netzwerk/fehlerhafte Antwort).
     * Darf nicht als Mitarbeiter behandelt werden.
     */
    data class Unknown(val message: String) : AdminIdentification
}

/** Aktion nach der Administratorerkennung, wenn keine Buchungsart vorausgewählt ist. */
sealed interface AdminScanAction {
    /** Administrator: bestehender PIN-Dialog für die Verwaltung. */
    data object ShowAdminPinDialog : AdminScanAction

    /** Mitarbeiter: bisherige Buchungslogik fortsetzen. */
    data object ContinueBooking : AdminScanAction

    /** Erkennung nicht bestätigt: weder Dialog noch Buchung. */
    data object ShowUnknown : AdminScanAction
}

internal fun adminScanAction(result: AdminIdentification): AdminScanAction = when (result) {
    AdminIdentification.Admin -> AdminScanAction.ShowAdminPinDialog
    AdminIdentification.Employee -> AdminScanAction.ContinueBooking
    is AdminIdentification.Unknown -> AdminScanAction.ShowUnknown
}