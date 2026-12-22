package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import java.util.concurrent.TimeUnit

object SyncScheduler {
    // EINDEUTIGER Auftragsname: Mehrere gleichzeitig ausgeloeste Synchronisierungen
    // duerfen nicht parallel laufen - sonst koennten zwei Worker dieselben
    // Buchungen abarbeiten und die Reihenfolge verletzen.
    // KEEP: laeuft bereits ein Auftrag, wird kein zweiter gestartet.
    private const val SYNC_WORK_NAME = "time-tracking-sync-now"

    fun requestImmediateSync(context: Context) {
        val request = OneTimeWorkRequestBuilder<SyncWorker>()
            .setInitialDelay(0, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context)
            .enqueueUniqueWork(SYNC_WORK_NAME, ExistingWorkPolicy.KEEP, request)
    }
}
