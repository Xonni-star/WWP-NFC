# DMS – Abschlussbericht (Fehleranalyse, Behebung, Nachweis)

Stand: 25.12.2026 (Aktualisierung; ursprünglich 24.12.2026) · Code-Stand
`33c07b` (Docker-Integration/CI-Job, Parent-Commit; davor Doku-Commit
`ee1e80a`, Code `82786c3`) · dieser Bericht: Doku-Commit auf `main` ·
Abschnitt 0/5/6/7/8 sind am 25.12.2026 aktualisiert; Abschnitte 1–3c und der
Anhang „7. Dritte Runde“ bleiben historische Momentaufnahmen.

> **Historischer/aktueller Stand:** Die ursprünglichen DMS-Fehlerbereiche sind
> behoben. Verbleibende/grenzüberschreitende Punkte: Docker-Runtime (Manual
> vorhanden, Ausführung offen), externer Pentest, kontrollierter Feldtest und
> der vollständige P6-Checkliste. Ordnerzuweisung ist API und UI umgesetzt
> (`dms-folder-ui` 7/7). CI `51789700609` für `82786c3` ist grün (8/8 Jobs);
> der Lauf `51799206898` für `33c07b` hat 7/9 Jobs grün, den
> Docker-Compose-Integration-Job fehlgeschlagen (Teststack startete nicht,
> Healthcheck nicht erreichbar, Exit 1) und den Browser-Job in Progress
> (Start 14:24:41, letzter Update 14:27:10, kein Ergebnis). Gesamtlauf nicht
> grün; Reparatur/neuer Lauf offen. Die frühen Läufe
> `51557416437`/`51564489605` bleiben historisch gültig.

Objekt: WWP-NFC / DMS-Modul von Wachtwerk Pro (Alfa Security Soft)

## 0. Zusammenfassung

Die drei offenen Fehlerbereiche wurden bearbeitet und mit automatisierte Tests nachgewiesen:

1. **Backup/Wiederherstellung** ist vorprüfungspflichtig, atomar durchführbar und fehlerfrei rückholbar. Unvollständige oder manipulierte Backups werden abgelehnt, ohne dass die Datenbank verändert wird.
2. **Alle DMS-Tests laufen** in `tests/browser/run-all.js` und in der CI-Pipeline (Browser-Job plus eigener `backup-restore`-Job). Es gibt keine stillen Skips; ein Fehler setzt den Job fehlschlagen.
3. **Dokumentation** entspricht dem tatsächlichen Stand von `main` (Funktionen, Berechtigungen, Backup, Screenshots, Testergebnisse, Grenzen).

Zusätzlich wurden die Rollenkombinationen (Lesen/Bearbeiten/Freigeben, Eigenfreigabe) mit einem neuen Matrix-Test abgedeckt, die Testisolation gefixt (Seed-Paar, Fixtures, exakte Dateinamen) und die Sicherheitsprüfung auf 24/24 gebracht.

Die ursprünglichen DMS-Fehlerbereiche (Backup/Restore-Integrität, verbindliche
CI-Tests, Doku) sind behoben und mit Automatisierung nachgewiesen. Verbleibende/
grenzüberschreitende Punkte: Docker-Runtime (nicht ausgeführt), externer
Pentest, kontrollierter Feldtest und der vollständige P6-Checkliste; die
Android-Unit-Coverage ist im aktuellen Arbeitsstand auf 42/42 JVM
erweitert (16 neue Regressionstests); die Instrumentation ist kompiliert,
aber nicht ausgeführt (Gerät offline).
Ordnerzuweisung ist API und UI umgesetzt (7/7). Der CI-Lauf `51789700609`
für `82786c3` ist grün (8/8 Jobs); der Lauf `51799206898` für `33c07b` hat
7/9 Jobs grün, den Docker-Compose-Integration-Job fehlgeschlagen
(Healthcheck, Exit 1) und den Browser-Job in Progress (Start 14:24:41,
letzter Update 14:27:10, kein Ergebnis); Gesamtlauf nicht grün,
Reparatur/neuer Lauf offen. Die frühen Läufe
`51557416437`/`51564489605` bleiben historisch gültig.

## 1. Fehler 1 – Backup und DMS-Wiederherstellung

### Befunde (vorher)

- `dmsFileCount` wurde beim Restore nur gegen die Anzahl der Dateien im Backup verglichen, nicht gegen die Datenbank; fehlende referenzierte Dateien konnten unentdeckt bleiben.
- Base64 wurde nicht strikt geprüft (`Buffer.from` ignorierte ungültige Zeichen stillschweigend); Prüfsummen wurden nicht immer gegen den Inhalt geprüft.
- Der Restore schrieb Dateien und Datenbank ohne klare Vorprüfung/temporäre Ablage; bei Fehlern war ein „DB neu / Dateien fehlt“-Zustand möglich.
- Ein unvollständiges Backup konnte erstellt werden; der Upload eines manipulierten Backups war nicht in jedem Fall abgeweist.
- Der Upload prüfte nicht das gleiche Kriterium wie der Restore (inkonsistent).

### Änderungen

