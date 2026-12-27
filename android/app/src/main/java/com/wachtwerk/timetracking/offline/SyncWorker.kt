package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters

/**
 * Hintergrund-Synchronisierung der Offline-Warteschlange.
 *
 * Die eigentliche Ablauflogik liegt in [OfflineSyncEngine] (unit-testbar ohne
 * Android/Room). WICHTIG (P1): Es gibt KEINE automatische oder zeitbasierte
 * Löschung von Konflikten oder abgelehnten Buchungen mehr - nur bestätigte
 * Buchungen mit Serverreceipt verlassen die Warteschlange.
 */
class SyncWorker(
    appContext: Context,
    params: WorkerParameters,
    private val transport: SyncBatchTransport
) : CoroutineWorker(appContext, params) {

    /**
     * Produktionskonstruktor: unveränderter Pfad mit [DefaultSyncBatchTransport]
     * ([com.wachtwerk.timetracking.api.TimeTrackingApi]). WorkManager instanziiert
     * über diese Signatur.
     */
    constructor(appContext: Context, params: WorkerParameters) :
        this(appContext, params, DefaultSyncBatchTransport(appContext))

    override suspend fun doWork(): Result {
        val dao = OfflineDatabase.get(applicationContext).pendingOperations()
        val engine = OfflineSyncEngine(RoomQueueStore(dao))
        val outcome = engine.runOnce(
            transport = transport,
            now = System.currentTimeMillis(),
            onLastError = { message -> SyncQueue.recordLastError(message) }
        )
        return when {
            outcome.failed -> Result.failure()
            outcome.retryRequested -> Result.retry()
            else -> Result.success()
        }
    }
}
