package com.wachtwerk.timetracking.nfc

import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

object SecureTagReader {
    fun proof(secret: String, nonce: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        val digest = mac.doFinal(nonce.toByteArray(Charsets.UTF_8))
        // java.util.Base64 (API 26+) statt android.util.Base64: der HMAC-Proof
        // ist auf dem JVM-Unit-Test ausführbar; die URL-safe Base64 ohne Padding
        // ist byte-identisch zum bisherigen Android-Vergleich.
        return Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }
}