- `server/backup.js`:
  - `preflightRestore`: strikte Base64-Prüfung (Alphabet, Länge/Padding, Roundtrip), SHA-256 je Datei, `dmsFileCount` gegen die tatsächliche Dateianzahl **und** gegen jede in `dms_document_versions` referenzierte `storage_name` (auch alte Versionen gelöschter Dokumente). Jeder Fehler → `ok:false`, keine DB-Änderung.
  - `createBackup`: bricht ab, wenn eine referenzierte Datei fehlt (kein unvollständiges Backup).
  - `saveUploadedBackup`: dieselbe Vorprüfung bereits beim Upload (400, nichts wird gespeichert).
  - `restoreBackup`: Dateien werden zuerst in einen Temp-Bereich kopiert und geprüft; danach Snapshot der überschriebenen Zieldateien, Dateiwechsel, DB-Transaktion, Nachprüfung. Bei Fehlern werden die alten Dateien aus dem Snapshot zurückgeholt (nicht vorhandene Zieldateien werden gelöscht), Temp aufgeräumt, DB rollback. Ergebnis `ok:false`, `partial` nur nach tatsächlichem Commit; die API meldet das als 422.
  - Zielpfad wird über `storageTarget` gegen die DMS-Ablage geprüft (Pfad-Traversal abgeweist).
- `server/index.js`: Restore-Ergebnis mit `ok:false`/`partial` → HTTP 422, teilweise Wiederherstellung wird nicht als Erfolg gemeldet.
- `test/backup-module.test.js`: 5 neue Tests (abweichende Anzahl, fehlende referenzierte Datei, ungültiges Base64, falsche Prüfsumme, Rollback/kein Teil-Erfolg) → **16/16**; die 2 A/B-Tests von 24.12.2026 folgten → **18/18**; die 10 Tests aus 3c (leerer Speicher, Parent, Sequenzen, 2 Absturz-Tests, 2 Serverstart-Tests) → **28/28**; die 2 neuen Rollback-/Lock-Tests von 25.12.2026 → **30/30**.
- `test/dms-security-findings.test.js`: Verhaltensprüfungen statt String-Matcher (Pfad-Auslauf, Vorprüfung ohne DB) → **7/7**.

### Verhalten vorher/nachher

| Situation | Vorher | Nachher |
|---|---|---|
| Fehlende referenzierte Datei, Anzahl korrigiert | teils als Erfolg/teilweise | Abbruch, DB unverändert, `ok:false` |
| Abweichende `dmsFileCount` | je nach Pfad | Abbruch |
| Ungültiges Base64 | teils stillschweigend | Abbruch (Upload 400, Restore 422) |
| Falsche SHA-256 | teils übersprungen | Abbruch |
| Restore-Fehler mittelbar | möglicher „DB neu/Dateien fehlt“ | Rollback, alte Dateien zurück, Sicherheitsbackup vorhanden |
| Backup ohne alle Dateien | möglich | nicht erstellbar |

### Nachweis

- Backup-Modultest **30/30** (inkl. 5 Fehler-1-Fälle, 2 A/B-Fälle aus 3b, 10 aus 3c und 2 Rollback-/Lock-Tests aus 25.12.2026).
- Sicherheits-Findings **7/7**.
- API-Test `dms-backup-restore` **7/7**: manipulierte Prüfsumme, fehlende referenzierte Datei, ungültiges Base64 → Upload abgelehnt (400, nichts gespeichert); gültiges Restore → Dateiinhalt/SHA-256 identisch; nur Admin/Geschäftsführung.
- Manuell im Full-Suite-Lauf: BU-001…005 (Oberfläche) und BR-001…007 (API) grün.

## 2. Fehler 2 – DMS-Tests verbindlich in CI

### Befunde

- Die DMS-Gruppen waren nicht vollständig in `run-all.js`/CI ausgeführt; es gab Testkonfigurationen/Skips, die Ergebnisse maskieren konnten.
- Manche Prüfungen waren statische Quelltextprüfungen statt echter API-/UI-Ausführung.
- Die Testdatenbank konnte Artefakte alter Läufe (globale `perm-*`-Freigaben) enthalten, die Negativprüfungen maskierten.
- `dms-backup-restore` und die Berechtigungsmatrix fehlten bzw. waren nicht integriert.

### Änderungen

- `tests/browser/run-all.js`: alle DMS-Gruppen in fester Reihenfolge: `dms-api` (11), `dms-approvals` (6), `dms-employee` (5), `dms-folders` (6), `dms-folder-ui` (7), `dms-permissions` (5), `dms-security-matrix` (5), `dms-ui` (6), `dms-empty-table` (6), `dms-backup-restore` (7) = **58/58** (zum Stande von 24.12.2026 waren es 45/45 ohne die beiden späteren Gruppen).
- Neue Integrationstests über die echten API-Endpunkte: `dms-backup-restore.test.js` (7) und `dms-security-matrix.test.js` (5, je Rolle eigener Browser-Kontext).
- `scripts/ci-browser-fixtures.js`: Mitarbeiterkonto wird mit einer tatsächlich existierenden Personalakte verknüpft (früher feste ID `e-001` vs. Seed `e1` → dangling Reference/404).
- `tests/browser/dms-employee.test.js`: erzeugt bei fehlendem Seed-Paar ein eigenes Konto/Personalakte (vollständige `employees.data`) und räumt in korrekter FK-Reihenfolge ab (Dokument/Versionen/Dateien → Berechtigungen → Konto → Personalakte).
- `tests/browser/dms-backup-restore.test.js`: nutzt die exakte `storage_name` der Version (nicht den SHA, es könnten Duplikate geben) und räumt die Testablage ab.
- DMS-Negativprüfungen akzeptieren 403 **oder** 404 (die API verrät bei fehlendem Recht bewusst keine Existenz); positiv bleibt 200.
- CI (` .github/workflows/ci.yml`): Browser-Job setzt `DMS_STORAGE_DIR=/tmp/dms-test-storage`, leert die Ablage und führt den vollen Browser-Suite inkl. DMS; neuer Job `backup-restore` mit Postgres-Service, frischer Testinstanz, Fixtures und `backup-module.test.js` (eigene DB/Ablage, keine Produktionsdaten). Ein fehlschlagender Test setzt den Job fehlschlagen; keine stillen Skips.

