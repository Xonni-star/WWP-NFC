# Key Attestation

## Gefundene Fehler (vor der Korrektur)

Die frühere Prüfung war fachlich falsch. Die Fehler wurden anhand der echten
Samsung-Kette und des offiziellen Android-Schemas bestätigt:

1. **ASN.1-Feldpositionen:** Die KeyDescription wurde mit falschen Indizes
   gelesen. Korrekt ist: 0 attestationVersion, 1 attestationSecurityLevel,
   2 keyMintVersion, 3 keyMintSecurityLevel, 4 attestationChallenge,
   5 uniqueId, 6 softwareEnforced, 7 hardwareEnforced.
2. **Challenge:** Sie wurde in der AuthorizationList gesucht statt in Feld 4.
3. **Datentypen:** `SecurityLevel` und `VerifiedBootState` wurden als INTEGER
   statt als **ENUMERATED** gelesen, `deviceLocked` als INTEGER statt als
   **BOOLEAN**. Echte Geräte kodieren: `0A 01 01` (ENUMERATED 1),
   `01 01 FF` (BOOLEAN true).
4. **Tag-Nummern > 30:** Der Parser maskierte mit `0x1f`. Echte Hardware nutzt
   die High-Tag-Number-Form, z. B. `[704]` = `BF 85 40`, `[709]` = `BF 85 45`.
5. **AttestationApplicationId:** Paketname wurde als Hex-Hash statt als
   tatsächlicher Name interpretiert.
6. **RootOfTrust:** Verified Boot und Device Locked wurden aus falschen Tags
   gelesen.
7. **Kettenprüfung:** Sie prüfte nur, ob *irgendein* Paar signierte – nicht jede
   Verbindung, ohne CA-, Pfad- und Reihenfolgeprüfung.

## Korrektur

- **Eine einzige Registrierungs-Challenge:** `/devices/enrollment/attestation-challenge`
  erzeugt die Challenge, mit der der Android-Keystore-Schlüssel gebaut wird, und
  **speichert sie serverseitig** (32 Bytes, an die Geräte-ID gebunden, 5 Minuten
  gültig, einmalig). `/devices/enrollment/challenge` erzeugt keine zweite Challenge
  mehr, sondern verweist auf die Attestation-Challenge. Die abschließende Prüfung
  vergleicht die Challenge aus dem Zertifikat **bytegenau** mit der gespeicherten.
  Der Verbrauch erfolgt atomar (`FOR UPDATE`) in derselben Transaktion wie die
  Registrierung; bei Fehlern wird alles zurückgerollt.
- **Besitznachweis** bindet Geräte-ID, Challenge-ID, Nonce, öffentlichen Schlüssel
  und die normalisierten Metadaten (interne Felder wie `publicKey` oder
  `attestationChain` gehören nicht dazu).
- **Fail-closed:** `verified` wird nur bei tatsächlich erfolgreicher Prüfung
  gespeichert; die Sicherheitsstufe stammt aus der attestierten KeyDescription.
- **Strenger DER-Leser/-Schreiber** (`server/time-tracking/der.js`): vollständige
  Auswertung von Tag-Klasse, Konstruktionseigenschaft und mehrbyteigen
  Tag-Nummern, kurze und lange Längen, Ablehnung nicht-kanonischer/abgeschnittener
  Kodierungen, Bereichs- und Überlaufprüfung. Geprüfte ASN.1-Bibliotheken
  (`asn1.js`, `@peculiar/asn1-schema`) wurden erwogen und verworfen (asn1.js
  konnte die Strukturen nicht erzeugen, @peculiar ist reines ESM ohne stabile
  CommonJS-API für AuthorizationLists).
- **Datentypen** werden streng nach Schema gelesen: ENUMERATED für
  SecurityLevel/VerifiedBootState, BOOLEAN für deviceLocked. Ein falscher Typ
  führt zur Ablehnung.
- **AttestationApplicationId** wird als `SEQUENCE { SET Paketinfos,
  SET Digests }` ausgewertet; Paketname `com.wachtwerk.timetracking`, optional
  der SHA-256-Signatur-Digest.
- **RootOfTrust** ausschließlich aus dem Hardware-Bereich (`[704]`); Buchung
  nur bei gesperrtem Gerät und Verified Boot = `verified`.
- **Kettenprüfung** prüft jede Verbindung (Issuer/Subject, Signatur, CA) und
  verlangt den Abschluss in einem gepinnten Google-Root. Client-Zertifikate
  ersetzen die Root-Liste nie.
- **Fail-closed:** fehlende Kette → `unsupported`; jeder Fehler → `failed`;
  nie `verified`.

## Nachweis an echter Hardware

Die echte Attestation-Kette des Samsung SM-S901B (4 Zertifikate, Leaf →
TEE-Zwischenzertifikate → Google-Hardware-Root) wird mit
`scripts/check-real-attestation.js` geprüft:

- Kettenprüfung: gültig, Root `serialNumber=f92009e853b6b045`.
- KeyDescription: Version 100, SecurityLevel 1 (Hardware), Challenge 32 Byte.
- AttestationApplicationId `[709]`: Paket `com.wachtwerk.timetracking`,
  Digest `db81a0bf…`.
- RootOfTrust `[704]`: `deviceLocked=true`, `verifiedBootState=0` (verified),
  Verified-Boot-Hash vorhanden.
- Vollprüfung: `status: verified`, `securityLevel: hardware`.
- Falsche Challenge und falscher Paketname werden abgelehnt.

## Sicherheitsstufen

| Status | Bedeutung |
|---|---|
| `verified` | Kette gültig bis zu einem gepinnten Root, Challenge, App-Bindung, gesperrtes Gerät mit Verified Boot geprüft |
| `failed` | Kette ungültig, nicht vertrauenswürdig oder Bindung stimmt nicht |
| `unsupported` | keine Kette übermittelt (oder Gerät unterstützt sie nicht) |

Die Stufe `strongbox`/`hardware`/`software` stammt aus der attestierten
KeyDescription, nie aus der Client-Angabe. Ein Gerät ohne verifizierte Kette
wird als `unknown` geführt.

## Tests

`test/key-attestation.test.js` prüft funktional: DER-Tags (ein-/mehrbyteig,
Klassen, explizit/implizit), KeyDescription-Positionen und -Typen,
AuthorizationList-Tags `[701]/[704]/[709]`, AttestationApplicationId,
RootOfTrust und die Ablehnung ungültiger Ketten. Synthetische Strukturen sind
im Test ausdrücklich gekennzeichnet. `scripts/check-real-attestation.js`
verwendet echte Gerätedaten.

## Grenzen

- Eine erfolgreiche Attestation ist kein Beweis für die Integrität einzelner
  Buchungen – diese werden weiterhin serverseitig geprüft.
- Die Signatur-Digest-Prüfung ist nur aktiv, wenn `ANDROID_SIGNING_SHA256`
  konfiguriert ist (Debug-Builds haben keinen festen Produktionsschlüssel).
- Die Root-Liste muss bei Rotation der Google-Roots bewusst aktualisiert werden.
