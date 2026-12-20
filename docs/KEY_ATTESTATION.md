# Key Attestation

## Was geprüft wird

Beim Registrieren sendet das Terminal optional die Zertifikatskette des
Keystore-Schlüssels. `server/time-tracking/attestation.js` prüft sie:

1. **Vertrauenskette:** Jedes Zertifikat muss zu einem der gepinnten Roots aus
   `server/time-tracking/attestation-roots.json` führen (offizielle Liste von
   `https://android.googleapis.com/attestation/root`). Eine selbst ausgestellte
   oder beliebige Kette wird abgelehnt.
2. **Gültigkeit:** Alle Zertifikate müssen zeitlich gültig sein.
3. **Challenge-Bindung:** Die in der Attestation eingebettete Challenge muss
   exakt die vom Server für diese Registrierung ausgegebene Nonce sein.
4. **App-Bindung:** Die Attestation-Application-ID muss den Paketnamen
   `com.wachtwerk.timetracking` enthalten; ist `ANDROID_SIGNING_SHA256` gesetzt,
   auch den Signatur-Digest.
5. **Gerätezustand:** Verified-Boot-Zustand und Gerätesperre werden aus der
   Attestation-Erweiterung gelesen und gespeichert.

## Sicherheitsstufen

| Status | Bedeutung |
|---|---|
| `verified` | Kette gültig bis zu einem gepinnten Root, Challenge und App-Bindung geprüft |
| `failed` | Kette ungültig, nicht vertrauenswürdig oder Bindung stimmt nicht |
| `unsupported` | keine Kette übermittelt (oder Gerät unterstützt sie nicht) |

Die Stufe `strongbox`/`hardware`/`software` stammt aus dem **attestierten**
Key-Origin der Attestation, nicht aus der Client-Angabe `key_security_level`.
Ein Gerät ohne verifizierte Kette gilt nicht als hardwaregeschützt.

## Grenzen

- Eine erfolgreiche Attestation ist kein Beweis für die Integrität einzelner
  Buchungen – diese werden weiterhin serverseitig über Dienstplan und
  Zustandsübergänge geprüft.
- Die Signatur-Digest-Prüfung ist nur aktiv, wenn `ANDROID_SIGNING_SHA256`
  konfiguriert ist (Debug-Builds haben keinen festen Produktionsschlüssel).
- Kein Nachweis auf echter Hardware mit gültiger Google-Kette als
  automatisiertem Testergebnis.