### Nachweis

- Vollständiger Browser-Lauf: zum Stande von 24.12.2026 **211/211 bestanden,
  0 fehlgeschlagen** (inkl. DMS 45/45). Aktuell (25.12.2026): CI-Lauf
  `51789700609` **224/224** (inkl. DMS 58/58), lokaler Voll-Lauf 218/224 mit
  6 Zustandsfehlern (AB-001–004, DP-003, NG-006); der CI-Browser-Job mit
  frischer DB ist grün.
- Backend-Suite (CI-Job, `npm test`): **326/326** in CI; lokal am 25.12.2026
  **331/329/0/2** (2 explizit übersprungen, 0 fehlgeschlagen). Die früheren
  lokalen 324/326 pass + 2 skipped ohne CREATEDB sind historisch. Backup-/Restore-
  Job: **30/30**; Backup-Modul allein lokal **30/30**; Sicherheits-Findings
  **7/7**.
- Sicherheits-Check: **24/24** (einschließlich Login-Rate-Limit 429 nach 10 Fehlversuchen).

## 3. Fehler 3 – Dokumentation

- `docs/DMS-FINAL-REPORT.md` auf den tatsächlichen Stand von `main` korrigiert: Branch/Commit, Funktionen (inkl. Ordner), Berechtigungs-/Freigabekonzept, Backup/Restore-Verfahren, tatsächliche Screenshots (`docs/screenshots/dms/`), tatsächliche Testergebnisse, bekannte Einschränkungen/Risiken, Statuswerte, Produktionsreife.
- `docs/DMS-TESTING.md`: Gruppen/Tabellen/Summen aktualisiert (40/40 + Matrix 5/5 = 45/45), Testisolation und Fixtures erläutert.
- `docs/DMS-CHANGELOG.md`: Korrekturen, Nachsteuerung (Matrix, Testisolation, Fixtures, exakte Dateinamen, 403/404) und Verifikation erfasst.
- `docs/DMS-ARCHITECTURE.md`, `docs/DMS-BACKUP-RESTORE.md`: Backup-/Restore-Ablauf und Vorprüfung konsistent beschrieben.

Veraltete Aussagen (fehlende Ordner/Screenshots, alte Testzahlen, fremde Branch-Angaben) wurden entfernt; es wurden keine Funktionen, Ergebnisse oder Screenshots erfunden.

## 3b. Folgekorrekturen A/B/C (24.12.2026)

Diese Punkte wurden nach der ersten Abnahme nachgeschärft; Code-Stand `d71d4a9` (A/B-Fixes), dieser Bericht ist der Doku-Commit darauf.

### A – Rollback nach einem Datenbank-Commit (`server/backup.js`)
- Befund: Der Restore committete die Datenbank, danach folgte eine Datei-Kontrolle; bei Fehler dieses Pfads wurden nur die Dateien zurückgespielt → neue DB mit alten Dateien (nicht atomar, nur „partial“ deklariert).
- Korrektur: Datei-Swap/-Verify jetzt VOR dem Commit; der Commit ist der letzte schreibende Schritt. Fehler vor dem Commit rollt Transaktion und Dateien auf den alten Stand zurück (`partial:false`). Nach dem Commit gibt es keine Datei-Operation mehr; ein dortiger Fehler (nur Abschlussmeldung) rollt keine Dateien zurück, damit kein neuer DB-Stand mit alten Dateien entsteht.
- Test: „Restore bei Datei-Fehler vor dem Commit … DB und Dateien unverändert (kein Teilerfolg)“ — Schreibfehler im Zielverzeichnis vor dem Commit; DB-Marker und modifizierte Datei bleiben, `partial:false`.
- Nachweis: Backup-Modul **30/30** (davon 2 A/B-Tests aus 3b, 10 weitere aus 3c und 2 Rollback-/Lock-Tests aus 25.12.2026); lokale Serialsuite **326/326** (CI) bzw. **324/326 pass + 2 skipped** (lokal, kein CREATEDB).

### B – Fehlerhafte Bereinigung der DMS-Testdaten (`test/backup-module.test.js`)
- Befund: `cleanupDanglingDmsDocuments` verglich Dokument-IDs mit der Menge der `storage_name`/Dateinamen — unterschiedliche Identifikatoren; dadurch wurden Dokumente mit vorhandenen Dateien gelöscht.
- Korrektur: Nun `document_id → Set(storage_names)`; gelöscht werden nur Dokumente, bei denen mindestens eine referenzierte Datei fehlt. Gültige Dokumente mit vorhandenen Dateien bleiben unverändert.
- Test: „Bereinigung entfernt nur Dokumente mit fehlender Datei, nicht gültige Dokumente“ — gültiges Dokument bleibt, Dokument mit fehlender Datei wird entfernt, die Version des gültigen Dokuments bleibt.
- Hinweis zur Lokalität: Die parallele `npm test` (mehrere Testdateien, gemeinsame Testdatenbank/Ablage) kann Backup-Tests durch Shared-State/Parallelität verlieren; Modul allein **30/30**, serielle Gesamtsuite **326/326** (CI) bzw. **324/326 pass + 2 skipped** (lokal, kein CREATEDB), CI-Jobs isoliert (Backend 326/326, Backup 30/30).

