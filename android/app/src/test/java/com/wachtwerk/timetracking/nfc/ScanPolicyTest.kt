package com.wachtwerk.timetracking.nfc

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ScanPolicyTest {

    @Test
    fun scanExactlyAtMinimumIntervalIsAllowed() {
        assertFalse(ScanPolicy.isDuplicate(10_000L, inFlight = false, lastHandledAt = 7_000L, minIntervalMs = 3_000L))
    }

    @Test
    fun scanJustBeforeMinimumIntervalIsRejected() {
        assertTrue(ScanPolicy.isDuplicate(9_999L, inFlight = false, lastHandledAt = 7_000L, minIntervalMs = 3_000L))
    }

    @Test
    fun repeatedScanWhileBookingIsRunningIsRejected() {
        assertTrue(ScanPolicy.isDuplicate(100_000L, inFlight = true, lastHandledAt = 0L, minIntervalMs = 3_000L))
    }

    @Test
    fun oldScanWithoutFlightIsAllowed() {
        assertFalse(ScanPolicy.isDuplicate(100_000L, inFlight = false, lastHandledAt = 0L, minIntervalMs = 3_000L))
    }

    @Test
    fun negativeMinimumIntervalIsRejected() {
        assertThrows(IllegalArgumentException::class.java) {
            ScanPolicy.isDuplicate(10_000L, inFlight = false, lastHandledAt = 0L, minIntervalMs = -1L)
        }
    }
}