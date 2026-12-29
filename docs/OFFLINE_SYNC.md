# Offline-Synchronisierung

## Lokale Speicherung (Android, Room)

Tabelle `pending_operations` (`OfflineDatabase.kt`, Schema-Version 6):

| Feld | Zweck |
|---|---|
| `operationId` | unveränderliche ID je Scan |
| `sequenceNo` | fortlaufende Nummer in Scan-Reihenfolge |
| `payloadJson` | ursprüngliche Anfrage (Ausweis, Zeit, Aktion …) |
| `status` | `pending`, `confirmed` (nur mit Serverreceipt, wird dann entfernt), `conflict` (zurückgehalten, nie automatisch gesendet), `rejected` (deterministisch abgelehnt, bleibt erhalten), `restored_quarantine` (aus Export wiederhergestellt, manuell) |
| `errorCode`, `serverResponse`, `conflictReason` | Fehlercode, vollständige Serverantwort, Konflikt-/Ablehnungsgrund |
| `createdAt`, `lastAttemptAt`, `receiptId` | Nachvollziehbarkeit |
| `deviceId` | Geräte-ID zum Zeitpunkt der Buchung |
| `resolvedAt`, `resolvedBy`, `resolutionNote` | dokumentierte manuelle Prüfung (Änderung des Status findet dabei nicht statt) |
| `originalStatus`, `restoredAt` | ursprünglicher Status vor Ersatzgeräte-Import/Restore |
| `quarantineReceiptJson`, `backupStatus`, `quarantineLastAttemptAt`, `quarantineErrorCode` | Quarantänepfad (P1.1): `not_backed_up`, `centrally_backed_up`, `central_integrity_conflict`, `server_confirmed`, `manual_export_required`, `upload_response_invalid` (Retry) |
| `serverConfirmedEventId`, `serverConfirmedAt` | Serverbestätigung ausschließlich im Quarantänepfad (`already_server_confirmed`); Status, `receiptId` und `operationId` bleiben unverändert |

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

## Quarantäne-Upload (P1.1, separater Serverpfad)

- Zusätzlich zur normalen Synchronisation ruft `SyncWorker` `QuarantineSyncEngine`
  auf dem separaten Endpunkt `POST /api/time-tracking/terminal/quarantine/upload`
  auf (`TimeTrackingApi.uploadQuarantineBatch`, `DefaultQuarantineBatchTransport`).
  Der Upload nutzt die bereits registrierte Geräteidentität (Keystore/ECDSA,
  Challenge/Nonce) und kann keine normale Buchung, keinen normalen Receipt und
  keine Arbeitszeit erzeugen.
- Kandidaten (`PendingOperationDao.quarantineCandidates`, identisch im
  In-Memory-Teststore): lokal erzeugte `pending`/`conflict`/`rejected` und
  `confirmed` ohne gültigen Receipt, plus `backupStatus = server_confirmed`
  (idempotente Re-Validierung). Ausgeschlossen: `restored_quarantine`
  (Ersatzgerät), `manual_export_required` und bereits zentral gesicherte Zeilen.
- Jede Antwort wird vor der Markierung geprüft (atomar pro Batch, fail-closed):
  Operation-ID, Geräte-ID (Herkunft), SHA-256 (kanonische Payload-Prüfsumme,
  syntaktisch 64 Hex-Zeichen und gleich dem gesendeten Wert), bekannter
  `storageStatus` (`quarantined`, `integrity_conflict`,
  `already_server_confirmed`), gültige `quarantineId` bzw. bei
  `already_server_confirmed` zusätzlich `eventId` und
  `timeTrackingStatus = accepted`. Ein einzelner ungültiger/fehlender Receipt
  lehnt den ganzen Batch ab: keine Operation wird als erfolgreich markiert,
  alle Zeilen werden auf Retry gesetzt (`quarantineErrorCode`), der Lauf
  meldet `retryRequested`.
- Netzwerkfehler/Timeout (auch nach Server-Commit) bleibt ambig: Retry mit
  derselben Operation-ID; der Server dedupliziert über Operation-ID und Inhalt.
  Erfolg wird nie auf Vermutung gesetzt.