### C – Abschlussbericht vs. CI
- Bericht korrigiert: Backend **291/291** (CI-Job, Lauf 51564489605 für d71d4a9; vorher fälschlich 306/306), Backup-/Restore-Job **28/28** (nach den neuen Tests; vorher 18/18), Browser **211/211**, lokale Serialsuite **318/318** (vorher 308/308).
- Commit-Stand: nicht mehr `d40b175`/`fix/...`, sondern Code `d71d4a9` und dieser Doku-Commit auf `main`.
- CI: nicht mehr „nicht ausgeführt/NICHT GETESTET“, sondern grün: 51557416437 (05c0c6f) und 51564489605 (d71d4a9), alle sechs Jobs success; der Doku-Commit läuft erneut.
- Die Dokumentationsprüfung prüft primarily Dateien/Links, nicht die inhaltliche Richtigkeit; Zahlen/Commit/CI-Angaben wurden hier gegen die CI-Logs geprüft und korrigiert.

## 3c. Zweite Runde: leerer Speicher, Absturz-Recovery, Sequenzen (24.12.2026)

Code-Stand `b57015c` (nach 3b; c16945b plus Staging-Parent-Fix 79b4d32 plus Serverstart-Fix 386ef77 plus Recovery-Fehlerbehandlung b57015c). Die 18/18 (Modul) und 308/308 (Serialsuite) aus 3b gelten für den dortigen Stand; nach 3c sind es **28/28** (Modul) und **318/318** (lokale Serialsuite), nach 25.12.2026 **30/30** (Modul) und **326/326** (Serialsuite in CI; lokal 324/326 pass + 2 skipped ohne CREATEDB). Die neuen Tests sind unten. CI-Lauf 51586354491 (386ef77) ist grün (alle Jobs). CI-Lauf 51672765161 (b57015c) ist grün (alle Jobs). Aktuell (25.12.2026, 33c07b): Modul 30/30, CI-Backend 326/326, lokaler Backend-Lauf 331/329/0/2; CI-Lauf 51789700609 grün, Lauf 51799206898 Docker-Job fehlgeschlagen (Healthcheck), Gesamtlauf nicht grün.

### A – Restore auf komplett neuem System (leerer DMS-Speicher)
- Befund: `swapFiles` verschobene die Dateien per `renameSync` in den Zielpfad, ohne die Ziel-Unterordner (z. B. `ab/`) anzulegen. Auf einer neuen Installation mit leerer Ablage scheiterte der Restore mit ENOENT, obwohl Datei/Backup korrekt wären.
- Korrektur: vor dem Rename (und im EXDEV-Fallback) wird `fs.mkdirSync(path.dirname(target), { recursive: true })` ausgeführt; Ablage- und Unterordner werden explizit angelegt.
- Test: „Restore in vollständig leerem DMS-Speicher legt Zielordner an und stellt Datei/DB wieder her“ – Speicher wird entfernt, Restore, danach existieren Zielordner/Datei mit exakt dem Backup-Inhalt und das DMS-Dokument ist wieder da.
- Zusatz (CI): Der Staging-Parent der Ablage konnte fehlen; der CI-Lauf 51579507449 für c16945b scheiterte im Backup-Job mit ENOENT (Test 20). `restoreBackup` legt den Parent vor dem `mkdtemp` jetzt rekursiv an. Test: „Restore mit nicht vorhandenem Ablage-Parent legt Verzeichnisse an“ (Ziel-Ablage existiert nicht; Restore stellt Datei/Datensatz her). Der neue Lauf (79b4d32) ist grün.

### B – Absturz zwischen Datei-Swap und Datenbank-Commit
- Befund: Der normale Catch/Rollback läuft nur bei Programmfehlern. Ein harter Absturz (SIGKILL/Reboot) zwischen Swap und COMMIT lässt die DB alt (Transaktion rollbackt) und die Dateien neu; der normale Rollback läuft nicht.
- Strategie: Vor dem Swap wird ein Journal (Snapshot + Token) im Temp-Verzeichnis geschrieben (atomar), vor dem COMMIT ein Marker mit demselben Token in der DB (`wwp_restore_state`, im selben Commit wie die Daten). `recoverInterruptedRestore()` läuft vor jedem Restore (und ist exportiert): ohne/alter Marker → Commit nicht erfolgt → Dateien aus dem Snapshot zurückspielen, Reste entfernen; passender Marker → Commit erfolgt → neuen DB-/Dateistand behalten, Reste entfernen. Korrupte Journal/Rollback-Fehler führen zu „Recovery unvollständig, nichts geändert“ (kein stiller Fortschritt). Der normale Erfolgspfad räumt Journal/Staging auf.
- Tests: „Absturz nach dem Datei-Swap vor dem Commit: Recovery stellt Dateien/DB auf den alten Stand zurück“ (DB alt, Datei neu, Recovery rollt die Datei auf den alten Stand zurück) und „Absturz nach dem COMMIT: Recovery behält neuen DB- und Dateistand“ (DB/Dateien neu, Recovery behält sie). Die Absturztrigger (`__testCrashAfter`) sind testintern.
- Serverstart/Neustart: `recoverInterruptedRestore()` läuft in `server/index.js` nach Migrationen/Seeds und vor `app.listen()`; bei Fehlern startet der Server nicht mehr (fail closed, Exit 1), damit normale Benutzer erst nach einer erfolgreichen Recovery freigegeben werden. Tests: “Serverstart nach Absturz: Recovery läuft automatisch vor dem Listener (Neustart)” (echter Prozess-Neustart: erster Start lauscht, danach wird der Absturz nach dem Swap simuliert, der zweite Start führt die Recovery vor dem Listener aus; Datei/DB liegen danach auf dem alten Stand) und “Serverstart bei nicht reparierbarem Recovery: startet nicht (fail closed)” (kaputtes Journal → der Server beendet sich mit Exit 1 und lauscht nicht).

