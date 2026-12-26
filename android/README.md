# Wachtwerk Android – Objektgebundenes Zeiterfassungsterminal

## Zweck

Das Android-Projekt ist das feste NFC-Zeiterfassungsterminal für ein serverseitig zugeordnetes Objekt. Die Oberflaeche enthalt keine Mitarbeiteranmeldung, kein Passwortfeld, kein TOTP-Feld und keine manuelle Vorgangsauswahl.

## Geraeteidentitaet und Registrierung (ECDSA + Android Keystore)

Neue Geraete registrieren sich kryptografisch (Details: `docs/DEVICE_IDENTITY_SECURITY.md`,
`docs/KEY_ATTESTATION.md`):

1. Das Terminal erzeugt beim ersten Start eine eindeutige Geraete-ID (UUID) und
   speichert sie lokal (verschluesselt).
2. Es fordert beim Server eine **Attestation-Challenge** an:
   `POST /api/time-tracking/devices/enrollment/attestation-challenge`
   (`{ deviceId, publicKey }` → `{ challengeId, challenge, expiresInSeconds: 300 }`).
3. Der private **ECDSA-P-256-Schluessel** wird lokal im Android Keystore erzeugt
   (`KeyGenParameterSpec` mit `setAttestationChallenge(challenge)`); der private
   Schluessel verlaesst das Geraet niemals.
4. Das Terminal fordert die Registrierungs-Challenge an:
   `POST /api/time-tracking/devices/enrollment/challenge`
   (`{ deviceId, publicKey, attestationChallengeId, metadata, attestationChain }` →
   `{ challengeId, nonce, expiresInSeconds: 300 }`). Die Challenge bindet Geraete-ID,
   oeffentlichen Schluessel und Metadaten.
5. Es registriert sich mit einer Signatur (`SHA256withECDSA`) ueber
   `wwp-device-enrollment-v1\n<deviceId>\n<challengeId>\n<nonce>\nkey-sha256:<sha256(publicKeyPem)>\nmetadata-sha256:<sha256(canonicalMetadata)>`:
   `POST /api/time-tracking/devices/enrollment` (`{ deviceId, challengeId, signature, metadata }`).
   Der Server verbraucht die Challenge (einmalig, `FOR UPDATE`) und prueft die Signatur.
6. Das Geraet wird **zunaechst als `pending`** angelegt (`security_status='pending'`,
   `activation_status='pending'`, Status `suspended`); es darf noch nicht buchen.
   Die Attestation wird geprueft und als `verified` / `failed` / `unsupported`
   gespeichert – `failed` wird nie zu `verified`, `unsupported` ergibt keine
   Hardware-Sicherheitsstufe (`keySecurityLevel: unknown`).
7. Eine berechtigte Person (Geschaeftsfuehrung, Administrator oder Objektleitung
   im Objektbereich) **genehmigt** das Geraet (`action: approve` →
   `security_status='approved'`) und weist ein Objekt zu.
8. Die **Aktivierung** ist ein separater Schritt (`action: activate` →
   `security_status='active'`, `activation_status='active'`); nur Geraete mit
   registriertem oeffentlichen Schluessel koennen aktiviert werden.
9. Erst mit serverseitig bestaetigtem Status `active` bucht das Terminal
   (Terminal-Endpunkte antworten sonst mit 403 `device_pending`/`device_blocked`).

Das Terminal zeigt ausschliesslich Objekt- und Statusdaten des servergebundenen Geraets.
Es darf Objekt-ID oder Mitarbeiter-ID nicht frei waehlen: Der Server leitet Objekt und
Mitarbeiter aus Geraete- und Tagbindung ab und ermittelt den naechsten zulaessigen
Vorgang aus Serverstatus und Dienstplan.

### Geraeteauthentifizierung bei jeder Anfrage (neue Geraete, mit Schluessel)

