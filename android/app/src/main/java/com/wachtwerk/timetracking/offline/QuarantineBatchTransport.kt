package com.wachtwerk.timetracking.offline

import android.content.Context
import com.wachtwerk.timetracking.api.TimeTrackingApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** Separate path for storing already-created local operations in server quarantine. */
interface QuarantineBatchTransport {
    suspend fun upload(records: JSONArray): JSONObject
}

/** Production transport reuses the already enrolled Android Keystore ECDSA identity. */
class DefaultQuarantineBatchTransport(private val context: Context) : QuarantineBatchTransport {
    private val api = TimeTrackingApi(context)

    override suspend fun upload(records: JSONArray): JSONObject =
        withContext(Dispatchers.IO) { api.uploadQuarantineBatch(records) }
}
