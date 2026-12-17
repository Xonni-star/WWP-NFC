package com.wachtwerk.timetracking.nfc

object TagIdentity {
    fun uidHex(uid: ByteArray?): String {
        if (uid == null) return ""
        return uid.joinToString("") { byte ->
            ((byte.toInt() and 0xff) + 0x100).toString(16).substring(1).uppercase()
        }
    }
}
