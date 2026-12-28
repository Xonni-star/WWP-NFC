# Offline-Synchronisierung

## Lokale Speicherung (Android, Room)

Tabelle `pending_operations` (`OfflineDatabase.kt`, Schema-Version 5):

| Feld | Zweck |
|---|---|
| `operationId` | unveränderliche ID je Scan |
| `sequenceNo` | fortlaufende Nummer in Scan-Reihenfolge |
| `payloadJson` | ursprüngliche Anfrage (Ausweis, Zeit, Aktion …) |
| `status` | `pending`, `confirmed` (nur mit Serverreceipt, wird dann entfernt), `conflict` (zurückgehalten), `rejected` (deterministisch abgelehnt), `restored_quarantine` (wiederhergestellt, nur manuelle Prüfung/Quarantäne, nie normaler Sync) |
| `errorCode`, `serverResponse`, `conflictReason` | Fehlercode, vollständige Serverantwort, Konflikt-/Ablehnungsgrund |
| `createdAt`, `lastAttemptAt`, `receiptId` | Nachvollziehbarkeit |
| `deviceId` | Geräte-ID zum Zeitpunkt der Buchung |
| `resolvedAt`, `resolvedBy`, `resolutionNote` | dokumentierte manuelle Prüfung |
| `originalStatus`, `restoredAt` | ursprünglicher Status und Wiederherstellungszeitpunkt |
| `quarantineReceiptJson`, `backupStatus` | Quarantäne-Receipt / lokaler Sicherungsstatus (Quarantäne-Receipt ist keine Arbeitszeitbestätigung) |
| `quarantineLastAttemptAt`, `quarantineErrorCode` | letzter Quarantäne-Übertragungsversuch |

Die Datenbank liegt im privaten App-Speicher; sie ist über `allowBackup=false`
von Geräte-Backups ausgeschlossen.

## Synchronisierung (`SyncWorker`, WorkManager)

- Läuft periodisch (15 min) und zusätzlich sofort nach einer Offline-Buchung
  (`SyncScheduler`).
- Verarbeitet strikt nach `sequenceNo` – eine spätere Buchung wird nicht vor
  einer offenen früheren verarbeitet.
- Batch an `POST /terminal/sync/batch`; der Server ist idempotent über
  Operation-ID und Sync-Receipts.
- Antworten werden über `operationId` eindeutig der Operation zugeordnet.

## Aufbewahrungsregeln (P1: kein stillschweigender Datenverlust)

- **Es gibt KEINE zeitbasierte Löschung** von `pending`, `conflict` oder `rejected`
  (früher wurden Konflikte und Ablehnungen nach 7 Tagen gelöscht – entfernt).
- Aus der Warteschlange entfernt werden nur `confirmed`-Zeilen mit
  `serverStatus = accepted`, gesetztem `receiptId` und nichtleerem Receipt
  (`deleteConfirmed()`, einziger DELETE-Befehl; `OfflineRetention.isRemovable`).
- `conflict` und `rejected` werden nie automatisch gesendet (`OfflineRetention.isAutoTransmittable`
  gilt nur für `pending`) – auch nicht nach späterer Gerätefreigabe.
- `SyncWorker` ruft nur noch `OfflineSyncEngine.runOnce` auf; eine Einzel-Löschung
  (`delete(operationId)`) existiert im DAO nicht mehr.

## Konfliktmanagement

Die Bewertung liegt in `SyncBatchProcessor.plan` (rein, ohne Android/Room/OkHttp)
und ist unit-getestet; der Ablauf (Engine) in `OfflineSyncEngine.runOnce`
(`QueueStore`-Abstraktion, Produktion: `RoomQueueStore(dao)`).

