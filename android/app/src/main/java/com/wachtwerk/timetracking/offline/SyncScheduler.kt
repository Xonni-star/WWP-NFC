package com.wachtwerk.timetracking.offline

import android.content.Context
import androidx.work.WorkManager
import androidx.work.OneTimeWorkRequestBuilder
import java.util.concurrent.TimeUnit

object SyncScheduler {
    // A scan happens rarely, so a stuck queue should be retried promptly
    // instead of waiting for the 15-minute periodic worker.
    fun requestImmediateSync(context: Context) {
        val request = OneTimeWorkRequestBuilder<SyncWorker>()
            .setInitialDelay(0, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueue(request)
    }
}
