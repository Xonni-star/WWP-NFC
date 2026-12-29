package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.wachtwerk.timetracking.auth.AuthSession

/**
 * Hintergrund-Synchronisierung der Offline-Warteschlange.
 *
 * Die eigentliche Ablauflogik liegt in [OfflineSyncEngine] (unit-testbar ohne
 * Android/Room). WICHTIG (P1): Es gibt KEINE automatische oder zeitbasierte
 * Löschung von Konflikten oder abgelehnten Buchungen mehr - nur bestätigte
 * Buchungen mit Serverreceipt verlassen die Warteschlange.
 *
 * P1.1: Zusätzlich läuft [QuarantineSyncEngine] über den SEPARATEN Uploadpfad.
 * Dieser pflegt ausschließlich bereits persistierte Operationen in der
 * Server-Quarantäne und kann keine normale Buchung, keinen normalen Receipt
 * und keine Arbeitszeit erzeugen.
 */
class SyncWorker(
    appContext: Context,
    params: WorkerParameters,
    private val transport: SyncBatchTransport,
    private val quarantineTransport: QuarantineBatchTransport?
) : CoroutineWorker(appContext, params) {

    /**
     * Produktionskonstruktor: unveränderter Pfad mit [DefaultSyncBatchTransport]
     * ([com.wachtwerk.timetracking.api.TimeTrackingApi]) und dem separaten
     * Quarantäne-Transport. WorkManager instanziiert über diese Signatur.
     */
    constructor(appContext: Context, params: WorkerParameters) :
        this(
            appContext,
            params,
            DefaultSyncBatchTransport(appContext),
            DefaultQuarantineBatchTransport(appContext)
        )

    /** Existing injectable normal-sync constructor remains source-compatible for tests. */
    constructor(appContext: Context, params: WorkerParameters, transport: SyncBatchTransport) :
        this(appContext, params, transport, null)

    override suspend fun doWork(): Result {
        val dao = OfflineDatabase.get(applicationContext).pendingOperations()
        val store = RoomQueueStore(dao)
        val engine = OfflineSyncEngine(store)
        val normalOutcome = engine.runOnce(
            transport = transport,
            now = System.currentTimeMillis(),
            onLastError = { message -> SyncQueue.recordLastError(message) }
        )
        // Läuft auch, wenn pending() leer war oder der normale Pfad wegen gesperrten/
        // widerrufenen Geräts fehlgeschlagen ist. Der Quarantäne-Upload ist ein
        // separater Endpunkt und kann keine Arbeitszeit erzeugen.
        val quarantineOutcome = quarantineTransport?.let {
            QuarantineSyncEngine(store).runOnce(
                transport = it,
                currentDeviceId = AuthSession(applicationContext).deviceId(),
                now = System.currentTimeMillis()
            )
        }
        return when {
            // Fail-closed: unvollständige/ungültige Quarantänenantwort -> Retry.
            // Der Server dedupliziert erneut über Operation-ID und Inhalt.
            quarantineOutcome?.retryRequested == true -> Result.retry()
            normalOutcome.retryRequested -> Result.retry()
            quarantineTransport == null && normalOutcome.failed -> Result.failure()
            else -> Result.success()
        }
    }
}