package com.wachtwerk.timetracking.nfc

import android.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

object SecureTagReader {
    fun proof(secret: String, nonce: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        val digest = mac.doFinal(nonce.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }
}
