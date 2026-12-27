# Android-Terminal

## Aufbau

Eine `MainActivity` (XML-Layout, Material 3) mit Unterstützung durch:

| Datei | Aufgabe |
|---|---|
| `MainActivity.kt` | Terminal-Oberfläche, NFC-Verarbeitung, Statusabfrage, Kommen/Gehen/Pause |
| `api/TimeTrackingApi.kt` | Signierte HTTP-Aufrufe (OkHttp) |
| `auth/DeviceIdentity.kt` | Keystore-Schlüssel, Attestation-Kette, Metadaten |
| `auth/AuthSession.kt` | Verschlüsselte lokale Speicherung (EncryptedSharedPreferences) |
| `offline/*` | Offline-Warteschlange (Room), Sync-Worker, Scheduler |
| `nfc/*` | Tag-UID; Proof für sichere Tags (ECDSA mit Keystore-Schlüssel, Legacy-Geräte HMAC) |

## Geräteidentität

- UUID + ECDSA-P-256-Schlüssel im Android Keystore (nicht exportierbar).
- Neue Installation = neue Identität; eine Kopie der Geräte-ID allein ist wertlos,
  weil die Signatur mit dem privaten Schlüssel geprüft wird.
- App-Updates verlieren die Identität nicht (gleiche App-ID, Keystore bleibt).

## Terminalbetrieb

- Reader Mode (kein Foreground-Dispatch-PendingIntent), da Android 14+ solche
  Starts blockiert.
- Kommen/Gehen/Pause: Die Buchungsart muss gewählt werden; der Server entscheidet
  über den gültigen Übergang.
- Frühes Gehen ist erst 30 Minuten vor Schichtende erlaubt.
- Vollbild/Kiosk über Lock-Task, sofern per Device-Owner provisioniert.

## Versionen

`minSdk 26`, `targetSdk 35`, `compileSdk 35`, Kotlin 2.1. Aktueller App-Stand: **1.4.3 / versionCode 17**.

## App-Update (UpdateChecker)

- Beim Start fragt die App `https://alfasecuritysoft.de/downloads/terminal-version.json`
  ab und vergleicht den `versionCode` mit der installierten App.
- Ist eine neuere Version vorhanden, lädt der DownloadManager die APK; der
  Empfänger prüft die SHA-256-Prüfsumme und öffnet danach den
  Android-Installationsdialog. Die Installation bestätigt der Anwender
  (keine lautlose Installation ohne Device-Owner-Rechte).
- Seit 1.4.3/17 liegt die Downloaddatei versionsspezifisch unter
  `Download/wachtwerk-terminal-<versionCode>.apk`; ein Rest mit derselben
  Version wird vor dem Download gelöscht. Zuvor war der Name fest
  `wachtwerk-terminal.apk`: Lag die Datei bereits vor, legte der
  DownloadManager eine Datei mit Suffix an, während der Empfänger weiter die
  alte Datei prüfte (SHA-Mismatch, kein Installationsdialog).
- Regressionstest: `UpdateCheckerTest` prüft den versionsspezifischen
  Dateinamen.

## Grenzen

- Hardwaretests (NFC, Keystore, Attestation) sind nur auf echten Geräten gültig;
  auf dem SM-S901B wurden NFC-Scan und UI geprüft.
- Kein Mitarbeiter-Login in der App (bewusst). Identifikation erfolgt über den NFC-Ausweis.

## Teststand Offline-Synchronisierung (Stand dieser Änderung)

**Unit-Tests (ohne Gerät, grün):** 44 Tests, 0 fehlschlagen, 0 übersprungen
(42 bestehende + 2 UpdateChecker-Regressionstests).
Dazu kommen 16 neue Regressionstests in `SyncBatchProcessorRegressionTest.kt`:
Receipt-Pflicht für neue Operationen, Dublett ohne Receipt, späteres Dublett
nach verlorener Antwort, Dedupe wiederholter Ergebniszeilen, unbekannte
Operation-IDs, 202/204/ambig 2xx, Statuscode-Matrix (400/404/409/422 vs.
408/429/5xx/202/204), gemischte Erfolg/Ablehnung/Retry.

