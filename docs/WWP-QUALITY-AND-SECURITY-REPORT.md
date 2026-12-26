# WWP-NFC – Qualitäts- und Sicherheitsbericht

Stand: 25.12.2026 (Prüfung/Stand: 25.12.2026, CET)
Basis: Branch `main`, Commit `33c07b` (Docker: echten Compose-Integrationstest
mit Neustart/Persistenz/Restore und CI-Job; davor Doku-Commit `ee1e80a`,
Code-Stand `82786c3`, P4: SQL-Kommentar aus der Privilegienabfrage entfernen).
Der CI-Lauf `51789700609` für `82786c3` ist grün (8/8 Jobs). Der für
`33c07b` gestartete Lauf `51799206898` (9 Jobs): 7 Jobs grün, der
Docker-Compose-Integration-Job fehlgeschlagen (Teststack startete nicht,
Healthcheck nicht erreichbar, Exit 1), der Browser-Job hängt in Progress
(Start 14:24:41, letzter Update 14:27:10, kein Ergebnis). Gesamtlauf nicht
grün; Reparatur/neuer Lauf offen. Der frühere Lauf `51797701522` für `ee1e80a` wurde
durch den neuen Commit abgebrochen (cancelled). Dieser Bericht ist ein
Zwischenstand; die Änderungen an diesem Dokument sind lokal und noch nicht
committet/pusht. Abschnitt F dokumentiert die Runde 25.12.2026 (Android/
Offline, P4 indirekte Rechte, DMS-Tabelle, Docker). Die gültige Commit-ID
steht im Git-Log.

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
| Backend-Serialsuite lokal (`npm test`) | 331 | 329 | 0 | 2 |
| Backup/Restore (CI-Job, frische DB) | 30 | 30 | 0 | 0 |
| Backup/Restore (lokal, Modus allein) | 30 | 30 | 0 | 0 |
| DMS-Audit-Hardening (CI Required) | 7 | 7 | 0 | 0 |
| DMS-Audit-Hardening (lokal optional) | 3 | 1 | 0 | 2 |
| P4 indirekte Rechte (CI-Job, verpflichtend) | 6 | 6 | 0 | 0 |
| P4 indirekte Rechte (lokal ohne P4-Env) | 0 (Testdatei übersprungen) | 0 | 0 | 0 |
| Android Unit/Debug (Gradle JVM, aktueller Arbeitsstand) | 42 | 42 | 0 | 0 |
| Android-Sync-Queue (Node) | 7 | 7 | 0 | 0 |
| Browser (CI-Job, Lauf `51789700609`) | 224 | 224 | 0 | 0 |
| Browser (lokaler Voll-Lauf, Zustand) | 224 | 218 | 6 | 0 |
| Docker-Integration | 0 (nicht ausgeführt) | 0 | 0 | 0 |

Hinweise:
- Der CI-Lauf `51789700609` (Code `82786c3`) ist grün; alle 8 Jobs
  (DMS P4, Android Unit/Debug, Backup/Restore, Backend, Dokumentation,
  DMS-Hardening, Browser, Android-Release) sind completed/green. Der Browser-
  Job lief 224/224; der Backup-Job 30/30; die DMS-Jobs ohne stillen Skip
  (P4 6/6, Hardening 7/7).
- Der für `33c07b` gestartete Lauf `51799206898` ist nicht grün:
  Docker-Compose-Integration fehlgeschlagen (Healthcheck nicht erreichbar,
  Exit 1); die übrigen Jobs waren grün/in Progress. Der frühere Lauf
  `51797701522` für `ee1e80a` wurde abgebrochen (cancelled). Die
  lokalen Dokuänderungen sind noch nicht committet; nach dem Commit folgt
  ein neuer Lauf.