1. Das Terminal fordert fuer genau eine Anfrage eine Einmal-Challenge an:
   `POST /api/time-tracking/terminal/auth/challenge` mit Header `X-Device-Id` und
   Body `{ method, path, bodyHash }` (`bodyHash` = SHA-256-Hex des exakten
   Request-Bodys). Erlaubt sind nur die Terminal-Pfade (`GET /terminal/status`,
   `POST /terminal/resolve`, `/terminal/device/info`, `/terminal/nfc/challenge`,
   `/terminal/nfc/discover`, `/terminal/events/book`, `/terminal/sync/batch`,
   `/terminal/admin/*`, `/terminal/key/rotate`).
   Antwort: `{ challengeId, nonce, expiresInSeconds: 45 }` (Gueltigkeit 45 Sekunden).
2. Die Anfrage selbst traegt die Header `X-Device-Id`, `X-Device-Challenge`
   (`challengeId`) und `X-Device-Signature` (Base64URL der ECDSA-Signatur ueber
   `wwp-device-auth-v1\n<challengeId>:<nonce>\n<METHOD>\n<path>\nsha256:<bodyHash>`).
3. Der Server berechnet den SHA-256-Hash des tatsaechlichen Request-Bodys und
   prueft, dass Methode, Pfad und Body-Hash **exakt** zur Challenge passen, dann die
   Signatur mit dem registrierten oeffentlichen Schluessel. Die Challenge wird in
   derselben Transaktion verbraucht (`consumed_at`, `FOR UPDATE`) – ein erneutes
   Senden derselben Challenge/Signatur wird mit 409 `device_challenge_invalid`
   abgewiesen (Replay-Schutz). Abgelaufene Challenges sind ungueltig.
4. Gesperrte/widerrufene Geraete erhalten 403 `device_revoked`; nicht aktive Geraete
   duerfen nur `GET /terminal/status` abfragen.
5. In Produktion (`NODE_ENV=production`) verlangen alle Geraete-Endpunkte HTTPS/TLS
   (`req.secure`), sonst HTTP 426 `https_required`.

### Statusmodell, Sperrung, Widerruf

`pending → approved → active`; aktiv kann `blocked` (voruebergehend gesperrt) und
`revoked` (widerrufen) werden. Ein widerrufenes Geraet kann nicht erneut aktiviert
werden und erhaelt keine Challenge mehr. Jede Statusaenderung wird in
`time_tracking_device_events` protokolliert.

### Schluesselrotation

Ein aktives Geraet erzeugt einen neuen Keystore-Schluessel (eigener Alias, eigene
Attestation-Challenge ueber `POST /devices/enrollment/attestation-challenge`) und
ruft `POST /api/time-tracking/terminal/key/rotate` mit einer ueber den **bestehenden**
Schluessel signierten Challenge auf (`X-Device-*`-Header, Ziel
`POST /api/time-tracking/terminal/key/rotate`). Der Server prueft die Ausgangs-
Challenge, die Attestation des neuen Schluessels und ersetzt den oeffentlichen
Schluessel; erst danach wechselt die App lokal auf den neuen Schluessel.

### Legacy-HMAC-Geraete

Bereits provisionierte Altgeraete ohne `public_key_pem` bleiben ueber
`legacy_auth_allowed` nutzbar und authentifizieren sich wie bisher mit
`X-Device-Id` + `X-Device-Token` (Geraetesekret). Neue HMAC-Geraete koennen nicht
mehr angelegt werden (`POST /api/time-tracking/devices` → HTTP 410); neue Geraete
sind **nicht** fuer HMAC zugelassen. Legacy-Geraete sollten schrittweise ersetzt
oder widerrufen werden (siehe `docs/DEVICE_SECURITY.md`).

## Oberflaeche

- grosses Objekt- und Terminalfeld
- Uhrzeit und Datum
- Serververbindung
- Geraetestatus
- lokale Sync-Warteschlange
- grosse NFC-Fläche
- kein Mitarbeiterlogin
- keine manuelle Arbeitszeit-Eingabe

Eine Buchungszusage erscheint erst nach einem HTTP-200/-201-Serverreceipt mit akzeptierter Operation-ID. Lokale Queue-Einträge sind `pending` (wird gesendet), `conflict` (deterministisch abgelehnt, wird nicht erneut automatisch gesendet) oder werden nach erfolgter Bestätigung gelöscht. Der Sync-Stand zeigt konfliktige Einträge separat an.

