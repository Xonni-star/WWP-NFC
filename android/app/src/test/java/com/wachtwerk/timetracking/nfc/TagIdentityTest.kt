package com.wachtwerk.timetracking.nfc

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TagIdentityTest {
    @Test
    fun uidIsConvertedToUppercaseHex() {
        assertEquals("04A1B2C3", TagIdentity.uidHex(byteArrayOf(0x04, 0xa1.toByte(), 0xb2.toByte(), 0xc3.toByte())))
    }

    @Test
    fun nullUidProducesEmptyString() {
        assertEquals("", TagIdentity.uidHex(null))
    }

    @Test
    fun emptyUidProducesEmptyString() {
        assertEquals("", TagIdentity.uidHex(ByteArray(0)))
    }

    @Test
    fun singleByteUidProducesTwoHexDigits() {
        assertEquals("04", TagIdentity.uidHex(byteArrayOf(0x04)))
    }

    @Test
    fun threeByteBadgeProducesSixHexDigits() {
        // Standard-Badge der Android-Terminals: 3 Bytes, 6 Hexzeichen (z. B. 047382).
        assertEquals("047382", TagIdentity.uidHex(byteArrayOf(0x04, 0x73.toByte(), 0x82.toByte())))
    }

    @Test
    fun maxLengthUidProduces64HexDigits() {
        // UIDs bis 32 Bytes werden akzeptiert; 32 Bytes ergeben 64 Hexzeichen.
        val uid = ByteArray(32) { it.toByte() }
        assertEquals(64, TagIdentity.uidHex(uid).length)
        assertEquals(
            uid.joinToString("") { ((it.toInt() and 0xff) + 0x100).toString(16).substring(1).uppercase() },
            TagIdentity.uidHex(uid)
        )
    }

    @Test
    fun lowercaseHexIsNormalizedToUppercase() {
        val hex = TagIdentity.uidHex(byteArrayOf(0x04, 0xa1.toByte(), 0xb2.toByte(), 0xc3.toByte()))
        assertEquals("04A1B2C3", hex)
        assertTrue(hex.all { it.isDigit() || it in "ABCDEF" })
    }
}