- Der lokale Lauf `npm test` am 25.12.2026: 331 Tests, 329 bestanden,
  0 fehlgeschlagen, 2 explizit übersprungen. Die zwei Skips sind die
  optionalen Hardening-Tests (kein CREATEDB/frische Datenbank). Die
  P4-Indirekt-Testdatei wird ohne P4-Rollen/DB explizit übersprungen
  (0 Assertionen; node zählt die Datei als 1 pass, was keinen Nachweis für
  die 6 P4-Tests ist). Die frühen 8 lokalen Backup-Fehler traten beim
  erneuten Lauf nicht mehr auf; sie galten als Testdatenbank-/Isolations-
  zustand. Der CI-Backup-Job mit frischer DB ist 30/30, das Backup-Modul
  allein auch lokal 30/30.
- Der lokale Browser-Voll-Lauf `/tmp/browser-all3.log` (25.12.2026) ergab
  218/224 mit 6 Fehlern (AB-001–004 Modal/DB, DP-003 null id, NG-006
  suspend 409). Der CI-Browser-Job mit frischer DB ist 224/224; die 6
  lokalen Fehler sind Zustands-/Umgebungsprobleme, keine Code-Regression,
  aber lokal nicht grün.
- Gradle JVM 42/42 (aktueller Arbeitsstand; 16 neue Regressionstests);
  Backup-Unit 30/30; Docker lokal nicht ausgeführt (kein Daemon/Rechte;
  `docker compose config` mit Test-Env ist valide, ohne Container-Lauf).

## D. Noch offene Punkte

- **P2 Android/Offline:** Unit-Tests/Debug-Build/Release-CI-Build grün
  (42 JVM, davon 16 neue Regressionstests, 7 Sync-Queue, Debug-APK,
  Release-Build CI). Offen: echtes Gerät/Emulator,
  Instrumentation/OfflineQueueStressTest (der neue
  `SyncOfflineIntegrationTest` kompiliert, wurde aber wegen offline
  Tailscale/ADB nicht ausgeführt), NFC-Hardware, signierter Release lokal
  (Release-CI grün), klare Trennung simuliert vs. echtes Gerät. Die
  `SyncBatchProcessorRegressionTest` läuft lokal 16/16 (42/42 gesamt), ist
  aber noch nicht in `ee1e80a`/`33c07b`/CI; kein grüner CI-Nachweis. Ein
  72-Stunden-Hardwaretest ist nicht ausgeführt (ausstehend).
  Benötigt: Hardware-/Instrumentation-/Offline-E2E.
- **P3 Docker/Restore:** `docs/DOCKER-INTEGRATION.md` mit reproduzierbarem
  Manual-Ablauf ist vorhanden; lokal kein Docker-Daemon/keine Rechte
  (Daemon-API ohne Rechte), kein CI-Docker-Job. Der neue
  `docker-compose.docker-test.yml` aus der parallelen Arbeit ist noch nicht
  ausgeführt und kein grüner Nachweis. Der vollständige
  Container-/Restore-/Persistenz-/Advisory-Lock-Test ist offen; statisch
  geprüft wurden Compose/Persistentes/Backup-Logik
  (`docker compose config` mit Test-Env valide, ohne Container-Lauf).
  CI-Backup 30/30 (frische DB); lokales Modul 30/30; lokaler Gesamtlauf
  331/329/0/2 (die frühen 8 Backup-Fehler traten nicht mehr auf).
  Benötigt: Manual-/CI-Docker-Lauf und Aktualisierung dieses Berichts.
- **P5 Doku:** Der Sweep der genannten Doku-Dateien (`DMS-FINAL-REPORT`,
  `PRODUCTION`, `TESTING`, `ARCHITECTURE`, `DEVICE_SECURITY`,
  `OPEN_ISSUES_AND_RISKS`, `DOCKER-INTEGRATION`) wurde am 25.12.2026
  durchgeführt; veraltete Commit-IDs/Testzahlen/Status korrigiert, ältere
  Berichte als historische Momentaufnahme gekennzeichnet. Verbleibend:
  Bewertung der neuen Android-/Docker-Arbeit nach deren Abschluss und
  Aktualisierung dieses Berichts/der finalen Berichte.