| Ergebnis | Verhalten |
|---|---|
| 2xx mit `status=accepted` oder `duplicate` **und** Receipt (`eventId`) | wird als `confirmed` markiert (Receipt gespeichert) und danach aus der Warteschlange entfernt |
| 2xx mit `accepted`/`duplicate`, aber **ohne** Receipt | **keine** Bestätigung: bleibt `pending` (`missing_receipt`) und wird erneut gesendet; der nächste Versuch soll Dublett + Receipt liefern |
| wiederholte Ergebniszeile für dieselbe Operation-ID | nur die erste Zeile wird bewertet (Dedupe); keine zweite Bestätigung |
| unbekannte Operation-ID | wird ignoriert: bestätigt nichts und zählt nicht als bearbeitet; fehlt eine bekannte Operation, wird der Batch wiederholt |
| 202/204 oder anderes 2xx ohne Bestätigungsstatus (z. B. `queued`) | **ambig**: bleibt `pending` (`ambiguous_status`), wird erneut gesendet – nie als Ablehnung oder Erfolg |
| 408/429/5xx (500/502/503/504) | transient: bleibt `pending` (`server_error`), Retry mit Backoff, gleiche Operation-ID |
| 400/404/409/422 | deterministisch abgelehnt: `rejected` mit `errorCode`, `conflictReason` (Servermeldung/Code), vollständiger Serverantwort und unverändertem `payloadJson`; bleibt dauerhaft erhalten, kein automatischer Neuversuch |
| 401/403 (Gerät gesperrt/widerrufen) | alle betroffenen Operationen werden als `conflict` mit `device_not_authorized`, Grund (`device_blocked: …`, `device_revoked: …`), Serverantwort und Zeitpunkt zurückgehalten; Sync stoppt (`failure`), nichts wird gelöscht oder erneut gesendet; auch nach erneuter Freigabe bleiben sie Konflikt (kein automatisches Verbuchen) |
| leere Ergebnismenge / Antwort nach Server-Commit vor Antwort | Batch bleibt unvollständig → Retry; ein späteres Dublett mit Receipt bestätigt genau einmal und erzeugt keine zweite Buchung |

Der Batch gilt nur dann als abgeschlossen, wenn jede lokale Operation eine
Ergebniszeile hat, erfolgreich bestätigt (mit Receipt) oder deterministisch
abgelehnt ist. Fehlende Zeilen oder Retry-Vorschläge führen zu `shouldRetry`.

## Gerätewiderruf während Offline-Zeit

Der Server prüft bei jeder Synchronisierung die Gerätefreigabe. Ein gesperrtes
oder widerrufenes Gerät erhält 401/403 – pro Operation oder als HTTP-Fehler. In
beiden Fällen werden die betroffenen (bei HTTP-Fehler: alle offenen) Operationen
als `conflict` zurückgehalten statt gelöscht; der Worker endet mit `failure`
(keine stille Erfolgsmeldung). Die Buchungen bleiben für die Prüfung
nachvollziehbar; eine spätere Freigabe des Geräts macht sie **nicht** wieder
sendbar.

## Konfliktverwaltung am Terminal

- Sync-Chip zeigt jederzeit `Sync: <wartend> · <Konflikte> Konf. · <abgelehnt> abgel.`
  (rot bei Konflikten/Ablehnungen) und zusätzlich einen Speicherhinweis.
- Button **„Ungeklärte Buchungen verwalten“** (nur sichtbar, wenn Konflikte oder
  Ablehnungen vorliegen) öffnet die Übersicht: Datum/Uhrzeit, Buchungsart,
  Geräte-ID, Status, Fehlercode, Grund, ggf. Prüfvermerk.
- Detailansicht je Buchung: Operation-ID, Status/Serverstatus, Erstellt/Letzter
  Versuch, Geräte-ID, Sequenz, Fehlercode, Grund, Receipt, vollständige
  Serverantwort, Originaldaten (JSON), Prüfvermerk.
- **Ansicht ändert nichts**: bloßes Öffnen/Ansehen entfernt keine Konfliktmarkierung.
- **Als geprüft markieren** (Pflicht-Prüfvermerk): setzt `resolvedAt`,
  `resolvedBy`, `resolutionNote`; Status bleibt `conflict`/`rejected`
  (`ConflictActions.markReviewed`).