- Fehler A/B-Korrektur: `rollbackTargets()` wirft jetzt bei einem fehlgeschlagenen oder nicht verifizierten Rückspielen (inkl. SHA-256) und lässt Journal/Snapshot erhalten (kein stiller Erfolg, keine Vernichtung der letzten Recovery-Moglichkeit). `readRestoreMarker()` unterscheidet jetzt ''Marker existiert nicht'' (0 Zeilen) von Verbindungs-, Schema-/Query- und unbekannten Fehlern; letztere brechen die Recovery ab (aborted) und lassen das Journal erhalten, statt einen eventuell committeten neuen DB-Stand zurueckzuspielen. Tests: “Fehler A: Rollback-Fehler laesst Journal/Snapshot erhalten”, “Fehler B: Schema-/Queryfehler beim Marker ...”, “Fehler B: Datenbank nicht erreichbar ...”.

### C – PostgreSQL-Sequenzfehler in den Logs
- Befund: Die Sequenzbehandlung setzte für jede Tabelle `setval(..., MAX(id))` und ging von `id` aus; Tabellen ohne `id` („column id does not exist“) oder mit Text-id („COALESCE types text and integer cannot be matched“) erzeugten diese Fehler (nur per Savepoint versteckt, das COMMIT war dann gefährdet).
- Korrektur: Vor dem Setzen werden die Serial-/Identity-Spalten über `information_schema.columns` (numerisch integer/bigint und `is_identity='YES'` oder Default `nextval`) ermittelt; nur diese mit `pg_get_serial_sequence` werden per `setval` fortgesetzt. Tabellen ohne passende Sequenz/Text-ID werden übersprungen, statt die Transaktion zu belasten; Savepoints bleiben als Sicherheitsnetz.
- Test: „Sequenzbehandlung: Text-PK ohne Sequenz und Serial-Tabelle werden getrennt behandelt“ – Text-PK- und Serial-Tabelle im Backup/Restore, danach läuft der nächste Serial-Insert ohne Kollisionsfehler; die Restore-Fehler „COALESCE ...“/„column id ...“ treten nicht mehr auf (CI-Logs).

### d – UI-Legende Dienstplanung: Duplikate nach Diensttausch (24.12.2026)
- Befund: Im Januar-Plan (1.–2.1.2027) erzeugte der Diensttausch Schichten mit inkonsistenten Labels (`"GT Tagdienst"` vs. `"Tagdienst"`, `"GN Nachtdienst"` vs. `"GN Nachtdienst"`). Die Legende deduplizierte nach `code|label|start|end` und zeigte deshalb doppelt (`GT GT Tagdienst`, `GN GN Nachtdienst`), während die Coverage-Zeilen korrekt nach `code|start|end` deduplizieren.
- Korrektur (`public/main-app.js`): Die Legenden-Logik ist in die pure Funktion `buildLegendModels(models)` ausgelagert und dedupliziert jetzt nach `code|start|end`; das Label wird normalisiert (führender Code-Präfix wie `GT ` entfernt). So bleibt je Schichtmodell eine Zeile (`GT Tagdienst`, `GN Nachtdienst`, …), spezifische Modelle (`GT1`/`GT2`/`GN1`/`GN2` im Dezember) bleiben erhalten.
- Test: `test/legend-dedupe.test.js` (3 Tests: Dedupe/Normalisierung, Erhalt der `GT1`/`GT2`/`GN1`/`GN2`, Code-Prefix) – grün. Prod-Verifikation: Januar 2027 zeigt `GT Tagdienst` / `GN Nachtdienst` je einmal ohne `GT GT`/`GN GN`; Dezember 2026 zeigt `GT1`/`GT2`/`GN1`/`GN2` sauber.

