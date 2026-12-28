# P1-Abschlussbericht: Datenverlust durch automatische Löschung von Offline-Buchungen

Datum: 27.12.2026 · Branch: `fix/offline-datenverlust-2026-12-27` (Basis `f998759`, main nach Merge PR #7)

## P1.1-Nachtrag (Portierung auf aktuellen `main`)

Datum: 2026-12-28 · Arbeitsbranch: `fix/p1-offline-device-failure-protection-mainline` · Basis: `origin/main` `ee3e200bb7c4e8c7d8e47d7c184add8f7d13b75c` (WWP-NFC).

- Export umfasst jetzt alle offenen/unbestätigten lokalen Datensätze (`pending`, `conflict`, `rejected`, `restored_quarantine`, bestätigte Zeilen ohne gültigen Receipt).
- Export v2 ist verschlüsselt (AES-256-GCM + PBKDF2-HMAC-SHA256) und manifest-integritätsgeprüft; v1-Import nur nach expliziter Bestätigung.
- Wiederherstellung importiert als `restored_quarantine` (kein normaler Sync, keine automatische Buchung, keine neue Operation-ID). Kollidierende Payloads bei gleicher Operation-ID werden abgewiesen.
- Room additiv auf v5 migriert (`originalStatus`, `restoredAt`, `quarantineReceiptJson`, `backupStatus`, Quarantäne-Versuchsmetadaten).
- Server-Quarantäne: `POST /api/time-tracking/terminal/quarantine/upload` (bestehende ECDSA-Device-Auth/Challenge, separater Pfad). Nur Quarantäne-DB, kein `time_tracking_events`, kein normaler Sync-Receipt, keine Gerätefreischaltung.
- Gesperrte/widerrufene Geräte können nur Quarantäne hochladen, nicht normal buchen/syncen.
- Admin-UI: Quarantäne-Liste + Prüfvermerk (rollen-/objektbereichsgeprüft), Export clientseitig.
- Nicht abgeschlossen / nicht behauptet: echte Hardwaretests, 72h-Offline, reale SAF-Anbieterprüfung, signierter Release, produktive Abnahme.

## 1. Ursprünglicher Fehler und Ursache

`SyncWorker.doWork()` löschte vor jedem Sync-Lauf:

```kotlin
val cutoff = System.currentTimeMillis() - 7L * 24 * 60 * 60 * 1000
dao.deleteOldConflicts(cutoff)   // DELETE ... WHERE status='conflict' AND createdAt < cutoff
dao.deleteOldRejected(cutoff)    // DELETE ... WHERE status='rejected' AND createdAt < cutoff
```

Ursache: Die 7-Tage-Bereinigung war als „kurz aufbewahren" für Terminal-Logs gedacht,
traf aber dieselbe Tabelle wie die Offline-Warteschlange. Dadurch verschwanden
Buchungen, die wegen Gerätesperre (401/403), Serverablehnung (400/404/409/422) oder
fehlender Synchronisation nicht verarbeitet waren, nach 7 Tagen **ohne Sicherung und
ohne Freigabe** – in einer Arbeitszeiterfassung ein P1-Datenverlust.

## 2. Betroffene Dateien

| Datei | Art |
|---|---|
| `android/app/src/main/java/.../offline/OfflineDatabase.kt` | Schema v4, DAO bereinigt, Migrationen als SQL-Listen |
| `.../offline/SyncWorker.kt` | delegiert an Engine, keine Löschung mehr |
| `.../offline/SyncQueue.kt` | Einreihung mit Speicherprüfung/Nachweis, Export/Restore/Prüfvermerk |
| `.../offline/SyncBatchProcessor.kt` | `conflictReason`/`serverResponse` bei Sperre/Ablehnung |
| `.../offline/QueueStore.kt` (neu) | Store-Abstraktion + `OfflineRetention` + `EnqueueResult` |
| `.../offline/OfflineSyncEngine.kt` (neu) | Ablauflogik (unit-testbar) |
| `.../offline/ConflictExport.kt` (neu) | Export, SHA-256-Prüfung, Restore, manuelle Bearbeitung |
| `.../offline/StorageGuard.kt` (neu) | Speicherwächter (WARN/CRITICAL) |
| `MainActivity.kt`, `res/layout/activity_main.xml`, `res/values/strings.xml` | Konfliktverwaltung, Export, Speicherwarnung |
| `android/app/build.gradle.kts` | Test-Deps `org.json:json:20240303`, `org.xerial:sqlite-jdbc:3.46.1.3` |
| `app/src/test/.../offline/OfflineDataRetentionTest.kt` (neu) | 21 Regressionstests |
| `app/src/test/.../offline/OfflineSchemaMigrationTest.kt` (neu) | 2 Migrationstests (echte SQLite-Datei) |
| `app/src/androidTest/.../OfflineQueueStressTest.kt` | `reject`-Aufruf an neue Signatur angepasst |

## 3. Durchgeführte Änderungen

- **Automatische Löschung vollständig entfernt**: `deleteOldConflicts`, `deleteOldRejected`
  und `deleteConflicts` sind gelöscht; die Einzel-Löschung `delete(operationId)` im DAO
  ebenfalls. Einziger DELETE ist `deleteConfirmed()` mit
  `status='confirmed' AND serverStatus='accepted' AND receiptId IS NOT NULL AND receiptId != ''`.
- **Aufbewahrung ohne Zeitbezug** (`OfflineRetention`): `pending`/`conflict`/`rejected`
  sind geschützt; `isAutoTransmittable` gilt nur für `pending`.
- **Konflikte 401/403**: alle offenen Buchungen werden als `conflict` mit
  `errorCode=device_not_authorized`, `conflictReason` (z. B. `device_blocked: Gerät
  gesperrt`, `device_revoked: …`), Serverantwort und `lastAttemptAt` gespeichert;
  `payloadJson`, `deviceId`, `sequenceNo`, `createdAt` bleiben unverändert. Ein
  erneuter Lauf sendet sie nicht (nicht `pending`); eine spätere Freigabe des Geräts
  verbucht sie nicht automatisch.
- **Ablehnungen 400/404/409/422**: `rejected` mit `errorCode`, `conflictReason`
  (Servermeldung), vollständige Serverantwort (`serverResponse`), Originalinhalt.
- **Retrybare Fälle** (202/204/408/429/5xx/Netzfehler): bleiben `pending`, gleiche
  `operationId`, `sequenceNo` unverändert.
- **Neuversuch nur nach Korrektur**: `ConflictActions.correctedRequeue` erzeugt eine
  **neue** Operation (`<originalId>-k<zeit>`, neuer `payload`, Notiz, Actor); das
  Original bleibt `rejected`/`conflict`. Notiz ist Pflicht.
- **Speicherwächter**: `StorageGuard.evaluate` (WARN < 50 MB, CRITICAL < 10 MB bzw.
  < 2× erwartete Zeilengröße); `DeviceStorage.assess` misst freien Speicher + Größe der
  Warteschlangen-DB (`…-wal/-shm/-journal`). Bei CRITICAL wird **nicht** gespeichert,
  es wird **nichts** gelöscht, und das Terminal meldet „nicht gespeichert“ (keine
  Erfolgsbestätigung). `SyncQueue.enqueueChecked` meldet `Stored` nur, wenn der
  Eintrag nach Abschluss nachweislich existiert (`exists(operationId) > 0`), sonst
  `Failed`/`StorageCritical`; `MainActivity` zeigt bei Fehlern die Fehlermeldung
  statt „Offline gespeichert“.
- **Idempotenz/Architektur erhalten**: Operation-ID-Primärschlüssel, Sequenzvergabe
  `insertWithNextSequence` (MAX+1 in einer Anweisung), WorkManager/`SyncScheduler`,
  `SyncBatchTransport`/`DefaultSyncBatchTransport`, ECDSA-Geräteauthentifizierung,
  NFC-Pfad unverändert.

## 4. Neue Datenbank- und Room-Migrationen

Room-Schema **3 → 4** (additiv, `OfflineDatabase.MIGRATION_3_4_SQL`):

```sql
ALTER TABLE pending_operations ADD COLUMN deviceId TEXT;
ALTER TABLE pending_operations ADD COLUMN conflictReason TEXT;
ALTER TABLE pending_operations ADD COLUMN resolvedAt INTEGER;
ALTER TABLE pending_operations ADD COLUMN resolvedBy TEXT;
ALTER TABLE pending_operations ADD COLUMN resolutionNote TEXT;
```

Bestehende Zeilen bleiben vollständig erhalten (im JVM-Test gegen echte SQLite-Datei
geprüft, inkl. Kette 1→4). `MIGRATION_1_2_SQL`/`MIGRATION_2_3_SQL` als Listen
herausgezogen (gleiches SQL wie vorher). Keine Spalte umbenannt, kein Wert verändert.

## 5. Implementierte Konfliktverwaltung

- **Terminal-Anzeige**: Chip `Sync: <wartend> wartend · <Konflikte> Konf. · <abgelehnt> abgel.`
  (rot bei Konflikten/Ablehnungen), zusätzlich Speicherwarnung im Statustext.
- **Button „Ungeklärte Buchungen verwalten“** (nur sichtbar bei Konflikten/Ablehnungen):
  Liste mit Datum/Uhrzeit, Buchungsart (aus `payloadJson`), Geräte-ID, Status
  (Konflikt/Abgelehnt), Fehlercode, Grund, ggf. Prüfvermerk.
- **Detailansicht**: Operation-ID, Status/Serverstatus, Erstellt/Letzter Versuch,
  Geräte-ID, Sequenz, Fehlercode, Grund, Receipt, vollständige Serverantwort,
  Originaldaten (formatiertes JSON), Prüfvermerk. Ansehen ändert nichts.
- **Manuelle Bearbeitung**: „Als geprüft markieren“ verlangt Prüfvermerk (Pflicht) und
  speichert `resolvedAt`/`resolvedBy`/`resolutionNote`; der Status bleibt
  `conflict`/`rejected`. Korrigierte Neubuchung über `SyncQueue.requeueCorrected`
  (Funktion + Tests; im Terminal bewusst nicht als freies JSON-Editierfeld).
- **Quarantäne**: ungeklärte Buchungen bleiben lokal in `conflict`/`rejected` und
  sind über Export (siehe 6.) an die Verwaltung übergebbar – auch bei gesperrtem
  Gerät, ohne die Geräteidentität wieder freizuschalten. Es gibt **keinen**
  automatischen Server-Upload aus der Quarantäne und **keine** automatische
  Umwandlung in bestätigte Arbeitszeit.

## 6. Export- und Wiederherstellungsverfahren

- Format `wwp-offline-conflict-export-v1` (JSON): `format`, `exportedAt`, `deviceId`,
  `count`, `integrity {algorithm: SHA-256, scope: entries, sha256}`, `entries` mit
  allen 16 Feldern je Buchung (inkl. `payloadJson`, Status, Zeiten, Fehlercode,
  Serverantwort, Geräte-ID, Konfliktgrund, Prüfvermerk).
- SHA-256 über die kanonische Serialisierung von `entries` (feste Schlüsselreihenfolge);
  `ConflictExport.verify` rechnet nach, prüft `count` und lehnt manipulierte oder
  strukturell falsche Exporte ab (Test).
- Export löscht nichts in der Warteschlange; Datei unter
  `Android/data/<paket>/files/Documents/konflikt-export/`, zusätzlich Teilen-Dialog.
- Wiederherstellung: `ConflictExport.restore` übernimmt nur offene Status, behält
  `operationId`/`sequenceNo`/Zeiten/Gründe, überspringt vorhandene Operation-IDs
  (keine Dubletten, auch nicht nach Bestätigung) und legt nie `confirmed` an;
  Konflikte/Ablehnungen bleiben nicht sendbar. Der Server dedupliziert zusätzlich
  über die Operation-ID.
- Zuordnung: `operationId` bleibt der Schlüssel; die korrigierte Neubuchung trägt den
  Ursprung in `resolutionNote` (`… zu <originalId> durch <actor>: <note>`).

## 7. Ausgeführte Tests mit tatsächlichen Ergebnissen

| Prüfung | Befehl | Ergebnis |
|---|---|---|
| Android-JVM-Unit-Tests | `./gradlew :app:testDebugUnitTest --no-daemon` | **67/67 grün** (OfflineDataRetentionTest 21, OfflineSchemaMigrationTest 2, SyncBatchProcessorTest 10, SyncBatchProcessorRegressionTest 16, bestehende NFC/Update 18), 0 skipped |
| Debug-Build | `./gradlew :app:assembleDebug --no-daemon` | **BUILD SUCCESSFUL**, `app-debug.apk` erzeugt |
| androidTest kompilieren | `./gradlew :app:compileDebugAndroidTestKotlin --no-daemon` | **BUILD SUCCESSFUL** |
| Instrumentationstests ausführen | `connectedDebugAndroidTest` | **nicht ausgeführt**: `adb devices` leer, kein AVD vorhanden, `/dev/kvm` nicht nutzbar (User nicht in `kvm`-Gruppe) – ehrlich offen |
| Backend-Tests (Zeiterfassung/Gerät) | `node --test test/time-tracking* …` | siehe `docs/WWP-TEST-RESULTS.md` |
| GitHub-CI | Pull Request #8 | **Lauf 52099845066 zu `f1e4959`: 9/9 Jobs grün** (Android unit tests and debug build, Android release build mit Produktionssignatur, Backend tests and syntax, Documentation consistency, Browser, Docker-Compose, DMS, Backup/Restore) |

Abdeckung der geforderten 15 Fälle (alle JVM-Tests, soweit nicht anders vermerkt):

| # | Fall | Test |
|---|---|---|
| 1 | Konflikt älter als 7 Tage bleibt | `conflictOlderThanSevenDaysRemains` |
| 2 | Abgelehnte Buchung älter als 7 Tage bleibt | `rejectedOlderThanSevenDaysRemains` + Quellcode-Wächter |
| 3 | Gerät gesperrt: alle Buchungen bleiben | `deviceBlockedKeepsAllBookingsAsConflictWithReason` |
| 4 | Gerät widerrufen: keine verloren | `deviceRevokedKeepsEveryBooking` |
| 5 | App-Neustart: Konflikte bleiben | `conflictsSurviveAppRestart` |
| 6 | > 7 Tage offline: Buchungen bleiben | `deviceOfflineLongerThanSevenDaysKeepsBookingsPending` |
| 7 | Erneute Freigabe: keine Auto-Verbuchung | `deviceReApprovedDoesNotAutoBookOldConflicts` |
| 8 | 422: Original + Fehler erhalten | `server422KeepsOriginalAndError` |
| 9 | 503: bleibt für Retry | `server503KeepsBookingForRetry` |
| 10 | Receipt: ordnungsgemäß abgeschlossen | `validReceiptConfirmsAndRemovesOnlyConfirmed`, `acceptedWithoutReceiptIsNotConfirmedAndNotRemoved` |
| 11 | Zwei identische Sync-Läufe: keine Doppelbuchung | `twoIdenticalSyncRequestsCreateNoDoubleBooking` |
| 12 | Export vollständig | `exportContainsAllRelevantInformation` |
| 13 | SHA-256 stimmt / Manipulation erkannt | `exportIntegrityCheckDetectsManipulation` |
| 14 | Kritischer Speicher: keine Löschung/falsche Bestätigung | `criticalStorageRefusesNewBookingWithoutDeletingOrFakingSuccess` |
| 15 | Room-Migration erhält Daten | `OfflineSchemaMigrationTest` (echte SQLite-Datei) |

## 8. Verbleibende Risiken

- **Kein Server-Quarantäne-Endpunkt**: Übergabe gesperrter Geräte erfolgt über Export
  (Datei/Teilen) an die Verwaltung. Ein authentifizierter Upload-Weg für gesperrte
  Geräte (ohne Freischaltung) ist nicht implementiert und in `OPEN_ISSUES` vermerkt.
- **Instrumentationstests** (Room/WorkManager auf Gerät) nicht ausgeführt – nur
  Kompilierung belegt; Room-Schema-Validierung zur Laufzeit (KSP-generierte
  Validator-Prüfung) ist durch den JVM-Test nicht abgedeckt.
- **72-h-Hardwaretest** weiter offen; echte Geräte-/Feldabnahme ausstehend.
- Speicherwächter nutzt freien Speicher des App-Datenverzeichnisses; andere
  Verbraucher (Logs, Updates) können den Wert zwischen Prüfung und Schreiben ändern –
  deshalb zusätzlich die Nachweisprüfung nach dem Insert.
- Manuelle Korrektur im Terminal ist auf Prüfvermerk + Funktions-API beschränkt
  (kein freies Editieren des Buchungs-JSON in der UI).

## 9. Git-Commit und Branch

- Branch: `fix/offline-datenverlust-2026-12-27` (ab `f998759`), Pull Request gegen `main`.
- Commits: `f1e4959` (P1-Fix, Tests, Doku/Berichte, Quellprüfungen) + Doku-Nachtrag CI-Lauf; `git log --oneline f998759..HEAD`.

## 10. Abschließende P1-Bewertung

**Behoben** (Code + Regressionstests + Debug-Build): Es gibt keine automatische oder
zeitbasierte Löschung nicht bestätigter Buchungen mehr; Konflikte und Ablehnungen
bleiben dauerhaft mit Originalinhalt, Grund und Serverantwort erhalten; eine
Gerätefreigabe verbucht alte Konflikte nicht; Export und SHA-256-Prüfung funktionieren;
die Room-Migration 3→4 erhält alle Datensätze; die 15 geforderten Fälle sind durch
ausgeführte JVM-Tests belegt. **Einschränkung**: Instrumentationstests auf
Gerät/Emulator und der 72-h-Hardwaretest stehen aus (kein Gerät/KVM verfügbar);
deren Lauf ist in `docs/WWP-OPEN-ISSUES-REPORT.md` festgehalten. Keine Änderung an
Produktion, Demo oder produktiven Daten.