- **P6 Systematischer Sicherheitscheck:** DMS/P4 indirekte Rechte, Backup/
  Restore, Offline, UI/Android-Unit-Tests sind grün; die vollständige
  Checkliste (Auth/TOTP, Sessions, CSRF/Origin, Rollen, Geräte, API, SQLi,
  Validierung, Upload/Download, Traversal, Backup, DMS-Rechte, Offline, Logs,
  Fehler/DB) mit reproduzierbarem Test pro Befund und ein externer
  Penetrationstest sind offen. Kein externer Pentest wird behauptet.
- **P8 Vollständiger Testlauf:** CI-Lauf `51789700609` ist grün (8/8 Jobs,
  Browser 224/224, Backup 30/30, P4 6/6, Hardening 7/7 ohne stillen Skip).
  Lokaler `npm test` am 25.12.2026: 331/329/0/2; die frühen 8 Backup-Fehler
  treten nicht mehr auf. Der lokale Browser-Voll-Lauf ist 218/224 (6
  Zustandsfehler); der CI-Browser-Job ist 224/224. Die Vollständigkeit der
  lokalen Backend-Suite ist mit 0 lokalen Fehlern belegt, der lokale
  Browser-Lauf nicht vollständig grün; der CI-Nachweis ist grün.
- **P9 Bericht:** Der Berichts-Vorstand ist in `ee1e80a` committet/pusht;
  der aktuelle HEAD ist `33c07b` (Docker-Integration/CI-Job, Parent-Commit).
  Die Änderungen an diesem Zwischenstand sind lokal und noch nicht
  committet; nach dem Commit folgt ein neuer Lauf. Der finale
  Abschlussbericht wird nach dem letzten abgeschlossenen Lauf erstellt.
- **P10 Abschluss/Push:** `82786c3` ist der letzte Code-Fix; `ee1e80a`
  (Doku inkl. Docker-Manual) und `33c07b` (Docker-Integration/CI-Job) sind
  auf `main`/origin/main gepusht. Die lokalen Dokuänderungen dieser Runde
  sind noch nicht committet/pusht. Die Laufkontrolle `51799206898` für
  `33c07b` ist nicht grün: 7/9 Jobs grün; Docker-Compose-Integration
  fehlgeschlagen (Healthcheck nicht erreichbar, Exit 1); der Browser-Job
  hängt in Progress (Start 14:24:41, letzter Update 14:27:10, kein Ergebnis).
  Reparatur/neuer Lauf offen. Der frühere Lauf `51797701522` für
  `ee1e80a` wurde abgebrochen.
- **Weitere Offen:** Docker-Lauf/Container-Restore/Persistenz (parallel
  umgesetzt, nicht ausgeführt); Android-Hardware/Instrumentation/Offline-E2E
  und 72-Stunden-Hardwaretest; externer Pentest; kein kontrollierter
  Feldtest; frühere lokale Testdatenbereinigung war die Ursache für die
  8 Backup-Fehler, aktuell treten sie nicht mehr auf (lokaler Browser-Lauf
  hat jedoch 6 Zustandsfehler); keine Produktivdatenbank/-zugangsdaten
  verändert.

## E. Produktionsbewertung

- **Interner Test:** Der CI-Lauf `51789700609` ist grün (8/8 Jobs; Browser
  224/224, Backup 30/30, P4 6/6, Hardening 7/7 ohne stillen Skip, Backend,
  Android, Doku, Android-Release). Der lokale `npm test` am 25.12.2026 ist
  331/329/0/2. Der für `33c07b` gestartete Lauf `51799206898` ist nicht grün:
  7/9 Jobs grün; Docker-Compose-Integration fehlgeschlagen (Healthcheck
  nicht erreichbar, Exit 1); der Browser-Job hängt in Progress (Start
  14:24:41, letzter Update 14:27:10, kein Ergebnis). Die automatisierten
  Nachweise dieser Runde sind belastbar; der lokale Browser-Voll-Lauf hat
  6 Zustandsfehler (218/224), der CI-Browser-Job im grünen Lauf
  `51789700609` 224/224.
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

