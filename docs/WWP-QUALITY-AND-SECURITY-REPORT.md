# WWP-NFC – Qualitäts- und Sicherheitsbericht

Stand: 25.12.2026
Basis: Branch `main`, Commit `82786c3` (P4: SQL-Kommentar aus der
Privilegienabfrage entfernen). Der CI-Lauf `51789700609` ist grün (8/8 Jobs).
Dieser Bericht wird als zusätzlicher Doku-Commit fortgeschrieben; Abschnitt F
dokumentiert die Runde 25.12.2026 (Android/Offline, P4 indirekte Rechte,
DMS-Tabelle, Docker). Die gültige Commit-ID steht im Git-Log.

Arbeitsauftrag: kritische Fehlerbehebung und Qualitätssicherung in WWP-NFC
(https://github.com/Xonni-star/WWP-NFC), startend vom aktuellen Stand von `main`.

## A. Zusammenfassung

Untersucht und geprüft wurde der aktuelle Code, die DMS-Audit-Pfade, die Datenbank-
Rechte, die CI-Konfiguration und die bestehenden Tests. Die Priorität 1 (DMS-Audit)
wurde vollständig umgesetzt und im verpflichtenden CI-Job nachgewiesen:

- **P1A – Audit-Tests verbindlich in CI:** eigener Job `dms-audit` mit isoliertem
  PostgreSQL, separater Migrations-/Eigentümerrolle und Laufzeitrolle, zwei
  isolierten Datenbanken, Migrationen, frischer Datenbank und Nachweis ohne
  stilles Skip. Lokal bleibt ein ausdrücklich gekennzeichneter optionaler
  Ein-Rollen-Modus (Skip nur mit Meldung, wenn keine CREATEDB/frische DB vorliegt).
- **P1B – Least-Privilege für das Audit:** `server/dms/dms-roles.js` trennt
  Eigentümer/Migration von der Laufzeitrolle. Die Laufzeitrolle ist nicht
  Eigentümerin und kein Superuser (auch nicht Mitglied einer Superuser-Rolle),
  hat auf `dms_audit` nur INSERT/SELECT und auf der Sequenz nur USAGE
  (kein UPDATE/setval, kein DELETE/TRUNCATE). `PUBLIC` hat keine Rechte mehr.
  Dual-Modus startet fail-closed; Ein-Rollen-Installationen bleiben nutzbar und
  melden sich als nicht getrennt. Doku und Umgebungsvariablen sind ergänzt.
- **P1C – Audit-Schreibfehler nicht mehr unsichtbar:** `writeAudit` gibt Fehler
  an den Aufrufer weiter (es schluckt sie nicht mehr). Kritische Änderungen schreiben den Audit-Eintrag atomar in derselben
  Transaktion (`writeAudit(tx)`), nicht protokollierende Aktionen nutzen
  `writeAuditSafe` mit sichtbarem Fehler. Neue Tests beweisen Throw/Rollback/
  Commit/sichtbare Fehlermeldung (4/4).
- **P4 – DMS-Ordnerzuweisung in der Oberfläche:** umgesetzt. Die DMS-Liste zeigt
  den aktuellen Ordner (Spalte "ORDNER") und einen "Ordner"-Button; das Dialog
  "Ordner zuordnen" listet alle Ordner plus "ohne Ordner", zeigt den aktuellen
  Stand und schreibt über `PUT /api/dms/documents/:id/folder` (serverseitig
  `authorize(..., 'edit')` geprüft; ungültige Ordner 400, nicht erlaubte
  Änderungen 404 ohne Änderung). Der Details-Dialog zeigt den Ordner und öffnet
  das Zuordnungs-Dialog; nach jeder Änderung wird die Liste neu geladen/gerendert.
  Browser-Tests `tests/browser/dms-folder-ui.test.js` (OU-001–OU-007) prüfen
  Zuweisen, Verschieben, Entfernen, aktuellen Stand, Fehleranzeige mit offenem
  Dialog, ungültigen Ordner (400) und fehlende Redaktionsrecht (404, unverändert);
  7/7 grün. Die bestehende Ordner-API-Testsuite ist 6/6, die DMS-UI 6/6; der
  Transaktions-Helper gibt das Work-Ergebnis zurück (behebt den Folder-PATCH-404),
  und die Testdaten geben dem Test-Administrator eine globale DMS-Bearbeitungs-
  Berechtigung für Dokumente ohne Mitarbeiter-/Objektzuordnung (synthetische
  Testdaten, isolierte Testdatenbank). Die Gruppe `dms-folder-ui` ist in run-all
  registriert.

Zusätzlich wurden im CI-Zyklus echte Fehler behoben, die den Nachweis blockierten:
Collationsfehler im rekursiven Superuser-CTE (durch JS-Walk ersetzt),
schema-qualifizierte Sequenzberechtigungen (korrektes Quoting), `hardenAuditTable`
auf einer Datenbank ohne `dms_audit` (sauber überspringen statt Fehler), der
Testimport von `separateAuditRoles`, eine fehlerhafte Destrukturierung im Test und
die TAP-Auswertung im CI-Schritt. Jeder Fix wurde durch einen neuen grünen Lauf
bestätigt.

P2 (Android Unit/Offline-Queue/CI-Build) ist umgesetzt und im CI grün;
P3 hat einen reproduzierbaren Docker-Manual-Ablauf (`docs/DOCKER-INTEGRATION.md`),
deren Lauf lokal nicht möglich ist; P4 indirekte PostgreSQL-Berechtigungen sind
umgesetzt und im CI grün; P6 umfasst die DMS-Tabelle/8 Spalten und DMV-001–006
im grünen Browser-CI. Offen sind Android-Hardware/Instrumentation/Offline-E2E,
der Docker-Manual-/CI-Docker-Lauf, die lokale Testdatenbereinigung mit erneutem
`npm test`, der vollständige P6-Checkliste/Penetrationstest, ein kontrollierter
Feldtest und der Report-/Commit-Abschluss (P9/P10); siehe D/F. Es wurden keine
Funktionen entfernt oder vereinfacht und keine Produktivdatenbanken/
Produktionszugangsdaten verändert.

## B. Änderungen

### P1A – Eigener CI-Testlauf für DMS-Audit
- **Dateien:** `.github/workflows/ci.yml` (Job `dms-audit`),
  `scripts/ci-dms-audit-setup.js` (Rollen/DBs/Env), 
  `test/dms-audit-hardening.test.js` (Rollen-/Frische-DB-/Required-Modus),
  `server/dms/dms-roles.js`, `server/index.js` (separate Migration-/Laufzeit-Pools).
- **Ursprung:** Die Audit-Tests wurden im Backend-Job übersprungen, weil keine
  Testdatenbank/kein Required-Modus vorlag; die Rechte waren nicht rollentrennend.
- **Korrektur:** Der Job erzeugt zwei Rollen (ohne SUPERUSER/CREATEDB) und zwei
  Datenbanken, startet die App kurz mit `MIGRATION_DATABASE_URL`/ `DATABASE_URL`,
  führt die Harness-Tests sequentiell aus und prüft, dass keine Tests übersprungen
  werden. Die Tests erzwingen im Required-Modus den Lauf mit separater Rolle und
  frischer Datenbank; lokal bleibt der optionalen Modus ausdrücklich gekennzeichnet.
- **Neuer Test:** `test/dms-audit-hardening.test.js` (3 Tests: Rechte/Laufzeitrolle,
  fehlende Tabelle, Serverstart auf frischer DB) und 
  `test/dms-audit-errors.test.js` (4 Tests: Throw/Rollback/Commit/sichtbar).
- **Ergebnis:** CI-Job `DMS-Audit-Hardening` **success**; im Log 3/3 und 4/4,
  **0 fehlgeschlagen, 0 übersprungen** (Required-Modus, Rollen, frische DB).
  Lokal (ohne CREATEDB/frische DB): 1 Pass + 2 explizit als optional übersprungen;
  die Fehler-Tests 4/4.

### P1B – Least-Privilege / Rollentrennung
- **Dateien:** `server/dms/dms-roles.js` (neu), `server/index.js`,
  `server/dms/dms-audit.js` (`REVOKE ALL` gegenüber PUBLIC),
  `docs/DMS-SECURITY.md`, `docs/DMS-DATABASE.md`.
- **Ursache:** Die Anwendung arbeitete mit einer Rolle, die auch Eigentümerin
  war bzw. direkte Schreibrechte auf dem Audit hatte; `hardenAuditTable` entzog
  nur teils Rechte gegenüber PUBLIC und lief vor den Migrationen.
- **Korrektur:** Migrationen/Eigentum laufen ideal mit `MIGRATION_DATABASE_URL`,
  die Laufzeit mit `DATABASE_URL`; nach den Migrationen werden PUBLIC-Rechte
  entzogen und die Laufzeitrolle auf INSERT/SELECT + Sequenz-USAGE begrenzt.
  Die Funktion prüft Eigentümer/Superuser/Mitgliedschaften, setzt die Rechte
  idempotent und verifiziert sie; Dual-Modus ist fail-closed, Ein-Rollen-Modus
  bleibt kompatibel und loggt die fehlende Trennung. `hardenAuditTable`
  überspringt eine fehlende Tabelle sauber.
- **Test:** CI-Dual-Modus (Migration als Owner, Laufzeit als `wwp_app`,
  frische DB) bestanden; lokaler Ein-Rollen-Start grün mit Warnung.
- **Doku:** Umgebungsvariablen, Provisionierung, Fail-closed-Verhalten und die
  Einschränkung des Ein-Rollen-Modus sind in `docs/DMS-SECURITY.md` und
  `docs/DMS-DATABASE.md` beschrieben; keine Zugangsdaten im Dokument.

### P1C – Audit-Schreibfehler / Atomarität
- **Dateien:** `server/dms/dms-audit.js` (`writeAudit` wirft, `writeAuditSafe`
  loggt und liefert `false`, `withAuditTransaction` Rollback/Commit),
  `server/dms/dms-router.js` (14× `writeAudit(tx)` für kritische Änderungen,
  10× `writeAuditSafe` für verweigerte/nicht kritische Aktionen),
  `test/dms-audit-errors.test.js` (neu, 4 Tests).
- **Ursache:** `writeAudit` schluckte Fehler nur in der Konsole; kritische
  Änderungen und Audit waren nicht gekoppelt; verweigerte Zugriffe waren nicht
  verlässlich protokolliert.
- **Korrektur:** Kein stilles Verschlucken mehr; kritische Änderungen + Audit
  in einer Transaktion; verweigerte Aktionen liefern ein sichtbares Ergebnis
  (`false`/Log), ohne die Geschäftslogik zu blockieren; der Fehlerhandler gibt
  keine internen SQL-Details an den Nutzer.
- **Test:** 4/4 (fehlendes Audit → Throw; Rollback bei Audit-Fehler; Commit
  zusammen; `writeAuditSafe` sichtbar/`false`). Im CI-Dual-Modus 4/4, 0 Skip.

### CI-Korrekturen nach erstem grünen Testlauf (Nachweis)
1. Rekursiver Superuser-CTE scheiterte mit C-Collation → JS-Walk über
   `pg_auth_members`; CI grün.
2. Schema-qualifizierte Sequenz wurde als ein Identifier gequotet
   (`"public.dms_audit_id_seq"`) → `quoteIdentifier` splittet Punkte; CI grün.
3. `hardenAuditTable` rufte `pg_get_serial_sequence` auf einer DB ohne Tabelle
   → Tabelle zuerst prüfen, dann Sequenz; frische DB-Test grün.
4. Test importierte `separateAuditRoles` aus dem falschen Modul → aus
   `dms-roles.js`; Dual-Modus-Test grün.
5. Destrukturierung `const [{ rows: ... }]` → `const { rows: ... }`;
   separater CI-Modus grün.
6. CI-Auswertung suchte `ℹ`, aber CI liefert TAP (`# tests/pass/...`) →
   Schritt grün bei 0 Skip.

## C. Testergebnisse (tatsächlich ermittelt)

| Testbereich | Anzahl Tests | Bestanden | Fehlgeschlagen | Übersprungen |
|---|---:|---:|---:|---:|
| Backend-Serialsuite lokal (`npm test`) | 331 | 321 | 8 (alle Backup-Module) | 2 |
| Backup/Restore (CI-Job, frische DB) | 30 | 30 | 0 | 0 |
| Backup/Restore (lokal, vor Browser-Lauf) | 30 | 30 | 0 | 0 |
| DMS-Audit-Hardening (CI Required) | 7 | 7 | 0 | 0 |
| DMS-Audit-Hardening (lokal optional) | 3 | 1 | 0 | 2 |
| P4 indirekte Rechte (CI-Job) | 1 Job grün, keine stillen Skips | 1 | 0 | 0 |
| Android Unit/Debug (Gradle JVM) | 26 | 26 | 0 | 0 |
| Android-Sync-Queue (Node) | 7 | 7 | 0 | 0 |
| Browser (CI-Job, Lauf `51789700609`) | 224 | 224 | 0 | 0 |
| Browser (lokaler Voll-Lauf, Zustand) | 224 | 218 | 6 | 0 |
| Docker-Integration | 0 (nicht ausgeführt) | 0 | 0 | 0 |

Hinweise:
- Der CI-Lauf `51789700609` (Code `82786c3`) ist grün; alle 8 Jobs
  (DMS P4, Android Unit/Debug, Backup/Restore, Backend, Dokumentation,
  DMS-Hardening, Browser, Android-Release) sind completed/green. Der Browser-
  Job lief 224/224; der Backup-Job 30/30; die DMS-Jobs ohne stillen Skip.
- Die 8 lokalen `npm test`-Fehler liegen ausschließlich in
  `test/backup-module.test.js` („1 in der Datenbank referenzierte
  Dokumentdatei fehlt in der Ablage“, ID b5be897d-…). Die geteilte lokale
  Testdatenbank enthält eine DMS-Dokumentzeile ohne Datei, die durch den
  vorherigen Browser-Lauf/Backup-Restore entstanden ist; der CI-Backup-Job
  mit frischer DB ist 30/30. Das ist ein Testdatenbank-/Isolationsproblem,
  kein Code-Bug; der lokale Lauf ist nach Bereinigung/frischer DB zu
  wiederholen. Die 2 lokalen Skips sind explizit gemeldet
  (dms-audit-hardening optionaler Ein-Rollen-/keine-CREATEDB-Modus,
  dms-audit-indirect ohne P4-Env).
- Der lokale Browser-Voll-Lauf `/tmp/browser-all3.log` lief nach dem
  unterbrochenen Vorgänger-Lauf mit 218/224 und 6 Fehlern
  (AB-001–004 Modal/DB, DP-003 null id, NG-006 suspend 409). Der CI-
  Browser-Job mit frischer DB ist 224/224; die 6 lokalen Fehler sind
  Zustands-/Umgebungsprobleme, keine Code-Regression, aber lokal nicht
  grün.
- Gradle JVM 26/26; `test/android-sync-queue.test.js` 7/7; Backup-Unit vor
  dem Browser-Lauf 30/30; Docker lokal nicht ausgeführt (kein Daemon/Rechte).

## D. Noch offene Punkte

- **P2 Android/Offline:** Unit-Tests/Debug-Build/Release-CI-Build grün
  (26 JVM, 7 Sync-Queue, Debug-APK, Release-Build CI). Offen: echtes
  Gerät/Emulator, Instrumentation/OfflineQueueStressTest, NFC-Hardware,
  signierter Release lokal (Release-CI grün), klare Trennung simuliert vs.
  echtes Gerät. Benötigt: Hardware-/Instrumentation-/Offline-E2E.
- **P3 Docker/Restore:** `docs/DOCKER-INTEGRATION.md` mit reproduzierbarem
  Manual-Ablauf ist neu; lokal kein Docker-Daemon/keine Rechte, kein
  CI-Docker-Job. Der vollständige Container-/Restore-/Persistenz-/Advisory-
  Lock-Test ist offen; statisch geprüft wurden Compose/Persistentes/Backup-
  Logik. CI-Backup 30/30 (frische DB); lokales `npm test` 8 Backup-Fehler
  durch Testdatenbank-Zustand (siehe C). Benötigt: Manual-/CI-Docker-Lauf
  und Aktualisierung dieses Berichts.
- **P5 Doku:** `docs/DOCKER-INTEGRATION.md` und dieser Report sind aktualisiert;
  der vollständige Sweep von `DMS-FINAL-REPORT`, `PRODUCTION`, `OFFLINE_SYNC`,
  `TESTING`, `ANDROID`, `ARCHITECTURE`, `DEVICE_SECURITY` (Zahlen, Status,
  Pfade, Links, offene Punkte) ist weiterhin nicht abschließend.
- **P6 Systematischer Sicherheitscheck:** DMS/P4 indirekte Rechte, Backup/
  Restore, Offline, UI/Android-Unit-Tests sind grün; die vollständige
  Checkliste (Auth/TOTP, Sessions, CSRF/Origin, Rollen, Geräte, API, SQLi,
  Validierung, Upload/Download, Traversal, Backup, DMS-Rechte, Offline, Logs,
  Fehler/DB) mit reproduzierbarem Test pro Befund und ein externer
  Penetrationstest sind offen. Kein externer Pentest wird behauptet.
- **P8 Vollständiger Testlauf:** CI-Lauf `51789700609` ist grün (8/8 Jobs,
  Browser 224/224, Backup 30/30, DMS-P4/Hardening ohne stillen Skip).
  Lokale `npm test` hat 8 Backup-Fehler durch Testdatenbank-Zustand; der
  lokale Lauf ist nach Bereinigung/frischer DB zu wiederholen. Die
  Vollständigkeit der lokalen Suite ist damit nicht durch 0 lokale Fehler
  bewiesen, der CI-Nachweis ist grün.
- **P9 Bericht:** Dieser Bericht wird nach dem Report-Commit/neuen Lauf
  final aktualisiert; der Report-Commit erzeugt einen neuen GitHub-Actions-
  Lauf.
- **P10 Abschluss/Push:** Code-Commits sind auf `main` gepusht
  (`82786c3` ist der letzte Code-Fix); Report/Docker-Manual werden
  committet/gepusht; die neue Laufkontrolle bleibt zu sehen.
- **Weitere Offen:** Docker lokal nicht verfügbar; Android-Hardware/
  Instrumentation/Offline-E2E; externer Pentest; kein kontrollierter
  Feldtest; keine Produktivdatenbank/-zugangsdaten verändert.

## E. Produktionsbewertung

- **Interner Test:** Der CI-Lauf `51789700609` ist grün (8/8 Jobs; Browser
  224/224, Backup 30/30, DMS P4/Hardening ohne stillen Skip, Backend,
  Android, Doku, Android-Release). Die automatisierten Nachweise dieser
  Runde sind belastbar; die lokale Serialsuite hat 8 Backup-Fehler durch
  die geteilte Testdatenbank (kein Code-Bug; CI-Backup 30/30) und ist
  nach Bereinigung/frischer DB zu wiederholen.
- **Kontrollierter Feldtest:** Nicht durchgeführt. Android-Hardware/
  Offline-E2E und ein Feldtest mit echten Daten fehlen; ein CI-Lauf ersetzt
  keinen Feldtest.
- **Produktiver Einsatz mit echten Daten:** Derzeit **nicht empfohlen**, bis
  Docker-Manual/Restore/Persistenz, Android-Hardware/Instrumentation/Offline-
  E2E, lokale Testdaten-/Wiederholung, systematischer Sicherheitscheck/
  Penetrationstest und ein kontrollierter Feldtest vorliegen. Der CI-Lauf
  allein ist kein Feld-/Hardware-/Sicherheitsnachweis.
- Es wurden keine erfundenen Testergebnisse, keine Hardwaretests und kein
  externer Penetrationstest behauptet; keine Produktivdatenbanken/-zugangsdaten
  wurden verändert.

## F. Runde 25.12.2026 – Android/Offline, P4 indirekte Rechte, DMS-Tabelle, Docker

Basis: `82786c3` (P4: SQL-Kommentar ...), CI-Lauf `51789700609` grün
(8/8 Jobs; Browser 224/224, Backup 30/30, P4/Hardening ohne stillen Skip).
Die vorherigen Läufe `51786664682` (P4/Hardening rot: Parametervertauschung)
und `51789169056` (P4/Hardening rot: `//`-SQL-Kommentar) sind durch
`89176f7`/`82786c3` behoben.

### F.1 Android/NFC/Offline
- `ScanPolicy.kt` (3-s-Duplikat, Nachrichten), `SyncBatchProcessor.kt`
  (Reihenfolge, 401/403/408/429/5xx, Ablehnung ohne stilles Löschen) als
  reine Logik; `SyncWorker` dünne Orchestrierung; `SecureTagReader`
  `java.util.Base64` (URL-safe/unpadded, Wire-kompatibel); `MainActivity`
  Duplikat-Guard.
- Tests: `TagIdentityTest` (+6), `ScanPolicyTest`, `SecureTagReaderTest`,
  `SyncBatchProcessorTest` neu; `test/android-sync-queue.test.js` auf die neue
  Architektur umgestellt (Retry/Ablehnung/Dao-Reject). Gradle JVM 26/26;
  Debug-APK ~8,1 MB; Release-CI-Build grün. Emulator/Hardware/
  Instrumentation/OfflineQueueStressTest lokal nicht ausgeführt.
- Begründung: Regeln ohne Android prüfbar; semantischer Fix 408/429-Retry;
  HMAC-Base64-Identität durch Tests.

### F.2 P4 indirekte PostgreSQL-Berechtigungen
- `server/dms/dms-roles.js`: `memberRoles` löst die Rollenkette per
  `pg_auth_members` auf; `effectiveAuditPrivileges` unioniert die Rechte;
  Eigentümer/Superuser über `pg_has_role` inkl. `INHERIT FALSE`; fail-closed
  beim Start.
- `test/dms-audit-indirect-privileges.test.js` neu; `scripts/ci-dms-audit-setup.js`
  legt isolierte `wachtwerk_audit_p4`/Rollen an und entfernt eine GRANT-Zeile
  auf eine nicht existierende Rolle; `.github/workflows/ci.yml` Job
  `dms-audit-indirect` mit Postgres 16, `DMS_AUDIT_REQUIRED=1`, Skip-Gate,
  Artefakt; `package.json` `--test-concurrency=1`.
- CI: P4/Hardening-Jobs grün; lokaler P4-Test skip ohne P4-Env (explizit).
- CI-Fehler/Reparaturen: `[sequence, role]` vs. `has_sequence_privilege(Rolle,
  Sequenz, Privileg)` → `role ... does not exist`; danach `//`-Kommentare im
  SQL → Syntaxfehler; beide korrigiert (`89176f7`, `82786c3`).

### F.3 DMS-Tabelle/UI (P6)
- `public/main-app.js` `colspan="7"`→`"8"`; `public/app.css` flex-wrap für
  Tabellenleiste/Filterzeile (137-px-Überlauf auf 390 px beseitigt);
  `tests/browser/dms-empty-table.test.js` DMV-001–006 (390/768/1366/1920,
  leerer Zustand, Zeile mit 8 Zellen, übrige Tabs); `run-all.js` registriert;
  `roles.test.js` ohne unnötigen `waitForURL`/401.
- Browser-CI 224/224; lokaler Voll-Lauf 218/224 mit 6 Zustandsfehlern
  (siehe C).

### F.4 Docker/Restore (P3)
- `docs/DOCKER-INTEGRATION.md` mit reproduzierbarem Manual-Ablauf (Stack,
  Migration, Testdaten, Upload/Prüfsumme, Backup, down/up, Restore, Neustart,
  Fehlerfälle, Advisory-Lock, Persistenz, Cleanup).
- Lokal nicht ausgeführt (kein Docker-Daemon/keine Rechte); kein CI-Docker-
  Job. Statisch geprüft: Compose/Persistentes/Backup-Logik; Backup-Unit vor
  dem Browser-Lauf 30/30; danach lokale Testdatenbank mit DMS-Dokumentzeile
  ohne Datei → 8 Backup-Fehler (C). CI-Backup-Job frische DB 30/30.

### F.5 CI/Testnachweise dieser Runde
- `npm test` lokal: 331/321/8 fail/2 skip; die 8 Fehler ausschließlich
  Backup-Module (geteilte Testdatenbank, Dokumentzeile ohne Datei); CI
  Backup 30/30 frische DB. Lokalen Lauf nach Bereinigung/frischer DB
  wiederholen.
- Gradle JVM 26/26; Android-Sync-Queue 7/7; Browser-CI 224/224; CI-Lauf
  `51789700609` 8/8 Jobs grün.
- Die 2 lokalen Skips sind explizit gemeldet (Hardening optionaler Modus,
  P4 ohne Env); kein stiller Skip.

### F.6 Offene Punkte / Produktionsbewertung
- Docker-Manual ausführen und Ergebnis aktualisieren; Android-Hardware/
  Instrumentation/Offline-E2E; lokale Testdaten bereinigen und `npm test`
  wiederholen; vollständiger P6-Checkliste/Penetrationstest; kontrollierter
  Feldtest; Report-Commit/neuer Lauf.
- Interner Test: CI grün; lokale 8 Backup-Fehler sind Testdatenbank-
  zustandbedingt (CI-Backup 30/30). Kontrollierter Feldtest: nicht durch-
  geführt. Produktiver Einsatz mit echten Daten: derzeit nicht empfohlen,
  bis die oben genannten Nachweise vorliegen. Der CI-Lauf allein ersetzt
  keine Feld-/Hardware-/Sicherheitsprüfung.