- **Korrigierte Neubuchung** (`ConflictActions.correctedRequeue`,
  `SyncQueue.requeueCorrected`): nur mit geändertem Inhalt, Prüfvermerk und
  **neuer Operation-ID** (`<original>-k<zeit>`); das Original bleibt als
  `rejected`/`conflict` erhalten. Es gibt keine stille Umwandlung in eine
  bestätigte Buchung.

## Export, Integritätsprüfung und Wiederherstellung

`SyncQueue.exportConflicts` exportiert **alle offenen/unbestätigten lokalen Datensätze** (`pending`, `conflict`, `rejected`, `restored_quarantine` sowie bestätigte Zeilen ohne gültigen Server-Receipt) als verschlüsselte Datei (`.wwpnfc`). Der Export löscht **nichts** in der Warteschlange.

Aktuelles Format: `wwp-offline-conflict-export-v2` (AES-256-GCM, PBKDF2-HMAC-SHA256, SHA-256-Manifest über Metadaten + Einträge). Das Wiederherstellungsgeheimnis wird nicht in der Datei gespeichert.

Legacy-Import: `wwp-offline-conflict-export-v1` (unverschlüsselt, nur Eintrags-Hash) wird nur nach expliziter Bestätigung und Integritätsprüfung importiert.

Wiederherstellung: Import prüft Verschlüsselung/Integrität, Pflichtfelder, Anzahl, Operation-ID/Device-Zuordnung und lehnt abweichende Payloads für dieselbe Operation-ID ab. Importierte Datensätze werden als `restored_quarantine` gespeichert (nicht sendbar im normalen Sync, keine automatische Buchung, keine neue Operation-ID). Bereits serverbestätigte Operationen werden erkannt und nicht neu angelegt.

## Zentrale Quarantäne (Server)

Separater Endpoint `POST /api/time-tracking/terminal/quarantine/upload` (ECDSA-Device-Challenge wie normale Terminalanfragen, eigener Zielpfad). Er speichert ausschließlich in `time_tracking_quarantine_*`-Tabellen. **Keine** Inserts in `time_tracking_events`, **keine** normalen Sync-Receipts, **keine** Gerätefreischaltung/-aktivierung. Antwort ist eine Quarantäne-Speicherbestätigung, keine Arbeitszeitbestätigung.

Gesperrte/widerrufene Geräte dürfen nur diesen Quarantänepfad nutzen; normale Buchungs-/Sync-Endpunkte bleiben gesperrt. Gleiche Operation-ID + gleicher Payload-Hash = idempotent. Gleicher Operation-ID + abweichender Hash = Integritätskonflikt, kein Überschreiben.

## Speicherwächter

`StorageGuard.evaluate(freeBytes, queueBytes, pendingCount)` (Gerät:
`DeviceStorage.assess`):

| Stufe | Bedingung | Verhalten |
|---|---|---|
| `WARN` | < 50 MB frei | Buchung wird gespeichert, Chip/Status warnen („Speicher wird knapp …“) |
| `CRITICAL` | < 10 MB frei oder < 2 × erwartete Zeilengröße | **keine Speicherung** neuer Offline-Buchungen, klare Fehlermeldung („nicht gespeichert“), keine Erfolgsbestätigung; es werden **keine** alten Buchungen gelöscht |

Eine Offline-Buchung gilt nur dann als gespeichert, wenn der Datenbankeintrag
nachweislich existiert (`SyncQueue.enqueueChecked`: Insert + Existenzprüfung;
Rückgabe `Stored`/`Duplicate`/`StorageCritical`/`Failed`; bei `StorageCritical`/
`Failed` zeigt das Terminal eine Fehlermeldung statt „Offline gespeichert“).

## Quarantäne bei gesperrtem Gerät

