package com.wachtwerk.timetracking.nfc

import org.junit.Assert.assertEquals
import org.junit.Test

class TagIdentityTest {
    @Test
    fun uidIsConvertedToUppercaseHex() {
        assertEquals("04A1B2C3", TagIdentity.uidHex(byteArrayOf(0x04, 0xa1.toByte(), 0xb2.toByte(), 0xc3.toByte())))
    }
}