- `already_server_confirmed` ändert nur Quarantäne-/Serverbestätigungsmetadaten
  (`backupStatus`, `serverConfirmedEventId`, `serverConfirmedAt`,
  `quarantineReceiptJson`): kein neuer Buchungs-Receipt, lokaler Status und
  Original-Operation-ID bleiben, Wiederholung ist idempotent, nichts wird
  gelöscht.
- `integrity_conflict` wird als `central_integrity_conflict` gespeichert und
  nicht automatisch erneut hochgeladen (manuelle Prüfung).
- 401/403 ⇒ `manual_export_required` (verschlüsselter Manuell-Export); alle
  anderen Fehler ⇒ Retry.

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

`SyncQueue.exportConflicts` schreibt `wwp-offline-konflikte-<zeit>.json` unter
`Android/data/<paket>/files/Documents/konflikt-export/` und öffnet zusätzlich
den Teilen-Dialog (JSON als Text). Der Export löscht **nichts** in der Warteschlange.

Format `wwp-offline-conflict-export-v1`:

```json
{ "format": "wwp-offline-conflict-export-v1", "exportedAt": 1798…, "deviceId": "…",
  "count": 2, "integrity": { "algorithm": "SHA-256", "scope": "entries", "sha256": "…" },
  "entries": [ { "operationId", "payloadJson", "status", "createdAt", "lastAttemptAt",
                 "errorCode", "deviceStatus", "serverStatus", "receiptId", "sequenceNo",
                 "serverResponse", "deviceId", "conflictReason", "resolvedAt",
                 "resolvedBy", "resolutionNote" } ] }
```

- `integrity.sha256` = SHA-256 über die kanonische Serialisierung von `entries`
  (feste Schlüsselreihenfolge, kompakt) – `ConflictExport.verify` rechnet sie nach,
  prüft `count` und lehnt manipulierte/defekte Exporte ab.
- Wiederherstellung (Gerätewechsel/Neuinstallation): `ConflictExport.restore`
  übernimmt nur offene Status (`pending`, `conflict`, `rejected`), behält
  `operationId`, `sequenceNo`, Zeitpunkte und Gründe, legt **nie** einen
  bestätigten Eintrag an, macht aus Konflikten/Ablehnungen **kein** `pending`
  und überspringt vorhandene Operation-IDs (keine Dubletten; eine bereits
  bestätigte Buchung wird nicht neu angelegt – der Server dedupliziert zusätzlich
  über die Operation-ID).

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
+ Teilen-Dialog, siehe oben) und, wenn ein kryptografisch registrierter Schlüssel
vorliegt, die bereits lokal persistierten Operationen über den separaten
Quarantänepfad sichern (`QuarantineSyncEngine`, siehe oben) – ohne die
Geräteidentität für normale Buchungen freizuschalten. Ungeprüfte Buchungen
werden nie automatisch als bestätigte Arbeitszeit verbucht; die Verwaltung
prüft und bearbeitet die Datensätze (Prüfvermerk/Korrektur, siehe oben).
Ohne registrierten Schlüssel ist kein Upload möglich – dafür bleibt der
verschlüsselte Manuell-Export der Weg.

## Room-Migrationen

| Version | Inhalt |
|---|---|
| 1 → 2 | `deviceStatus`, `serverStatus`, `receiptId` |
| 2 → 3 | `sequenceNo`, `serverResponse` |
| 3 → 4 | `deviceId`, `conflictReason`, `resolvedAt`, `resolvedBy`, `resolutionNote` (additiv, bestehende Datensätze bleiben erhalten) |
| 4 → 5 | `originalStatus`, `restoredAt`, `quarantineReceiptJson`, `backupStatus` (Default `not_backed_up`), `quarantineLastAttemptAt`, `quarantineErrorCode` (Quarantäne-/Ersatzgeräte-Metadaten) |
| 5 → 6 | `serverConfirmedEventId`, `serverConfirmedAt` (Serverbestätigung ausschließlich im Quarantänepfad) |

Die SQL-Listen liegen zentral in `OfflineDatabase.MIGRATION_*_SQL` und werden im
JVM-Test `OfflineSchemaMigrationTest` gegen eine echte SQLite-Datei ausgeführt
(3 → 4, 4 → 5, 5 → 6, 1 → 4 und 1 → 6; alle Zeilen/Felder unverändert,
neue Spalten bei Altbeständen leer bzw. mit Schema-Default).

## Zeitstempel

