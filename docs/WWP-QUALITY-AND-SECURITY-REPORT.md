# WWP-NFC – Qualitäts- und Sicherheitsbericht

Stand: 25.12.2026
Basis: Branch `main`, Commit `10067a8` (P1: DMS-Audit-Hardening/CI). Dieser Bericht
wird als zusätzlicher Commit fortgeschrieben; die dann gültige Commit-ID steht im
Git-Log.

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

P4 ist umgesetzt (siehe A.); offen sind P2, P3, P5–P8 sowie der vollständige
Abschluss (P9/P10); siehe D. Es wurden keine Funktionen entfernt oder vereinfacht und keine
Produktivdatenbanken/Produktionszugangsdaten verändert.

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
| Backend (CI-Job, lokale Serialsuite) | 326 (lokal) | 324 | 0 | 2 (lokal ohne CREATEDB, explizit optional) |
| DMS-Audit (CI Required-Modus) | 7 | 7 | 0 | 0 |
| Backup/Restore | 30 | 30 | 0 | 0 |
| DMS-Sicherheitsfindings | 7 | 7 | 0 | 0 |
| Browser (CI-Job) | laufen beim Berichtsstand | – | – | – |
| Android Unit/Debug (CI-Job) | laufen beim Berichtsstand | – | – | – |
| Offline-Synchronisierung | Teil der Backend-Suite | – | – | – |
| Docker-Integration | 0 (nicht ausgeführt) | 0 | 0 | 0 |

Hinweise: Die 2 lokalen Skips sind kein stiller Skip: Der Test meldet
„kein CREATEDB/keine frische Datenbank, lokaler optionaler Modus“. Im
verpflichtenden CI-Modus (Required) laufen alle 7 DMS-Audit-Tests ohne Skip.
Die CI-Jobs Backend/Backup/Dokumentation/DMS-Audit waren grün; Browser- und
Android-Jobs liefen beim Berichtsstand noch. Die vollständigen Zahlen dieser
Jobs werden nach deren Abschluss nachgezogen.

## D. Noch offene Punkte

- **P2 Android-Tests/Offline-Sync:** In diesem Durchgang keine neuen Android-
  Unit-/Integrationstests ergänzt; es existiert nur ein dokumentierter Unit-Test.
  Kein Hardwaretest, keine echte Geräte-/NFC-Prüfung. Benötigt: Unit-Tests für
  NFC/Buchungen/Duplikate/Geräte/Offline-Sync, Debug-/Release-Builds,
  Backend-Sync-Tests und klare Trennung „simuliert“ vs. „echtes Gerät“.
- **P3 Docker-/Backup-Restor-Praxis:** Docker-Daemon ist lokal nicht verfügbar
  (`DOCKER_NO`); der vollständige Container-/Restore-Test wurde nicht ausgeführt.
  Ein reproduzierbarer manueller Ablauf plus klarer offener Nachweis fehlt noch.
  Benötigt: Stack starten, Upload, Backup, Neustart, Restore, Fehlerfälle,
  Advisory-Lock-Test; falls CI Docker kann, als CI-Job.
- **P5 Doku-Bereinigung:** Die P1B-Doku (Rollen/Env) ist ergänzt; der vollständige
  Sweep von `DMS-FINAL-REPORT`, `PRODUCTION`, `OFFLINE_SYNC`, `TESTING`,
  `ANDROID`, `ARCHITECTURE`, `DEVICE_SECURITY` (Zahlen, Status, Pfade, Links,
  offene Punkte) ist nicht abgeschlossen.
- **P6 Systematischer Sicherheitscheck:** Nur der DMS-Audit-Teil ist geprüft/
  getestet. Die vollständige Checkliste (Auth/TOTP, Sessions, CSRF/Origin,
  Rollen, Geräte, API, SQLi, Validierung, Upload/Download, Traversal, Backup,
  DMS-Rechte, Offline, Logs, Fehler/DB) mit reproduzierbarem Test pro Befund ist
  offen. Ein externer Penetrationstest wurde nicht durchgeführt und wird nicht
  als erledigt dargestellt.
- **P8 Vollständiger Testlauf:** P1-Änderungen sind in CI grün (Backend/Backup/
  Dokumentation/DMS-Audit); der vollständige Lauf nach **allen** Änderungen
  (inkl. Browser/Android/P2–P6) ist noch nicht abgeschlossen. Browser-/Android-
  Jobs liefen beim Berichtsstand noch.
- **P9 Bericht:** Dieser Bericht dokumentiert den Stand; nach Abschluss von
  P2, P3, P5–P8 sind Zahlen/Status zu aktualisieren.
- **P10 Abschluss/Push:** P1-Commits sind auf `main` gepusht; der Bericht wird
  separat committet/getpusht. Die vollständige GitHub-Actions-Kontrolle nach dem
  letzten Commit bleibt für den Restoffenen-Punkt zu sehen.
- **Weitere Offen:** Docker-Daemon lokal nicht verfügbar; Android-Hardware/
  NFC-Echtgerät nicht getestet; kein externer Pentest; keine Produktivdatenbank/
  Produktionszugangsdaten verändert.

## E. Produktionsbewertung

Für einen **internen Test** ist der P1-Stand die wichtige Audit-Sicherheit
deutlich verbessert (verbindlicher CI-Nachweis, Least-Privilege, atomare
Audit-Schreibvorgänge, keine stillen Fehler). Für einen **kontrollierten
Feldtest** ist das noch nicht gesichert, weil P2, P3,
P5–P8 (Android-Tests, Docker/Restore-Praxis, vollständige Doku,
systematischer Sicherheitscheck, Volllauf) offen sind. Für einen **produktiven Einsatz mit
echten Daten** wird er derzeit **nicht** empfohlen, solange diese Nachweise
fehlen. Es wurden keine erfundenen Testergebnisse, keine Hardwaretests und kein
externer Penetrationstest behauptet.
