# Wachtwerk Android – Objektgebundenes Zeiterfassungsterminal

## Zweck

Das Android-Projekt ist das feste NFC-Zeiterfassungsterminal für ein serverseitig zugeordnetes Objekt. Die Oberflaeche enthalt keine Mitarbeiteranmeldung, kein Passwortfeld, kein TOTP-Feld und keine manuelle Vorgangsauswahl.

Ein berechtigter Administrator aktiviert das Geraet im Wachtwerk-Web-Dashboard:

1. Geraet mit festem Objekt registrieren.
2. Einmaliges Geraetesekret erzeugen und einmalig an das Terminal uebertragen.
3. Server-URL, Geraete-ID und Geraetesekret im verschluesselten lokalen Speichern der App hinterlegen.
4. Das Terminal zeigt ausschliesslich Objekt- und Statusdaten des servergebundenen Geraets.

Das Terminal darf Objekt-ID oder Mitarbeiter-ID nicht frei waehlen. Der Server leitet Objekt und Employee aus Geraete- und Tagbindung ab und ermittelt den naechsten zulaessigen Vorgang aus Serverstatus und Dienstplan.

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

Alle Terminalanforderungen verwenden `X-Device-Id` und `X-Device-Token`. Es gibt keine Mitarbeiter-Cookie-/TOTP-Anmeldung im Terminal.

## NFC

- Standard-NFC-Tags werden als nicht kryptografisch sicher behandelt.
- Standard-Tags koennen als lokale Offline-Operationen gewartet werden.
- Sichere Tags erhalten eine einmalige serverseitige Challenge und einen HMAC-SHA256-Proof.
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