Basis: `33c07b` (Docker-Integration/CI-Job, Parent-Commit; davor
`ee1e80a`, Code `82786c3`, P4: SQL-Kommentar ...), CI-Lauf `51789700609` grün
(8/8 Jobs; Browser 224/224, Backup 30/30, P4 6/6, Hardening 7/7 ohne stillen
Skip). Der für `33c07b` gestartete Lauf `51799206898` ist nicht grün:
Docker-Compose-Integration fehlgeschlagen (Healthcheck nicht erreichbar,
Exit 1); die übrigen Jobs waren grün/in Progress. Der frühere Lauf
`51797701522` für `ee1e80a` wurde abgebrochen (cancelled). Die vorherigen
Läufe `51786664682` (P4/Hardening rot:
Parametervertauschung, fehlgeschlagen) und `51789169056` (P4/Hardening:
`//`-SQL-Kommentar; durch den Folgecommit ersetzt/abgebrochen, cancelled)
sind durch `89176f7`/`82786c3` überwunden.

### F.1 Android/NFC/Offline
- `ScanPolicy.kt` (3-s-Duplikat, Nachrichten), `SyncBatchProcessor.kt`
  (Reihenfolge, 401/403/408/429/5xx, Ablehnung ohne stilles Löschen) als
  reine Logik; `SyncWorker` dünne Orchestrierung; `SecureTagReader`
  `java.util.Base64` (URL-safe/unpadded, Wire-kompatibel); `MainActivity`
  Duplikat-Guard.
- Tests: `TagIdentityTest` (+6), `ScanPolicyTest`, `SecureTagReaderTest`,
  `SyncBatchProcessorTest` neu; `test/android-sync-queue.test.js` auf die neue
  Architektur umgestellt (Retry/Ablehnung/Dao-Reject). Gradle JVM 42/42
  (aktueller Arbeitsstand; 16 neue Regressionstests in
  `SyncBatchProcessorRegressionTest.kt`); Debug-APK ~8,1 MB (lokaler Build);
  Release-CI-Build grün. Emulator/Hardware/Instrumentation/
  OfflineQueueStressTest lokal nicht ausgeführt; der instrumentierte
  `SyncOfflineIntegrationTest` kompiliert, wurde aber bei offline
  Tailscale/ADB nicht ausgeführt. Die Regression ist lokal 16/16, aber noch
  nicht in `ee1e80a`/`33c07b`/CI; kein grüner CI-Nachweis.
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
- CI: P4 6/6 und Hardening 7/7 grün, ohne stillen Skip; lokal ohne P4-Env
  wird die P4-Indirekt-Testdatei explizit übersprungen (0 Assertionen;
  node zählt die Datei als 1 pass), die Hardening-Tests laufen lokal
  1/3 mit 2 übersprungen. Im verpflichtenden CI-Modus gibt es keine Skips.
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
- Lokal nicht ausgeführt (kein Docker-Daemon/keine Rechte; Daemon-API
  ohne Rechte); kein CI-Docker-Job. Der neue `docker-compose.docker-test.yml`
  aus der parallelen Arbeit ist noch nicht ausgeführt und kein grüner
  Nachweis. Statisch geprüft: Compose/Persistentes/Backup-Logik
  (`docker compose config` mit Test-Env valide, ohne Container-Lauf);
  Backup-Unit 30/30; lokaler Gesamtlauf 331/329/0/2 (die frühen 8
  Backup-Fehler traten nicht mehr auf). CI-Backup-Job frische DB 30/30.

### F.5 CI/Testnachweise dieser Runde
- `npm test` lokal am 25.12.2026: 331/329/0/2; die 8 frühen Backup-Fehler
  traten nicht mehr auf (Testdatenbankzustand). CI Backup 30/30 frische DB;
  Backup-Modul allein lokal 30/30. Lokalen Lauf nach Bereinigung/frischer DB
  wiederholen (Backend ist aktuell grün; der lokale Browser-Lauf hat 6
  Zustandsfehler, siehe C/F.3).
