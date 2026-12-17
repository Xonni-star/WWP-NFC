package com.wachtwerk.timetracking.auth

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

class AuthSession(context: Context) {
    private val prefs = try {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context,
            "wachtwerk_terminal_encrypted",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    } catch (error: Exception) {
        throw IllegalStateException("Sicherer lokaler Gerätespeicher ist nicht verfügbar", error)
    }

    fun setServerUrl(url: String) {
        prefs.edit().putString("server_url", url.trimEnd('/')).apply()
    }

    fun serverUrl(): String = prefs.getString("server_url", "") ?: ""

    fun setDevice(deviceId: String, deviceToken: String) {
        prefs.edit()
            .putString("device_id", deviceId)
            .putString("device_token", deviceToken)
            .apply()
    }

    fun deviceId(): String = prefs.getString("device_id", "") ?: ""

    fun deviceToken(): String = prefs.getString("device_token", "") ?: ""

    fun setTagType(tagId: String, tagType: String) {
        val existing = prefs.getStringSet("tag_types", emptySet())?.toMutableSet() ?: mutableSetOf()
        existing.removeAll { it.startsWith("$tagId|") }
        existing.add("$tagId|$tagType")
        prefs.edit().putStringSet("tag_types", existing).apply()
    }

    fun tagType(tagId: String): String? =
        prefs.getStringSet("tag_types", emptySet())
            ?.firstOrNull { it.startsWith("$tagId|") }
            ?.substringAfter('|')
}
