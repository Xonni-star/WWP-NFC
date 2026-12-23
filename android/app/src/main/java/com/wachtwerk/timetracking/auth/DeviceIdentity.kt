package com.wachtwerk.timetracking.auth

import android.content.Context
import android.os.Build
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Locale

class DeviceIdentity(private val context: Context, private val auth: AuthSession) {
    private val alias = "wachtwerk_device_signing_key_v1"

    fun deviceId(): String = auth.ensureDeviceId()

    fun hasKeyPair(): Boolean = runCatching {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        store.containsAlias(alias) && store.getKey(alias, null) is PrivateKey && store.getCertificate(alias) != null
    }.getOrDefault(false)

    fun ensureKeyPair(attestationChallenge: ByteArray?) {
        if (hasKeyPair()) return
        if (attestationChallenge != null && attestationChallenge.isNotEmpty()) {
            try {
                generateKeyPair(attestationChallenge)
                auth.setAttestationRequested(true)
                return
            } catch (_: Exception) {
                deleteKeyPair()
            }
        }
        generateKeyPair(null)
        auth.setAttestationRequested(false)
    }

    private fun generateKeyPair(attestationChallenge: ByteArray?) {
        val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        val builder = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY
        )
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && attestationChallenge != null) {
            builder.setAttestationChallenge(attestationChallenge)
        }
        generator.initialize(builder.build())
        generator.generateKeyPair()
    }

    // ---- Schlüsselrotation -------------------------------------------------
    // Der neue Schlüssel wird unter einem eigenen Alias erzeugt. Der alte
    // Schlüssel bleibt gültig, bis die Rotation vom Server bestätigt ist –
    // bei einem Fehler ist das Terminal also weiter nutzbar.
    private val rotationAlias = "wachtwerk_device_signing_key_rotation"

    fun hasPendingRotationKey(): Boolean = runCatching {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        store.containsAlias(rotationAlias)
    }.getOrDefault(false)

    // Erzeugt den neuen Schlüssel mit der Server-Challenge (Attestation).
    fun createRotationKey(attestationChallenge: ByteArray?) {
        runCatching {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(rotationAlias)
        }
        val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        val builder = KeyGenParameterSpec.Builder(rotationAlias, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && attestationChallenge != null) {
            builder.setAttestationChallenge(attestationChallenge)
        }
        generator.initialize(builder.build())
        generator.generateKeyPair()
    }

    fun rotationPublicKeyBase64Url(): String {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val encoded = store.getCertificate(rotationAlias)?.publicKey?.encoded
            ?: throw IllegalStateException("Öffentlicher Schlüssel der Rotation fehlt")
        return Base64.encodeToString(encoded, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    fun rotationAttestationChain(): List<String> = runCatching {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getCertificateChain(rotationAlias) ?: emptyArray()).map { certificate ->
            Base64.encodeToString(certificate.encoded, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        }
    }.getOrDefault(emptyList())

    // Übernimmt den neuen Schlüssel erst nach erfolgreicher Serverbestätigung.
    fun finishRotation() {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val newEntry = store.getEntry(rotationAlias, null) ?: throw IllegalStateException("Rotationsschlüssel fehlt")
        store.setEntry(alias, newEntry, null)
        store.deleteEntry(rotationAlias)
        auth.setAttestationRequested(true)
    }

    // Verwirft einen nicht bestätigten Rotationsschlüssel.
    fun abortRotation() {
        runCatching {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(rotationAlias)
        }
    }

    private fun deleteKeyPair() {
        runCatching {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias)
        }
    }

    private fun privateKey(): PrivateKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        return store.getKey(alias, null) as? PrivateKey
            ?: throw IllegalStateException("Geräteschlüssel im Android Keystore fehlt")
    }

    fun publicKeyBase64Url(): String {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val encoded = store.getCertificate(alias)?.publicKey?.encoded
            ?: throw IllegalStateException("Öffentlicher Geräteschlüssel fehlt")
        return Base64.encodeToString(encoded, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    fun sign(message: String): String {
        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(privateKey())
        signer.update(message.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(signer.sign(), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    fun keySecurityLevel(): String = runCatching {
        val key = privateKey()
        val info = KeyFactory.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
            .getKeySpec(key, KeyInfo::class.java)
        if (info.isInsideSecureHardware) "hardware" else "software"
    }.getOrDefault("unknown")

    fun attestationChain(): List<String> {
        if (!auth.attestationRequested()) return emptyList()
        return runCatching {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            (store.getCertificateChain(alias) ?: emptyArray()).map { certificate ->
                Base64.encodeToString(certificate.encoded, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
            }
        }.getOrDefault(emptyList())
    }

    fun registrationMetadata(): JSONObject {
        val androidId = runCatching {
            Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
        }.getOrNull()?.takeIf { it.isNotBlank() }
        val appVersion = runCatching {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName
        }.getOrNull()
        // versionCode wird serverseitig gegen die Mindestversion geprueft -
        // ohne ihn lehnt der Server die Registrierung als "App-Version
        // unbekannt" ab.
        val versionCode = runCatching {
            val info = context.packageManager.getPackageInfo(context.packageName, 0)
            if (android.os.Build.VERSION.SDK_INT >= 28) info.longVersionCode.toInt() else @Suppress("DEPRECATION") info.versionCode
        }.getOrNull()
        return JSONObject()
            .put("androidId", androidId ?: JSONObject.NULL)
            .put("manufacturer", Build.MANUFACTURER.orEmpty().take(100))
            .put("model", Build.MODEL.orEmpty().take(100))
            .put("androidVersion", Build.VERSION.RELEASE.orEmpty().take(40))
            .put("appVersion", appVersion?.take(40) ?: JSONObject.NULL)
            .put("securityPatch", Build.VERSION.SECURITY_PATCH?.take(20) ?: JSONObject.NULL)
            .put("versionCode", versionCode ?: JSONObject.NULL)
            .put("keySecurityLevel", keySecurityLevel().lowercase(Locale.ROOT))
    }
}
