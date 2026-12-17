package com.wachtwerk.timetracking.api

import android.content.Context
import com.wachtwerk.timetracking.auth.AuthSession
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject

class TimeTrackingApi(context: Context) {
    private val auth = AuthSession(context)
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder().build()

    fun terminalStatus(): JSONObject {
        val response = terminalMutation("GET", "/api/time-tracking/terminal/status", null)
        val json = JSONObject(response.body?.string().orEmpty().ifBlank { "{}" })
        if (!response.isSuccessful) throw ApiException(response.code, json.optString("error"))
        return json
    }

    fun resolveTag(tagId: String): JSONObject {
        val body = JSONObject()
            .put("tagId", tagId)
            .toString()
            .toRequestBody(jsonMediaType)
        val response = terminalMutation("POST", "/api/time-tracking/terminal/resolve", body)
        val json = JSONObject(response.body?.string().orEmpty().ifBlank { "{}" })
        if (!response.isSuccessful) throw ApiException(response.code, json.optString("error"))
        return json
    }

    fun terminalChallenge(tagId: String): JSONObject {
        val body = JSONObject()
            .put("tagId", tagId)
            .toString()
            .toRequestBody(jsonMediaType)
        val response = terminalMutation("POST", "/api/time-tracking/terminal/nfc/challenge", body)
        val json = JSONObject(response.body?.string().orEmpty().ifBlank { "{}" })
        if (!response.isSuccessful) throw ApiException(response.code, json.optString("error"))
        return json
    }

    fun submitTerminalEvent(payload: JSONObject): JSONObject {
        val response = terminalMutation(
            "POST",
            "/api/time-tracking/terminal/events/book",
            payload.toString().toRequestBody(jsonMediaType)
        )
        val json = JSONObject(response.body?.string().orEmpty().ifBlank { "{}" })
        if (!response.isSuccessful) throw ApiException(response.code, json.optString("error"))
        return json
    }

    fun syncTerminalBatch(operations: JSONArray): JSONObject {
        val body = JSONObject().put("operations", operations).toString().toRequestBody(jsonMediaType)
        val response = terminalMutation("POST", "/api/time-tracking/terminal/sync/batch", body)
        val json = JSONObject(response.body?.string().orEmpty().ifBlank { "{}" })
        if (!response.isSuccessful) throw ApiException(response.code, json.optString("error"))
        return json
    }

    private fun terminalMutation(method: String, path: String, body: okhttp3.RequestBody?): Response {
        val builder = Request.Builder()
            .url(auth.serverUrl() + path)
        val deviceId = auth.deviceId()
        val deviceToken = auth.deviceToken()
        if (deviceId.isNotBlank()) builder.header("X-Device-Id", deviceId)
        if (deviceToken.isNotBlank()) builder.header("X-Device-Token", deviceToken)
        val request = if (method == "POST") builder.post(body ?: "{}".toRequestBody(jsonMediaType)).build() else builder.get().build()
        return client.newCall(request).execute()
    }

    class ApiException(val httpStatus: Int, message: String) : Exception(message)
}