## Server-APIs

- `GET /api/time-tracking/terminal/status`
- `POST /api/time-tracking/terminal/nfc/challenge`
- `POST /api/time-tracking/terminal/resolve`
- `POST /api/time-tracking/terminal/events/book`
- `POST /api/time-tracking/terminal/sync/batch`

Neue Geraete authentifizieren jede Anfrage signiert: `X-Device-Id`, `X-Device-Challenge`, `X-Device-Signature` (siehe „Geraeteauthentifizierung bei jeder Anfrage"); Legacy-Geraete verwenden `X-Device-Id` und `X-Device-Token`. Es gibt keine Mitarbeiter-Cookie-/TOTP-Anmeldung im Terminal. Registrierung und Challenge-Endpunkte: `POST /api/time-tracking/devices/enrollment/attestation-challenge`, `/devices/enrollment/challenge`, `/devices/enrollment`, `/terminal/auth/challenge`, `/terminal/key/rotate`.

## NFC

- Standard-NFC-Tags werden als nicht kryptografisch sicher behandelt.
- Standard-Tags koennen als lokale Offline-Operationen gewartet werden.
- Sichere Tags erhalten eine einmalige serverseitige Challenge; neue Geraete signieren den Proof mit ihrem Keystore-Schluessel (ECDSA), Legacy-Geraete mit HMAC-SHA256. Die Challenge wird serverseitig einmalig verbraucht.
- Sichere Tags erhalten keine erfolgreiche lokale Offline-Bestaetigung ohne Serverchallenge und Serverreceipt.

Die UID allein ist keine kryptografische Identitaet. Tag-Mitarbeiter- und Objektbindung werden serverseitig geprueft.

## Offline-Queue

Room speichert Operation-ID, Payload, lokalen Geraetestatus, Serverstatus, letzten Versuch und Receipt-ID. Der WorkManager synchronisiert gebundene Operationen idempotent.

- `pending`: nicht serverbestaetigt
- `conflict`: serverseitiger Konflikt oder Reject
- `confirmed`: Serverreceipt vorhanden

Lokale erfolgreiche Anzeige wird nie aus reiner Netzwerkverbindung abgeleitet.

## Kiosk, Lock-Task und Device-Owner

Die App meldet Lock-Task-Berechtigung beim Android-Device-Policy-Manager ab und versucht `startLockTask()`, wenn das Paket provisioniert ist. Das Manifest enthält `lockTaskMode="if_whitelisted"` und einen DeviceAdminReceiver als Provisionierungsbasis.

Ohne Android Enterprise/Device-Owner-Enrollment bleibt Lock-Task nur eingeschränkt nutzbar. Das APK allein kann nicht:

- Device Owner werden
- Android Factory-Reset-Protection provisionieren
- Kiosk-Berechtigung verbindlich aktivieren
- Signing-/MDM-Provisionierung ersetzen
- Systemnavigation oder Reset-Sperren erzwingen

Diese Schritte benötigen ein signiertes Produktions-APK und Provisionierung ueber ADB/MDM/QR auf einem resetten Testgeraet. Erfolgreiche reale Device-Owner-Abnahme darf erst mit einem echten Provisionierungslauf behauptet werden.

## Build

Voraussetzungen:

- Android SDK 35
- Mindest-SDK 26
- JDK 17
- ein serverseitig aktiviertes Terminalgeraet

```sh
cd android
./gradlew testDebugUnitTest assembleDebug
```

Die APK liegt nach erfolgreichem Build unter `android/app/build/outputs/apk/debug/app-debug.apk`.

## Hardwaregrenzen

Der Emulator kann NFC-Antenne, reale UID-, Secure-Chip- und Kiosk-Hardware nicht ersetzen. Die vorhandene Instrumentierung meldet reale NFC-Faehigkeit nur und laesst Hardwaretests ohne angeschlossenes Testgeraet aus. Keine Hardwareerfolge werden durch Tests oder Dokumentation simuliert.