Die Client-Zeit wird übernommen, aber der Server setzt die effektive Zeit und
prüft die Schichtzuordnung; Gerätezeit allein ist nicht verbindlich.

## Tests

Automatisiert (JVM-Unit, ohne Gerät) - lokal ausgeführt, alle grün (90 Tests gesamt):

- `SyncBatchProcessorTest` (10): Bestätigung mit Receipt, Teilerfolg,
  deterministische Ablehnung, fehlende Ergebniszeile, leere Antwort,
  Gerätesperre, unbekannte IDs, 408/429, Receipt-Fallback.
- `SyncBatchProcessorRegressionTest` (16): u. a. akzeptiert ohne Receipt wird
  nicht bestätigt; Dublett; wiederholte Zeilen; 202/204/ambig; Statusmatrix
  400/404/409/422 vs. 408/429/5xx; gemischte Fälle.
- `OfflineDataRetentionTest` (39): 7-Tage-Fälle (Konflikt/Ablehnung bleiben),
  Quellcode-Wächter (keine zeitbasierte Löschung, genau ein DELETE für
  bestätigt+Receipt), Gerät gesperrt 403 / widerrufen 401 (alle Buchungen als
  Konflikt mit Grund/Serverantwort/Originalinhalt), App-Neustart, 45 Tage offline,
  erneute Freigabe ohne Auto-Verbuchung, 422 (Original+Fehler), 503 (Retry),
  Receipt (nur bestätigt mit Receipt entfernt), accepted ohne Receipt,
  Idempotenz zweier identischer Sync-Läufe, Exportvollständigkeit, SHA-256-Prüfung
  + Manipulationserkennung, Restore ohne Dubletten und ohne Bestätigung,
  kritischer/knapper Speicher (keine Löschung, keine falsche Erfolgsmeldung),
  Prüfvermerk, korrigierte Neubuchung als neue Operation.
- Quarantäne-Tests (18 in derselben Klasse, inkl. korrigiertes Fixture):
  gültiger Receipt (zentral gesichert, kein Buchungsreceipt, Status unverändert),
  falsche Geräte-ID, falsche Operation-ID, falsche/malformed SHA-256,
  fehlende Event-ID, fehlende Quarantäne-ID, unbekannter Status, doppelter
  Receipt, fehlender Receipt, leere/beschädigte Antwort, Netzwerkabbruch nach
  Server-Commit (Retry, keine Erfolgsmarkierung, anschließende Wiederherstellung),
  401/403 (Manuell-Export), atomarer Batch (ein ungültiger Receipt markiert
  keine Operation), wiederholter Upload nach Neustart (idempotent, kein Duplikat),
  `integrity_conflict` (Konflikt statt Buchung), `already_server_confirmed`
  ohne `accepted` (Retry) sowie
  `alreadyServerConfirmedFromQuarantineDoesNotChangeLocalBookingStatus` mit
  gültigem JSON-Fixture (vor dem Engine-Aufruf per `JSONObject` geprüft) und
  zweitem Durchlauf (Invarianten: kein neuer Receipt, Status/Operation-ID
  unverändert, nur Metadaten, nichts gelöscht).
- `OfflineSchemaMigrationTest` (7): Migration 3 → 4, 4 → 5 (Quarantäne-Spalten),
  5 → 6 (Serverbestätigungs-Spalten, Status/Receipt unverändert), 1 → 4 und
  1 → 6 gegen echte SQLite-Datei (Tabellen per `sqlite-jdbc`): alle Zeilen/Felder
  erhalten, neue Spalten leer und beschreibbar, Spaltenanzahl der Kette 1 → 6.
- Bestehende Tests (NFC/Update, 18): unverändert grün.

Debug-Build: `:app:assembleDebug` erfolgreich (app-debug.apk erzeugt).

Instrumented (echt Room/Queue/WorkManager, Fake-Transport) - kompilieren
(`compileDebugAndroidTestKotlin` grün), **nicht ausgeführt**: kein Emulator/AVD
mit KVM-Zugriff und kein Gerät angeschlossen (`adb devices` leer):

- `SyncOfflineIntegrationTest`, `OfflineQueueStressTest`.

Ein echter 72-Stunden-Hardwaretest steht aus; der reproduzierbare Plan ist in
`docs/OFFLINE-72H-HARDWARE-TEST.md` dokumentiert.
