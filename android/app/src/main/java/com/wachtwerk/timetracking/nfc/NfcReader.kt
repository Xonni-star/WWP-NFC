package com.wachtwerk.timetracking.nfc

import android.nfc.Tag

object NfcReader {
    fun readTagId(tag: Tag?): String = TagIdentity.uidHex(tag?.id)
}
