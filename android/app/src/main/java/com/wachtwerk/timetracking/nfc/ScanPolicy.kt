package com.wachtwerk.timetracking.nfc

/**
 * Regel gegen Doppelbuchungen durch wiederholte NFC-Scans.
 *
 * Der Android-Reader meldet denselben Ausweis oft mehrfach kurz hintereinander
 * (z. B. beim Halten oder bei mehreren Technologie-Events). Eine Buchung darf
 * deshalb nur starten, wenn
 *  - keine Buchung gerade läuft (scanInProgress) und
 *  - seit der letzten verarbeiteten Scan mindestens [minIntervalMs] vergangen sind.
 *
 * Die Prüfung ist bewusst eine reine Funktion: Sie ist ohne Android-Kontext
 * unit-testbar und verwendet exakt die Bedingung aus MainActivity.handleTag.
 */
object ScanPolicy {
    const val DEFAULT_MIN_INTERVAL_MS = 3_000L

    fun isDuplicate(
        now: Long,
        inFlight: Boolean,
        lastHandledAt: Long,
        minIntervalMs: Long = DEFAULT_MIN_INTERVAL_MS
    ): Boolean {
        if (minIntervalMs < 0) {
            throw IllegalArgumentException("minIntervalMs darf nicht negativ sein")
        }
        return inFlight || (now - lastHandledAt) < minIntervalMs
    }
}