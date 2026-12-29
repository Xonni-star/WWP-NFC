package com.wachtwerk.timetracking.offline

import android.content.Context
import com.wachtwerk.timetracking.api.TimeTrackingApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * Separater Uploadpfad für bereits erzeugte lokale Operationen (P1.1).
 *
 * Wichtig: Dieser Transport verwendet ausschließlich die bereits registrierte
 * Geräteidentität (Keystore/ECDSA, Challenge/Nonce) und sendet ausschließlich
 * die als Quarantäne markierten Datensätze. Er führt niemals die normale
 * Buchungsverarbeitung aus und kann keine Arbeitszeit oder normale Receipt
 * erzeugen.
 *
 * Die Implementierung darf die Records nicht verändern oder umbenennen; die
 * Validierung erfolgt im [QuarantineSyncEngine] nach der Antwort.
 */
interface QuarantineBatchTransport {
    /**
     * Lädt einen Batch von bereits persistierten Operationen in die
     * serverseitige Quarantäne und liefert die Receipts.
     *
     * @throws TimeTrackingApi.ApiException bei HTTP-Fehlern (401/403/400/413 ...)
     * @throws java.io.IOException bei Netzwerk-/Timeout-Fehlern (auch nach
     *         möglichem Server-Commit - der Aufrufer muss retry-fähig sein).
     */
    suspend fun upload(records: JSONArray): JSONObject
}

/** Produktions-Transport mit dem angemeldeten Android-Keystore-Schlüssel. */
class DefaultQuarantineBatchTransport(private val context: Context) : QuarantineBatchTransport {
    private val api = TimeTrackingApi(context)

    override suspend fun upload(records: JSONArray): JSONObject =
        withContext(Dispatchers.IO) { api.uploadQuarantineBatch(records) }
}