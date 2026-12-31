package com.wachtwerk.timetracking.nfc

/**
 * Sperre gegen gleichzeitige bzw. zu schnell wiederholte NFC-Scans.
 *
 * Die Sperre wird vor der ersten Netzwerkanfrage gesetzt und in einem
 * finally-Freigeben, damit Erfolg, Fehler, Abbruch und Timeout zuverlässig
 * zum Übergang kommen. Die Klasse ist reine Kotlin-Logik und damit
 * unit-testbar; Aufrufer müssen sie auf dem Main-Thread verwenden
 * (wie [com.wachtwerk.timetracking.MainActivity.handleTag]).
 */
class ScanLock(
    private val minIntervalMs: Long,
) {
    private var inFlight = false
    private var lastHandledAt = 0L

    fun tryAcquire(now: Long): Boolean {
        if (minIntervalMs < 0L) {
            throw IllegalArgumentException("minIntervalMs darf nicht negativ sein")
        }
        if (ScanPolicy.isDuplicate(now, inFlight, lastHandledAt, minIntervalMs)) {
            return false
        }
        inFlight = true
        lastHandledAt = now
        return true
    }

    /** Gibt die Sperre frei; mehrfaches Freigeben ist harmlos. */
    fun release() {
        inFlight = false
    }

    val isInFlight: Boolean get() = inFlight
}