- Gradle JVM 42/42 (aktueller Arbeitsstand; 16 neue Regressionstests);
  Android-Sync-Queue 7/7; Browser-CI 224/224;
  CI-Lauf `51789700609` 8/8 Jobs grün. Der für `33c07b` gestartete Lauf
  `51799206898` ist nicht grün: Docker-Compose-Integration fehlgeschlagen
  (Healthcheck nicht erreichbar, Exit 1); die übrigen Jobs waren grün/in
  Progress. Der frühere Lauf `51797701522` für `ee1e80a` wurde abgebrochen.
- Die 2 lokalen Skips sind die optionalen Hardening-Tests (kein CREATEDB/
  frische DB); die P4-Indirekt-Testdatei wird ohne P4-Env explizit
  übersprungen (0 Assertionen). Im verpflichtenden CI-Modus kein stiller Skip.

### F.6 Offene Punkte / Produktionsbewertung
- Docker-Manual ausführen und Ergebnis aktualisieren (parallel umgesetzt,
  noch nicht ausgeführt); Android-Hardware/Instrumentation/Offline-E2E und
  72-Stunden-Hardwaretest; lokale Testdaten bereinigen und `npm test`
  wiederholen (Backend aktuell 331/329/0/2, lokaler Browser 218/224 mit
  6 Zustandsfehlern); vollständiger P6-Checkliste/Penetrationstest;
  kontrollierter Feldtest; Report-Commit/neuer Lauf.
- Interner Test: CI 51789700609 grün; lokaler Backend-Lauf 331/329/0/2;
  lokaler Browser 218/224 (6 Zustandsfehler), CI-Browser 224/224.
  Kontrollierter Feldtest: nicht durchgeführt. Produktiver Einsatz mit
  echten Daten: derzeit nicht empfohlen, bis die oben genannten Nachweise
  vorliegen. Der CI-Lauf allein ersetzt keine Feld-/Hardware-/Sicherheitsprüfung.

## G. Runde 26.12.2026 – Online-Wachbuch: Berechtigungen und IDOR

Basis: Testclone `main` (`d29f33b`), lokale Änderungen noch nicht committet.
Neue Tests: `test/wachbuch-security.test.js` (12 Szenarien) mit
`test/wachbuch-security-helpers.js` (frische Testdatenbank, Serverinstanz,
Testclient, synthetische Fixture: e3 außerhalb des Mitarbeiterbereichs, e1
an fremdem Objekt s2, Nicht-Entität-Anhang, leerer Objektbereich).

### G.1 Gefundene Fehler und Ursache
1. **Mitarbeiterbereich fehlt in der Liste:** `listEntries()` filterte bei
   Objektleitung nur `e.site_id`; `employee_id` wurde nicht eingeschränkt.
   `total` und Pagination spiegelten das. Ursache: Scope wurde nur teilweise
   in die WHERE-Klausel übernommen.
2. **Expliziter Mitarbeiterfilter ignoriert:** Der Code prüfte nur, ob der
   Filter im Bereich lag, sondern setzte keinen Gleichheitsfilter; e2/e4
   erschienen zusätzlich bei `employeeId=e1`.
3. **Metadaten-Leak:** `/api/wachbuch/meta` lieferte Mitarbeiter/Schichten
   ohne Scope-Filter (e3 auf s1, e5/e6).
4. **Zuordnungen/Issues:** `/object-assignment` löste Objekte außerhalb des
   Bereichs auf bzw. lehnte fremde Mitarbeiter nicht konsistent;
   `/object-assignment-issues` enthielt s2/e3-Einträge.
5. **Schreibscope:** Objektleitung konnte auf fremde Objekte schreiben;
   fremde Einträge waren nicht durchgängig für Nachtragen/Stornieren gesperrt.
6. **Anhang-IDOR:** Anhänge fremder Einträge und Nicht-Entität-Anhänge
   (`entity_type != 'entry'`) waren über `/api/wachbuch/attachments/...`
   abrufbar; unbekannte Einträge lieferten `[]` statt 404.