**Sync-Transport:** `SyncBatchTransport` mit `DefaultSyncBatchTransport`
(`TimeTrackingApi`) als Produktionspfad; `SyncWorker` akzeptiert einen
optional injizierbaren Transport für Tests. Der Produktionsaufruf ist
unverändert.

**Instrumented-Integrationstest:** `SyncOfflineIntegrationTest.kt` mit echter
Room-Datenbank, `SyncQueue`, `SyncWorker`/`SyncBatchProcessor`, WorkManager
(Testmodus, eigener WorkerFactory mit Fake-Transport) und einem Fake-Server
mit Idempotenz. Abdeckung: online mit mehreren Buchungen/wiederholten
Ergebniszeilen, offline + Wiederherstellung, App-Neustart/Reopen, teilweiser
Batch, dauerhafte Fehler (422, bleibt `rejected`), Gerätewiderruf 403
(alle `conflict`, keine Löschung, Work `failure`), Abbruch nach Server-Commit
plus späteres Dublett ohne Doppelbuchung, unbekannte Ergebniszeilen.

**Ausführungsstatus dieses Stands:** Der Instrumented-Test ist auf einem
Emulator (Android 15 / API 35, x86_64, AVD `sync_test`) ausgeführt und **8/8
grün** (6,6 s); der bestehende `OfflineQueueStressTest` läuft dort **4/4 grün**.
Das Samsung-Testgerät (SM-S901B/100.95.75.84) war über Tailscale offline
(last seen ca. 23 h) und per ADB nicht erreichbar – ein Hardware-Lauf ist
damit nicht durchgeführt worden. Es wurden keine Ergebnisse erfunden. Für das
Samsung-Gerät ist `./gradlew :app:connectedDebugAndroidTest` auszuführen, sobald
es per ADB (Wireless-Debugging, paarweise verbinden) erreichbar ist.

**72-Stunden-Hardwaretest:** ausstehend/nicht ausgeführt. Reproduzierbarer
Plan: `docs/OFFLINE-72H-HARDWARE-TEST.md` (Phase 1–4, Protokollvorlagen,
Abnahmekriterien, Diagnose). Beschleunigte Tests ersetzen ihn nicht.


## Offline-Warteschlange: Aufbewahrung, Konfliktverwaltung, Export (P1, 27.12.2026)

Room-Schema v4 (`OfflineDatabase.kt`); Migrationen 1→2→3→4 sind additiv.

- **Keine automatische Löschung** von Konflikten/Ablehnungen mehr (früher 7 Tage).
  Entfernt werden nur bestätigte Buchungen mit Serverreceipt. Einzel-Löschung im
  DAO entfernt.
- **Status**: `pending`, `confirmed` (mit Receipt), `conflict` (zurückgehalten,
  nie automatisch gesendet – auch nicht nach Gerätefreigabe), `rejected`
  (deterministisch abgelehnt, bleibt mit Originalinhalt, Serverantwort, Grund).
- **Neue Felder**: `deviceId`, `conflictReason`, `resolvedAt`, `resolvedBy`,
  `resolutionNote`.
- **Terminal**: Sync-Chip zeigt `wartend · Konf. · abgel.`; Button „Ungeklärte
  Buchungen verwalten“ mit Übersicht (Datum/Uhrzeit, Buchungsart, Geräte-ID,
  Status, Fehler, Grund), Detailansicht (ändert nichts), „Als geprüft markieren“
  mit Pflicht-Prüfvermerk, Export (JSON + Teilen-Dialog), Speicherwarnungen.
- **Engine**: `OfflineSyncEngine` (unit-testbar über `QueueStore`),
  `SyncWorker` delegiert nur noch; `StorageGuard`/`DeviceStorage` (WARN < 50 MB,
  CRITICAL < 10 MB → keine Speicherung, keine Erfolgsbestätigung, keine Löschung).
- Details und Tests: `docs/OFFLINE_SYNC.md`.
