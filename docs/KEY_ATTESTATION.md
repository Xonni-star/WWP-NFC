# Key Attestation

## Gefundene Fehler (vor der Korrektur)

Die frühere Prüfung in `server/time-tracking/attestation.js` war fachlich falsch:

1. **ASN.1-Feldpositionen:** Die KeyDescription wurde mit falschen Indizes gelesen
   (`uniqueId = fields[8]`, AuthorizationLists `fields[9]`/`fields[10]`). Korrekt
   sind 0 attestationVersion, 1 attestationSecurityLevel, 2 keyMintVersion,
   3 keyMintSecurityLevel, 4 attestationChallenge, 5 uniqueId, 6 softwareEnforced,
   7 hardwareEnforced.
2. **Challenge:** Sie wurde in der AuthorizationList gesucht statt in Feld 4.
3. **AttestationApplicationId:** Der Paketname wurde als Hex-Hash interpretiert
   statt als tatsächlicher Paketname (OCTET STRING in einem SET innerhalb einer
   SEQUENCE).
4. **RootOfTrust:** Verified Boot und Device Locked wurden aus falschen Tags
   gelesen (OS-Version-Tag als Boot-Zustand).
5. **Kettenprüfung:** Sie prüfte nur, ob *irgendein* Paar in der Kette signiert –
   nicht jede Verbindung, ohne CA-, Pfad- und Reihenfolgeprüfung. Eine fremde
   Kette konnte dadurch als vertrauenswürdig gelten.
6. **Sicherheitsstufe** hing zwar an der Attestation, aber die übrigen Werte
   waren unzuverlässig.

## Korrektur

- **Eigener strikter DER-Leser/-Schreiber** (`server/time-tracking/der.js`):
  prüft Tag, DER-Länge (keine indefinite/überlange/ nicht-minimale Kodierung)
  und Puffergrenzen; jeder Fehler führt zur Ablehnung. Die Feldstruktur folgt
  dem offiziellen Android-Schema. Geprüft wurde zuerst, ob eine gepflegte
  ASN.1-Bibliothek geeignet ist (`asn1.js`, `@peculiar/asn1-schema`): Erstere
  konnte die nötigen Strukturen nicht erzeugen, letztere ist eine reine
  ESM-Bibliothek ohne stabile CommonJS-API für AuthorizationLists. Der eigene
  Leser ist klein, strikt und mit Testvektoren abgesichert.
- **Challenge** wird bytegenau gegen die vom Server ausgegebene Nonce geprüft
  (die Registrierung nutzt eine einmalige, 5 Minuten gültige Challenge).
- **AttestationApplicationId** wird korrekt als
  `SEQUENCE { package_infos SET OF SEQUENCE { package_name OCTET STRING, version INTEGER }, signature_digests SET OF OCTET STRING }`
  ausgewertet und mit `com.wachtwerk.timetracking` sowie dem optionalen
  Signatur-Digest verglichen.
- **RootOfTrust** (hardware enforced) liefert Device-Locked und Verified-Boot
  (`verified`/`self_signed`/`unverified`/`failed`); gebucht wird nur bei
  gesperrtem Gerät und `verified`.
- **Kettenprüfung:** jede Verbindung wird auf Issuer/Subject, Signatur und
  CA-Eigenschaft geprüft, alle Zertifikate auf Gültigkeit; das letzte Zertifikat
  muss vom gepinnten Google-Root ausgestellt sein. Client-Zertifikate ersetzen
  niemals die gepinnten Roots.
- **Fail-closed:** fehlende Kette → `unsupported`; jeder Fehler → `failed`,
  nie `verified`.

## Sicherheitsstufen

| Status | Bedeutung |
|---|---|
| `verified` | Kette gültig bis zu einem gepinnten Root, Challenge, App-Bindung, gesperrtes Gerät mit Verified Boot geprüft |
| `failed` | Kette ungültig, nicht vertrauenswürdig oder Bindung stimmt nicht |
| `unsupported` | keine Kette übermittelt (oder Gerät unterstützt sie nicht) |

`strongbox`/`hardware`/`software` stammt aus der **attestierten**
KeyDescription (`attestationSecurityLevel`), nie aus der Client-Angabe.

## Tests

`test/key-attestation.test.js` prüft funktional (nicht per Quelltextsuche):
positive KeyDescription mit korrekter Challenge und Security-Level, korrekte
Paket-/Digest-Auswertung, RootOfTrust, Ablehnung von vertauschten Feldern,
unvollständigen Strukturen, ungültigen DER-Längen, falschen Roots und fremden
Ketten.

**Ehrliche Einschränkung:** Ein positiver Ende-zu-Ende-Test mit einer echten,
von Google ausgestellten Attestation ist nicht enthalten, weil kein
entsprechendes Testgerät/Testvektor vorliegt. Parser- und Ablehnungspfade sind
getestet; die erfolgreiche Prüfung einer echten Google-Kette ist auf Hardware
noch nachzuweisen.

## Grenzen

- Eine erfolgreiche Attestation ist kein Beweis für die Integrität einzelner
  Buchungen – diese werden weiterhin serverseitig über Dienstplan und
  Zustandsübergänge geprüft.
- Die Signatur-Digest-Prüfung ist nur aktiv, wenn `ANDROID_SIGNING_SHA256`
  konfiguriert ist.