### Weiterhin offen (nicht in c16945b umgesetzt; Stand 25.12.2026 aktualisiert)
- Docker-Runtime mit echtem Container-Neustart und anschließendem DMS-Restore:
  Manual vorhanden, Ausführung offen (parallel umgesetzt; CI-Lauf
  `51799206898` Docker-Job fehlgeschlagen (Healthcheck), kein grüner Nachweis in dieser Prüfung; Reparatur/neuer Lauf offen.
- Externer Sicherheitstest (steht aus).
- Android-Unit-Test-Abdeckung: im aktuellen Arbeitsstand 42/42 JVM (16 neue
  Regressionstests); weitere Offline-/Instrumentationstests sind parallel
  umgesetzt, aber nicht ausgeführt; der Instrumentationstest kompiliert,
  wurde aber bei offline Tailscale/ADB nicht ausgeführt.
- Ordnerzuweisung in der Oberfläche: seit `5dbdebb` umgesetzt (7/7); nicht
  mehr offen.
Diese Punkte sind bekannte Lücken/Arbeitsstand, nicht als in c16945b erledigt
dokumentiert.

## 4. Sicherheitsprüfung nach den Korrekturen

- **Rollen/Rechte:** Matrix mit eigener Kontenlage: ohne Freigabe 404 (keine Existenz), `can_view` nur Lesen (Schreiben/Version/Entscheidung 403/404), `can_edit` ohne `can_approve` Bearbeiten ja/Freigabe nein (Einreicher ist eine andere Person), `can_approve` ohne `can_edit` Freigabe ja/Bearbeiten nein, Eigenfreigabe 403/404.
- **Serverseitig:** jede DMS-Route prüft Berechtigungen und Besitz; Liste/Zähler/Übersichten filtern fremde Daten; 404 statt Existenzverrat; Audit enthält verweigerte Zugriffe.
- **Lesen ≠ Bearbeiten ≠ Freigeben:** die Spalten `can_view`/`can_edit`/`can_approve` sind getrennt; Freigabe erfordert `can_approve`, Bearbeiten `can_edit`.
- **Backup-Manipulationsschutz:** Base64/SHA-256/Count/referenzierte Dateien; Zielpfad innerhalb der Ablage; keine Dateien außerhalb des Speicherverzeichnisses.
- **Sicherheits-Check 24/24:** CSP, Security-Header, Session-Cookie HttpOnly/SameSite, CSRF/Origin, SQL-Injection als Text, Maskierung (323 Stellen), Login-Rate-Limit (429 nach 10), Geräte-/Admin-Rechte.
- **Bekannte Restrisiken:** kein externer Pentest, kein Verschlüsselungsschutz auf Datenerhalt-Ebene jenseits des Betriebssystems, Restore invalidiert Sitzungen (Users werden ersetzt), keine automatischen Erinnerungs-Mails, keine Volltextsuche.

## 5. Abschlussprüfung (tatsächliche Ausführungen)

| Prüfung | Ergebnis |
|---|---|
| Backend-Suite (CI-Job, `npm test`) | **326/326** in CI; lokal am 25.12.2026 **331/329/0/2**, 0 fehlerhaft |
| Backup-Modul (Backup-Job) | **30/30** |
| Sicherheits-Findings | **7/7** |
| Browser-Suite vollständig (`run-all.js`) | CI **224/224** (51789700609); lokal 218/224 mit 6 Zustandsfehlern |
| DMS-Browser (10 Gruppen) | **58/58** inkl. `dms-folder-ui` 7/7 und `dms-empty-table` 6/6 (CI) |
| DMS-Security-Matrix | **5/5** |
| DMS-Browser gesamt | **58/58** |
| Sicherheits-Check `scripts/security-check.js` | **24/24** |
| Android-Unit-Tests (`:app:testDebugUnitTest`) | **42/42** JVM (aktueller Arbeitsstand; 16 neue Regressionstests); Instrumentation kompiliert, aber nicht ausgeführt (Gerät offline) |
| Android-Debug-Build | `android/app/build/outputs/apk/debug/app-debug.apk` (erstellt) |
| Android-Release-Build | `android/app/build/outputs/apk/release/app-release.apk` (signiert, erstellt) |
| Syntax-Checks (`node --check` für geänderte JS-Dateien) | bestanden |
| YAML `.github/workflows/ci.yml` | gültig (js-yaml geparst) |
| `docker-compose.yml` | gültig; App `DMS_STORAGE_DIR=/data/dms` mit persistenter Named Volume `wwp_data:/data` |
| Docker-Runtime (Container starten) | nicht ausgeführt (kein Daemon-/Rechtezugriff; `docker compose config` mit Test-Env valide, ohne Container-Lauf) – Konfiguration statisch geprüft |
| GitHub-Actions-Run | **grün für `82786c3`**: 51789700609, 8/8 Jobs; **Lauf 51799206898 für `33c07b` 7/9 Jobs grün, Docker-Job fehlgeschlagen (Healthcheck), Browser-Job in Progress (kein Ergebnis), Gesamtlauf nicht grün**; frühere grüne Läufe 51557416437/51564489605/51688844848 bleiben historisch gültig |

Bekannte Lücken in der Prüfung (bewusst offen): externer Pentest, Docker-Runtime
(nicht ausgeführt), weitere Android-/Offline-Coverage (parallel umgesetzt,
nicht ausgeführt). Der lokale Backend-Lauf ist 331/329/0/2 (0 Fehler, 2
explizite Skips); Modul allein 30/30, CI-Backend 326/326; der lokale
Browser-Voll-Lauf hat 6 Zustandsfehler (218/224), der CI-Browser-Job 224/224.
CI-Jobs sind isoliert.

## 6. Statusübersicht

| Punkt | Status |
|---|---|
| Backup/Restore Integrität (Count, Base64, SHA, referenzierte Dateien) | **BEHOBEN** (28/28 inkl. A/B, Serverstart-Tests, Fehler A/B-Tests und die Tests aus 3c, 7/7, BR-001…007; atomar: Commit letzter Schritt, Pre-Commit-Rollback, Absturz-Recovery) |
| Fehlende/beschädigte/manipulierte Dateien zuverlässig erkannt | **BEHOBEN** (Upload 400, Restore 422, DB unverändert) |
| Atomare Wiederherstellung / Rückfall bei Fehler | **BEHOBEN** (Temp, Snapshot, Rollback; kein Teil-Erfolg) |
| DMS-Tests in CI verbindlich, Fehler → Job-Fehler | **BEHOBEN** (58/58 inkl. Ordner-UI; 51789700609 grün, 51799206898 Docker-Job fehlgeschlagen, Gesamtlauf nicht grün) |
| Keine stillen Skips / Testanzahl = Protokoll | **BEHOBEN** (CI-Browser 224/224, 0 skips; CI-Backend 326/326, Backup 30/30; lokal 331/329/0/2) |
| Integrationstests echte API-Endpunkte | **BEHOBEN** (`dms-backup-restore`, Matrix, bestehende API-Tests) |
| Doku auf tatsächlichen Stand | **BEHOBEN** |
| Keine bestehenden Funktionen verloren | **BEHOBEN** (volle CI-Browser-/Backend-Suite grün; lokaler Browser-Lauf hat 6 Zustandsfehler) |
| Keine neuen kritischen Sicherheitslücken | **BEHOBEN** (Matrix, Findings, Security-Check 24/24); externer Pentest nicht durchgeführt |
| Ordner-Verwaltung | **BEHOBEN**: API vollständig (Zuweisung/Entzug, 409/404) und UI Zuweisen/Verschieben/Entfernen/aktueller Stand, 7/7; ungültige Ordner 400, fehlende Redaktionsrechte 404 unverändert |
| Docker-Runtime / dauerhafter Speicher zur Laufzeit | **NICHT GETESTET** (Manual vorhanden; CI-Job neu, letzter Lauf Docker-Job fehlgeschlagen/Healthcheck; Konfiguration statisch geprüft: Volume `/data/dms` persistiert) |
| GitHub-Actions-Remote-Lauf | **GRÜN für `82786c3`** (51789700609, 8/8); für `33c07b` 51799206898 mit fehlgeschlagenem Docker-Job, Gesamtlauf nicht grün; frühere Läufe historisch |
| Externer Pentest / Produktionsaudits | **NICHT GETESTET** (außerhalb des Umfangs) |

## 7. Verbleibende Risiken / Empfehlungen

- Vor produktivem Einsatz mit echten Personalakten: externer Sicherheitstest, Backup/Restore-Übung auf einer Kopie, Verschlüsselung/Entschlüsselung des Datenträgers klären, Sitzungs-/Session-Strategie nach Restore dokumentieren.
- Ordnerzuweisung ist API und UI umgesetzt (7/7); keine Ergänzung mehr
  nötig. Nach weiteren Änderungen die 7/7 erneut verifizieren.
- Volltextsuche, Office-Vorschau, Erinnerungs-Mails als bekannte Ausbaupunkte.
- CI für `82786c3` ist bestätigt (51789700609, 8/8); der Lauf
  `51799206898` für `33c07b` hat den Docker-Compose-Integration-Job
  fehlgeschlagen (Healthcheck, Exit 1); Gesamtlauf nicht grün, Reparatur/
  neuer Lauf offen. Die Workflow-Jobs spiegeln die lokalen Befehle
  (Browser-Suite inkl. DMS, `backup-module.test.js` mit eigener Postgres-
  Instanz, neue Docker-Compose-Integration).
- Docker-Lauf/Restore/Persistenz und die parallel umgesetzten
  Android-Offline-/Instrumentationstests sind noch nicht grün nachgewiesen;
  der 72-Stunden-Hardwaretest ist nicht ausgeführt (ausstehend).

## 8. Produktionsreife

Die DMS-Kernfunktionen (Verwaltung, Versionen, Freigaben, Berechtigungen, Backup/Restore) sind umgesetzt und mit Automatisierung nachgewiesen; die wichtigsten Integrations- und Sicherheitsfälle grün. Ordnerzuweisung ist API und UI umgesetzt (7/7). Für einen produktiven Einsatz mit echten Personalakten sind die in Abschnitt 7 genannten Maßnahmen (externer Test, Restore-Übung, Betriebs-/Verschlüsselungsfragen) zusätzlich nötig; Docker-Runtime, die parallel umgesetzten Android-Offline-/Instrumentationstests und der 72-Stunden-Hardwaretest sind nicht grün nachgewiesen. Der Modulstand ist für interne Nutzung nach diesen Maßnahmen geeignet; er ersetzt kein formales Audit und keine aktuelle Produktionsfreigabe.

## 9. Reproduktion

```bash
# Backend (inkl. Backup-Modul, Findings)
npm test

# Browser-Suite inkl. DMS (Testinstanz auf 8099, Testdatenbank/ABLAGE wie im CI)
export BROWSER_TEST_ENV=/home/xonni/.config/wachtwerk/browsertest.env
export DMS_STORAGE_DIR=/tmp/dms-test-storage
node tests/browser/run-all.js

# Sicherheits-Check (startet eine kurze Instanz mit Standard-Login-Limit)
node scripts/security-check.js

# Android
cd android && ./gradlew :app:testDebugUnitTest :app:assembleDebug :app:assembleRelease
```

Hinweis: Die Testinstanz/DB sind Testdaten; die Produktionsdaten werden nicht angesprochen.


## 7. Dritte Runde: Rollback-Pfad, Advisory Lock, DMS-Rechte (25.12.2026)

> Historische Momentaufnahme zum Code-Stand `0a6650e` (nach `f24cdf3`) und
> CI-Lauf `51688844848`. Aktueller Stand: `33c07b`; CI `51789700609` grün
> (8/8), Lauf `51799206898` Docker-Job fehlgeschlagen (Healthcheck), Gesamtlauf nicht grün. Lokaler Backend-Lauf
> 25.12.2026: 331/329/0/2. Die Prüfsummen unten sind zu diesem historischen
> Zeitpunkt gültig.

### A. Journal bleibt im Restore-Pfad bei Rollback-Fehler erhalten
- Befund: `restoreBackup()` hat im äußeren Finale das Staging-Verzeichnis auch dann gelöscht, wenn der Datei-Rollback nach einem Fehler fehlgeschlug. Journal/Snapshot waren dann weg, obwohl Dateien teilweise neu/alt waren; die Recovery hätte keinen Fundment mehr.
- Korrektur (`server/backup.js`): Der Rollback läuft im inneren Handler. Schlägt er fehl, bleibt das Staging-Verzeichnis (Journal + Snapshot) erhalten, das Ergebnis enthält `journalDir`, und die Route meldet den Pfad. Die DB-Verbindung wird in jedem Fall freigegeben, die Transaktion immer beendet (auch beim simuliertem Absturz vor dem Swap, damit der Pool keine offene Transaktion leakt). Ein abgelehnter Restore-Sperre lässt die Verbindung normal frei.
- Test: „Fehler A (Restore-Pfad): Rollback-Fehler lässt Journal/Snapshot erhalten“ — Trigger auf `wwp_restore_state` scheitert nach dem Swap, die Zieldatei ist schreibgeschützt; erwartet: `ok=false`, `journalDir`, Journal/Snapshot vorhanden, DB alt, Datei neu; anschließend `recoverInterruptedRestore` repariert erfolgreich.
- Backup-Modul: 30/30 (28 alt + 2 neu).

### B. Parallele Restores durch Advisory Lock gesperrt
- Befund: Der Restore-Router ruft `restoreBackup()` direkt auf; ohne Sperre konnten mehrere Prozesse denselben Marker `wwp_restore_state` (id=1) parallel beschreiben.
- Korrektur (`server/backup.js`): `pg_try_advisory_lock` mit festem Zwei-Int-Namespace vor Recovery/Sicherung, gehalten bis Commit/Rollback, in einem Finale freigegeben (session-behaftet; bei Prozessabbruch gibt PostgreSQL frei). Konflikt: `ok=false` mit klarer Meldung, keine Datenänderung; die Route antwortet 422 (wie andere Restore-Fehler).
- Test: „Fehler B: Parallele Restores werden durch die Advisory Lock ausgeschlossen“ — hält die Sperre auf einer zweiten Connection, zweiter Restore wird abgelehnt (Daten unverändert), nach Freigabe erfolgreich.

### C. DMS-Audit-Härtung nach den Migrationen, gültige Sequenz-Rechte
- Befund: `hardenAuditTable()` lief im DMS-Router, der vor den Migrationen erzeugt wird (auf frischer DB existierte `dms_audit` nicht); die Sequenz-Anweisung nutzte `DELETE/TRUNCATE`, was für Sequenzen ungültig ist (`invalid privilege type DELETE for sequence`).
- Korrektur:
  - `server/dms/dms-audit.js`: getrennte `REVOKE`s — Tabelle `UPDATE, DELETE, TRUNCATE`, Sequenz nur `UPDATE` (setval); `USAGE`/`nextval` bleibt, damit Einfügen funktioniert. Tabelle/Sequenz werden per `to_regclass`/`pg_get_serial_sequence` gefunden; fehlt die Tabelle, wird sauber übersprungen.
  - `server/index.js`: Aufruf erst nach `await migrate()` (vor `seed()`), Fehler werden geloggt (kein stiller Zustand).
  - `server/dms/dms-router.js`: entfernt der frühe Aufruf.
- Test: `test/dms-audit-hardening.test.js`:
  1. PUBLIC-Rechte per ACL prüfen (Tabelle keine UPDATE/DELETE/TRUNCATE, Sequenz kein UPDATE, USAGE bleibt, INSERT bleibt, Schreiben möglich, idempotent, Aufräumen).
  2. Ohne Tabelle (frische DB) → Skip ohne Fehler.
  3. Serverstart auf frischer Datenbank: kein Fremd-/Fehler-Warning, Rechte nach den Migrationen gesperrt.
  Lokal (Testrolle ohne CREATEDB): 1/3 bestanden, 2 übersprungen (Logmeldung); in CI (Superuser `wwp_test`) laufen alle 3. Manuell zusätzlich verifiziert: `dms_audit` droppen, Server neu starten → keine Warning, ACL ohne PUBLIC-Schreibrechte.

### Prüfsummen
- Backup-Modul: 30/30, 0 fehlerhaft (lokal, frische Testdaten).
- DMS-Audit-Testdatei: lokal 1/3 pass, 2 skipped (kein CREATEDB); in CI 3/3.
- Lokale Serialsuite (`node --test --test-concurrency=1`): 324/326 pass, 0 fehlerhaft, 2 skipped (CREATEDB), Exit 0; in CI 326/326 (die 2 Frische-Tests laufen mit Superuser).
- CI-Lauf 51688844848: Backend-/Backup-/Docs-Jobs grün; Gesamtlauf nach Abschluss bestätigt.
