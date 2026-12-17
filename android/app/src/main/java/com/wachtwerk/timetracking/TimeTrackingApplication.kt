package com.wachtwerk.timetracking

import android.app.Application
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.Constraints
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.wachtwerk.timetracking.offline.SyncWorker
import java.util.concurrent.TimeUnit

class TimeTrackingApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val syncRequest = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
            "time-tracking-sync",
            ExistingPeriodicWorkPolicy.KEEP,
            syncRequest
        )
    }
}
