package com.wachtwerk.timetracking.api

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Abbare HTTP-Transport für OkHttp-Calls.
 *
 * Der Call wird mit `enqueue` ausgeführt. Bei Coroutine-Cancellation wird
 * der laufende OkHttp-Call mit `Call.cancel()` abgebrochen, damit kein
 * Netzwerkthread und keine Verbindung ungenutzt offen bleibt.
 *
 * Timeouts werden im [OkHttpClient] konfiguriert; dieser Transport setzt
 * keine künstlichen Verzögerungen.
 */
class HttpTransport(private val client: OkHttpClient) {

    suspend fun execute(request: Request): Response = withContext(Dispatchers.IO) {
        suspendCancellableCoroutine<Response> { continuation ->
            val call = client.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onResponse(call: Call, response: Response) {
                    if (continuation.isActive) {
                        continuation.resume(response)
                    } else {
                        response.close()
                    }
                }

                override fun onFailure(call: Call, e: IOException) {
                    if (continuation.isActive) {
                        continuation.resumeWithException(e)
                    }
                }
            })
        }
    }
}