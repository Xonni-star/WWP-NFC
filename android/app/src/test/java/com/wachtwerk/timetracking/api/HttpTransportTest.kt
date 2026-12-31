package com.wachtwerk.timetracking.api

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.concurrent.TimeUnit

class HttpTransportTest {

    @Test
    fun hangender_server_wird_per_readtimeout_beendet() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(
                MockResponse()
                    .setBodyDelay(2, TimeUnit.SECONDS)
                    .setBody("{}")
            )
            val client = OkHttpClient.Builder()
                .readTimeout(500, TimeUnit.MILLISECONDS)
                .build()
            val transport = HttpTransport(client)
            val request = Request.Builder().url(server.url("/api/slow")).build()

            val start = System.currentTimeMillis()
            val error = org.junit.Assert.assertThrows(IOException::class.java) {
                runBlocking {
                    val response = transport.execute(request)
                    response.use { it.body?.string() }
                }
            }
            val elapsed = System.currentTimeMillis() - start

            assertTrue("Erwartet ReadTimeout, war: $error", error is IOException)
            assertTrue("Timeout war zu lange: ${elapsed}ms", elapsed < 2_000)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun coroutine_abbrechnung_bricht_okhttp_request_ab() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(
                MockResponse()
                    .setHeadersDelay(5, TimeUnit.SECONDS)
                    .setBody("{}")
            )
            val client = OkHttpClient.Builder()
                .readTimeout(10, TimeUnit.SECONDS)
                .build()
            val transport = HttpTransport(client)
            val request = Request.Builder().url(server.url("/api/slow")).build()

            val job = launch { transport.execute(request) }
            delay(300)

            val start = System.currentTimeMillis()
            job.cancel()
            job.join()
            val elapsed = System.currentTimeMillis() - start

            assertTrue("Coroutine sollte abgebrochen sein", job.isCancelled)
            assertTrue("Abbruch brauchte zu lange: ${elapsed}ms", elapsed < 3_000)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun serverfehler_wird_als_antwort_zugeleitet() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(
                MockResponse()
                    .setResponseCode(500)
                    .setBody("{\"code\":\"server_error\"}")
            )
            val client = OkHttpClient.Builder().build()
            val transport = HttpTransport(client)
            val request = Request.Builder().url(server.url("/api/error")).build()

            val response = transport.execute(request)
            try {
                assertEquals(500, response.code)
                assertEquals("{\"code\":\"server_error\"}", response.body?.string())
            } finally {
                response.close()
            }
        } finally {
            server.shutdown()
        }
    }
}