Ein gesperrtes/widerrufenes Gerät kann weiterhin **exportieren** (lokaler Export
+ Teilen-Dialog, siehe oben). Der Export ist der separat autorisierte Weg zur
Übermittlung an die Verwaltung, ohne die Geräteidentität wieder für normale
Buchungen freizuschalten. Ein automatischer Server-Upload aus der Quarantäne
existiert nicht; ungeprüfte Buchungen werden nie automatisch als bestätigte
Arbeitszeit verbucht. Die Verwaltung prüft und bearbeitet die exportierten
Datensätze (Prüfvermerk/Korrektur, siehe oben).

## Room-Migrationen

| Version | Inhalt |
|---|---|
| 1 → 2 | `deviceStatus`, `serverStatus`, `receiptId` |
| 2 → 3 | `sequenceNo`, `serverResponse` |
| 3 → 4 | `deviceId`, `conflictReason`, `resolvedAt`, `resolvedBy`, `resolutionNote` (additiv, bestehende Datensätze bleiben erhalten) |

Die SQL-Listen liegen zentral in `OfflineDatabase.MIGRATION_*_SQL` und werden im
JVM-Test `OfflineSchemaMigrationTest` gegen eine echte SQLite-Datei ausgeführt
(3 → 4 und 1 → 4).

## Zeitstempel

Die Client-Zeit wird übernommen, aber der Server setzt die effektive Zeit und
prüft die Schichtzuordnung; Gerätezeit allein ist nicht verbindlich.

## Tests

Automatisiert (JVM-Unit, ohne Gerät) - lokal ausgeführt, alle grün (67 Tests gesamt):

- `SyncBatchProcessorTest` (10): Bestätigung mit Receipt, Teilerfolg,
  deterministische Ablehnung, fehlende Ergebniszeile, leere Antwort,
  Gerätesperre, unbekannte IDs, 408/429, Receipt-Fallback.
- `SyncBatchProcessorRegressionTest` (16): u. a. akzeptiert ohne Receipt wird
  nicht bestätigt; Dublett; wiederholte Zeilen; 202/204/ambig; Statusmatrix
  400/404/409/422 vs. 408/429/5xx; gemischte Fälle.
- `OfflineDataRetentionTest` (21, neu): 7-Tage-Fälle (Konflikt/Ablehnung bleiben),
  Quellcode-Wächter (keine zeitbasierte Löschung, genau ein DELETE für
  bestätigt+Receipt), Gerät gesperrt 403 / widerrufen 401 (alle Buchungen als
  Konflikt mit Grund/Serverantwort/Originalinhalt), App-Neustart, 45 Tage offline,
  erneute Freigabe ohne Auto-Verbuchung, 422 (Original+Fehler), 503 (Retry),
  Receipt (nur bestätigt mit Receipt entfernt), accepted ohne Receipt,
  Idempotenz zweier identischer Sync-Läufe, Exportvollständigkeit, SHA-256-Prüfung
  + Manipulationserkennung, Restore ohne Dubletten und ohne Bestätigung,
  kritischer/knapper Speicher (keine Löschung, keine falsche Erfolgsmeldung),
  Prüfvermerk, korrigierte Neubuchung als neue Operation.
- `OfflineSchemaMigrationTest` (2, neu): Migration 3 → 4 und 1 → 4 gegen echte
  SQLite-Datei (Tabellen per `sqlite-jdbc`): alle Zeilen/Felder erhalten, neue
  Spalten leer und beschreibbar.
- Bestehende Tests (NFC/Update, 18): unverändert grün.

Debug-Build: `:app:assembleDebug` erfolgreich (app-debug.apk erzeugt).

Instrumented (echt Room/Queue/WorkManager, Fake-Transport) - kompilieren
(`compileDebugAndroidTestKotlin` grün), **nicht ausgeführt**: kein Emulator/AVD
mit KVM-Zugriff und kein Gerät angeschlossen (`adb devices` leer):

- `SyncOfflineIntegrationTest`, `OfflineQueueStressTest`.

Ein echter 72-Stunden-Hardwaretest steht aus; der reproduzierbare Plan ist in
`docs/OFFLINE-72H-HARDWARE-TEST.md` dokumentiert.