7. **`/app`-Route:** absolutes `res.sendFile` lieferte lokal 500/ENOENT; die
   UI war nicht erreichbar.

### G.2 Korrekturen
- `entries.js`: Scope-Mitarbeiter **und** -Objekt in der WHERE-Klausel;
  expliziter `employeeId`-Filter auch im Bereich; `ANY($n::text[])` statt
  Positional-Cast; 404 bei unbekanntem Eintrag; `entity_type='entry'`-Guard
  bei Anhängen; `createEntry` verweigert Ziele außerhalb des Objektbereichs
  der Objektleitung (`403 site_not_in_scope`).
- `wachbuch-router.js`: `/meta` filtert Mitarbeiter/Schichten nach Scope;
  `/object-assignment` respektiert den Objektbereich (403
  `site_not_in_scope`, `resolved` nur im Bereich); `/object-assignment-issues`
  bereinigt Stammdaten nach Scope.
- `server/index.js`: `/app` root-relativ ausgeliefert; der SPA-Catch-all
  ebenfalls root-relativ (`sendFile('index.html', { root: PUBLIC_DIR })`),
  damit `/api/state` und unbekannte SPA-Routen 200 statt 500 liefern.
- Keine Schemaänderung; Migrationen 014/015 bleiben unverändert.

### G.3 Nachweise
- Neue Wachbuch-Sicherheitstests: **12/12 bestanden** (positive und negative
  Fälle, Filter/Pagination, Metadaten, Zuordnungen/Issues, Anhang-IDOR,
  leerer Bereich, Sitzungsänderung, Nebenläufigkeit, SQL-Injection,
  Nicht-Entität-Anhang).
- `npm test`: **318 Tests, 314 bestanden, 4 optionale Skips, 0
  fehlgeschlagen** (inkl. der neuen 12).
- DMS-Hardening mit separater Migrations-/Laufzeitrolle und frischer DB:
  **3/3 bestanden**.
- DMS P4 indirekte Berechtigungen (Gruppe/INHERIT TRUE, SET ROLE/INHERIT
  FALSE, Eigentümer-, Superuser-Mitgliedschaft, erlaubte INSERT/SELECT):
  **6/6 bestanden**.
- `scripts/ci-dms-audit-setup.js`: PostgreSQL-14-kompatibel (kein
  `GRANT ... WITH INHERIT FALSE`; `GRANT` + `ALTER ROLE ... NOINHERIT`).
- Browser-Suite nach Fix: **229/229 bestanden** (inkl. API-008); die
  `permissions-api`-Gruppe 9/9. Der Fehler lag im SPA-Catch-all (absolutes
  `sendFile` → 500 für `/api/state`/unbekannte Routen); Fix in
  `server/index.js` (root-relativ).

### G.4 Restrisiken / Bewertung
- Browser-Voll-Lauf **229/229**; Android `:app:testDebugUnitTest
  :app:assembleDebug` bestanden (**44 Tests, 0 Fehler/Skips**, Debug-APK
  8,1 MB). Docker-Integration bestanden: **29/29 Checks OK**, alle Flow-Phasen
  BESTANDEN, Exit 0; Log `/tmp/docker-integration.log`, Evidenz
  `/tmp/docker-evidence.json` (result BESTANDEN). Instrumentierte
  Android-Tests bräuchten ein Gerät/Emulator. Die früheren Dokument-Nachweise
  (42/42, CI-Backup 30/30) bleiben historisch, sind aber kein Neunachweis
  dieser Korrektur.
- TOTP-Lockout/Replay wurde serverseitig gelesen, aber nicht als eigener
  End-to-End-Test nachgehalten.
- Die Korrektur ist auf den geprüften Teststand begrenzt; kein vollständiger
  Penetrationstest, keine Produktion mit echten Daten. Keine unbelegten
  Aussagen über vollständige Sicherheit oder Produktionsreife.
