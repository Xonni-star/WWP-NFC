package com.wachtwerk.timetracking.nfc

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SecureTagReaderTest {
    private val secret = "test-secret-nonce-secret"
    private val nonce = "test-nonce-1234567890"

    @Test
    fun proofIsDeterministic() {
        assertEquals(
            SecureTagReader.proof(secret, nonce),
            SecureTagReader.proof(secret, nonce)
        )
    }

    @Test
    fun proofChangesWithNonce() {
        assertNotEquals(
            SecureTagReader.proof(secret, nonce),
            SecureTagReader.proof(secret, "${nonce}-other")
        )
    }

    @Test
    fun proofChangesWithSecret() {
        assertNotEquals(
            SecureTagReader.proof(secret, nonce),
            SecureTagReader.proof("other-secret", nonce)
        )
    }

    @Test
    fun proofIsUrlSafeBase64WithoutPadding() {
        val proof = SecureTagReader.proof(secret, nonce)
        // HMAC-SHA256: 32 Bytes -> 43 Zeichen URL-safe Base64 ohne Padding.
        assertEquals(43, proof.length)
        assertTrue(proof.all { it.isLetterOrDigit() || it == '-' || it == '_' })
        assertFalse(proof.contains('='))
    }

    private fun assertFalse(condition: Boolean) {
        assertEquals(false, condition)
    }
}
