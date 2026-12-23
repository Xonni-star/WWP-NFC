# Key-Attestation-Auditbericht

Stand: 20. Dezember 2026. Grundlage: echter Attestation-Datensatz eines
Samsung SM-S901B, offizielles Android-Schema, automatisierte Tests.

## 1. Ursprünglich gefundene Fehler

| Nr. | Fehler | Ort |
|---|---|---|
| 1 | Falsche ASN.1-Feldindizes der KeyDescription (uniqueId=8, Listen=9/10) | `attestation.js` |
| 2 | Challenge in der AuthorizationList gesucht statt Feld 4 | `attestation.js` |
| 3 | SecurityLevel/VerifiedBootState als INTEGER statt ENUMERATED gelesen | `attestation.js` |
| 4 | deviceLocked als INTEGER statt BOOLEAN gelesen | `attestation.js` |
| 5 | Tag-Nummern > 30 durch `& 0x1f` abgeschnitten ([704] → 16) | `attestation.js` |
| 6 | Paketname als Hex-Hash statt echtem Namen interpretiert | `attestation.js` |
| 7 | RootOfTrust aus falschen Tags (OS-Version als Boot-Zustand) | `attestation.js` |
| 8 | Kettenprüfung ohne jede Verbindung/CA/Reihenfolge | `attestation.js` |
| 9 | Einbyteige Tag-Verarbeitung im DER-Leser | `der.js` |

## 2. Durchgeführte Korrekturen

- `der.js` neu gefasst: vollständige Tag-Auswertung inklusive
  High-Tag-Number-Form, strikte DER-Längen, Bereichs- und Überlaufkontrolle,
  explizite/implizite Tags, ausführliche deutsche Kommentierung.
- `attestation.js`: Datentypen nach Schema (ENUMERATED/BOOLEAN), App-ID korrekt,
  RootOfTrust aus dem Hardware-Bereich, Kettenprüfung je Verbindung bis zu den
  gepinnten Roots, Fail-closed, Sicherheitsstufe aus der Attestation.

## 3. Geänderte Dateien

- `server/time-tracking/der.js`
- `server/time-tracking/attestation.js`
- `server/time-tracking/time-tracking-router.js` (Sicherheitsstufe aus Attestation)
- `test/key-attestation.test.js`
- `scripts/check-real-attestation.js` (neu)
- `docs/KEY_ATTESTATION.md`, `docs/KEY_ATTESTATION_AUDIT_REPORT.md`
- `docs/TESTING.md`, `docs/CHANGELOG.md`, `docs/PRODUCTION_READINESS_REPORT.md`

## 4. Nachweis je kritischem Fehler

| Fehler | Funktion | Test |
|---|---|---|
| 1 Feldindizes | `parseKeyDescription` | „KeyDescription: fields are read at their real positions“ |
| 2 Challenge | `parseKeyDescription` | „the challenge is not read from the AuthorizationList“ |
| 3 ENUMERATED | `parseKeyDescription`/`parseRootOfTrust` | „an INTEGER security level is rejected“ |
| 4 BOOLEAN | `parseRootOfTrust` | „wrong data types are rejected“ |
| 5 Tag > 30 | `readTag` | „multi-byte high tag numbers [704] and [709] are preserved“ |
| 6 App-ID | `parseAttestationApplicationId` | „real package name and SHA-256 digest“ |
| 7 RootOfTrust | `parseRootOfTrust` | „locked device with verified boot“ |
| 8 Kette | `verifyCertificateChain` | „self-signed certificate is rejected“, echte Kette in `check-real-attestation.js` |

## 5. ASN.1-/DER-Implementierung

Siehe `docs/KEY_ATTESTATION.md` und die deutsche Dokumentation in `der.js`.
Kernpunkte: vollständige Tag-Nummern, strikte Längen, Typprüfung, Fail-closed.

## 6. Sicherheitsprüfungen

- Challenge: bytegenau, einmalig, 5 Minuten gültig (`time_tracking_device_auth_challenges`).
- Kette: Gültigkeit, Issuer/Subject, Signatur, CA, Abschluss im gepinnten Root.
- App-Bindung: Paketname und optionaler Signatur-Digest.
- Gerätezustand: gesperrt + Verified Boot.
- Sicherheitsstufe: attestiert, nicht vom Client.

## 7. Durchgeführte Tests

- `npm test`: **169/169 bestanden**.
- `scripts/check-real-attestation.js` mit echter Hardwarekette.

## 8. Tatsächliche Testergebnisse

- Echte Samsung-Kette: `status verified`, `securityLevel hardware`,
  `verifiedBoot verified`, `deviceLocked true`, Root gepinnt.
- Falsche Challenge → `failed`; falscher Paketname → `failed`.
- Synthetische Negativfälle (ungültige Längen, Typen, fremde Ketten) → abgelehnt.

## 9. GitHub Actions

Zum Zeitpunkt dieses Berichts lokal nicht einsehbar (Runner-Ausführung nur auf
GitHub). Die lokalen Äquivalente (`npm test`, `scripts/ci-check.js`,
Android-Builds) sind bestanden.

## 10. Android-Hardwaretestergebnisse

Auf dem Samsung SM-S901B wurde die **echte Attestation-Kette** aus der Gerätedatenbank
gegen die gepinnten Roots verifiziert (siehe oben). Damit ist der positive
Prüfpfad an echter Hardware belegt. Ein vollständiger Registrierungsdurchlauf mit
manueller Freigabe wurde in dieser Sitzung nicht erneut durchgeführt.

## 11. Verbleibende Risiken

- Die Root-Liste ist gepinnt und muss bei Rotation bewusst aktualisiert werden.
- Ohne `ANDROID_SIGNING_SHA256` wird der Signatur-Digest nicht geprüft.
- Ein Attestation-Erfolg ersetzt keine Buchungsprüfung.

## 12. Noch offene Aufgaben

- Vollständiger Registrierungs-/Freigabedurchlauf auf Hardware mit verifizierter
  Attestation als automatisierter Nachweis.
- Signatur-Digest-Prüfung im Produktionsbuild konfigurieren.

## 13. Abschließende Einschätzung

| Kategorie | Einordnung |
|---|---|
| Automatisiert getestet | DER-Parser, Datentypen, AuthorizationList-Tags, App-ID, RootOfTrust, Ablehnungspfade, echte Kette |
| Auf echter Hardware getestet | echte Attestation-Kette des SM-S901B gegen Google-Roots |
| Implementiert, praktisch noch nicht nachgewiesen | Signatur-Digest im Produktionsbuild, vollständiger Freigabedurchlauf |
| Noch offen | dauerhafte Hardware-Abnahme (Nachtrag 23.12.: Registrierung mit echter Samsung-Kette auf dem Gerät erfolgreich durchgeführt), Root-Rotation-Prozess |

Der Befund ist für Parser, Datentypen, Tag-Kodierung, App-Bindung, Gerätezustand
und Kettenprüfung behoben und an echter Hardware verifiziert. Eine vollständige
Produktionsfreigabe bleibt an die offenen Punkte geknüpft.
