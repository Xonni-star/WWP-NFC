package com.wachtwerk.timetracking.nfc

import android.nfc.NfcAdapter
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Assume
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NfcHardwareInstrumentationTest {
    @Test
    fun physicalNfcCapabilityIsReportedNotSimulated() {
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        val adapter = NfcAdapter.getDefaultAdapter(context)
        if (adapter == null) {
            Assume.assumeTrue("Kein NFC-Modul im Testgerät verfügbar", false)
        }
        assertTrue("NFC-Adapter meldet keine aktive Antenne", adapter.isEnabled)
    }
}
