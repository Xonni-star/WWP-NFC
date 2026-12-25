package com.wachtwerk.timetracking.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Regressionstest für den Update-Downloadpfad: Der DownloadManager darf nicht
 * mehr auf die feste Datei "wachtwerk-terminal.apk" schreiben, weil vorhandene
 * Dateien sonst ein Suffix bekommen und der Empfänger die falsche (alte)
 * Datei prüft. Der Name muss deshalb den Versionscode enthalten.
 */
class UpdateCheckerTest {
    @Test
    fun downloadFileNameIsVersionSpecific() {
        assertEquals("wachtwerk-terminal-17.apk", UpdateChecker.downloadFileName(17))
        assertNotEquals("wachtwerk-terminal.apk", UpdateChecker.downloadFileName(17))
        assertNotEquals(
            UpdateChecker.downloadFileName(17),
            UpdateChecker.downloadFileName(18)
        )
    }

    @Test
    fun downloadFileNameContainsOnlyVersionAndSuffix() {
        assertTrue(
            UpdateChecker.downloadFileName(17)
                .matches(Regex("wachtwerk-terminal-[0-9]+\\.apk"))
        )
    }
}
