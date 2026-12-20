package com.wachtwerk.timetracking

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * Hält das Zeiterfassungs-Terminal dauerhaft im Vordergrund.
 *
 * Hintergrund: Ein Terminal muss auch bei gesperrtem Bildschirm oder nach
 * längerer Laufzeit erreichbar bleiben, damit NFC-Scans verarbeitet und
 * wartende Buchungen synchronisiert werden. Android beendet oder friert
 * normale Prozesse im Hintergrund ein; ein Vordergrunddienst mit sichtbarer
 * Benachrichtigung ist der vorgesehene Weg, das ausdrücklich zu erlauben.
 *
 * Es laufen keine heimlichen Aktionen: Die Benachrichtigung informiert den
 * Anwender sichtbar, dass das Terminal aktiv ist.
 */
class TerminalKeepAliveService : Service() {

    override fun onCreate() {
        super.onCreate()
        createChannel()
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.app_name))
            .setContentText("Terminal aktiv – bereit für NFC-Scans und Synchronisierung")
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // dataSync: Der Dienst überträgt Buchungen mit dem Server.
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Wird der Dienst vom System beendet, soll er neu starten.
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun createChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Terminalbetrieb",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Zeigt an, dass das Zeiterfassungs-Terminal aktiv ist."
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    companion object {
        const val CHANNEL_ID = "terminal_keepalive"
        const val NOTIFICATION_ID = 4201
    }
}
