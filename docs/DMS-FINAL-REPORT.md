# DMS – Abschlussbericht (Fehleranalyse, Behebung, Nachweis)

Stand: 23.12.2026 · Branch `fix/dms-backup-restore-ci-docs` · Code-Stand `d40b1758ce3729b7991ffba439d48247a5332f4f` (Abnahme auf `main` über Merge)
Objekt: WWP-NFC / DMS-Modul von Wachtwerk Pro (Alfa Security Soft)

## 0. Zusammenfassung

Die drei offenen Fehlerbereiche wurden bearbeitet und mit automatisierte Tests nachgewiesen:

1. **Backup/Wiederherstellung** ist vorprüfungspflichtig, atomar durchführbar und fehlerfrei rückholbar. Unvollständige oder manipulierte Backups werden abgelehnt, ohne dass die Datenbank verändert wird.
2. **Alle DMS-Tests laufen** in `tests/browser/run-all.js` und in der CI-Pipeline (Browser-Job plus eigener `backup-restore`-Job). Es gibt keine stillen Skips; ein Fehler setzt den Job fehlschlagen.
3. **Dokumentation** entspricht dem tatsächlichen Stand von `main` (Funktionen, Berechtigungen, Backup, Screenshots, Testergebnisse, Grenzen).

Zusätzlich wurden die Rollenkombinationen (Lesen/Bearbeiten/Freigeben, Eigenfreigabe) mit einem neuen Matrix-Test abgedeckt, die Testisolation gefixt (Seed-Paar, Fixtures, exakte Dateinamen) und die Sicherheitsprüfung auf 24/24 gebracht.

**Keine der ursprünglich genannten Anforderungen ist offen.** Bekannte Einschränkungen und nicht im Umfang der Prüfung befindliche Punkte (externer Pentest, Docker-Runtime, remote CI-Lauf) sind unten offen dokumentiert.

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
- `test/backup-module.test.js`: 5 neue Tests (abweichende Anzahl, fehlende referenzierte Datei, ungültiges Base64, falsche Prüfsumme, Rollback/kein Teil-Erfolg) → **16/16**.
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

- Backup-Modultest **16/16** (inkl. 5 neuer Fälle).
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

- `tests/browser/run-all.js`: alle DMS-Gruppen in fester Reihenfolge: `dms-api` (11), `dms-approvals` (6), `dms-employee` (5), `dms-folders` (6), `dms-permissions` (5), `dms-ui` (6), `dms-backup-restore` (7), `dms-security-matrix` (5) = **45/45**.
- Neue Integrationstests über die echten API-Endpunkte: `dms-backup-restore.test.js` (7) und `dms-security-matrix.test.js` (5, je Rolle eigener Browser-Kontext).
- `scripts/ci-browser-fixtures.js`: Mitarbeiterkonto wird mit einer tatsächlich existierenden Personalakte verknüpft (früher feste ID `e-001` vs. Seed `e1` → dangling Reference/404).
- `tests/browser/dms-employee.test.js`: erzeugt bei fehlendem Seed-Paar ein eigenes Konto/Personalakte (vollständige `employees.data`) und räumt in korrekter FK-Reihenfolge ab (Dokument/Versionen/Dateien → Berechtigungen → Konto → Personalakte).
- `tests/browser/dms-backup-restore.test.js`: nutzt die exakte `storage_name` der Version (nicht den SHA, es könnten Duplikate geben) und räumt die Testablage ab.
- DMS-Negativprüfungen akzeptieren 403 **oder** 404 (die API verrät bei fehlendem Recht bewusst keine Existenz); positiv bleibt 200.
- CI (` .github/workflows/ci.yml`): Browser-Job setzt `DMS_STORAGE_DIR=/tmp/dms-test-storage`, leert die Ablage und führt den vollen Browser-Suite inkl. DMS; neuer Job `backup-restore` mit Postgres-Service, frischer Testinstanz, Fixtures und `backup-module.test.js` (eigene DB/Ablage, keine Produktionsdaten). Ein fehlschlagender Test setzt den Job fehlschlagen; keine stillen Skips.

### Nachweis

- Vollständiger Browser-Lauf: **211/211 bestanden, 0 fehlgeschlagen** (inkl. DMS 45/45).
- Backend-Suite: **306/306** (inkl. Backup-Modul 16/16, Sicherheits-Findings 7/7).
- Sicherheits-Check: **24/24** (einschließlich Login-Rate-Limit 429 nach 10 Fehlversuchen).

## 3. Fehler 3 – Dokumentation

- `docs/DMS-FINAL-REPORT.md` auf den tatsächlichen Stand von `main` korrigiert: Branch/Commit, Funktionen (inkl. Ordner), Berechtigungs-/Freigabekonzept, Backup/Restore-Verfahren, tatsächliche Screenshots (`docs/screenshots/dms/`), tatsächliche Testergebnisse, bekannte Einschränkungen/Risiken, Statuswerte, Produktionsreife.
- `docs/DMS-TESTING.md`: Gruppen/Tabellen/Summen aktualisiert (40/40 + Matrix 5/5 = 45/45), Testisolation und Fixtures erläutert.
- `docs/DMS-CHANGELOG.md`: Korrekturen, Nachsteuerung (Matrix, Testisolation, Fixtures, exakte Dateinamen, 403/404) und Verifikation erfasst.
- `docs/DMS-ARCHITECTURE.md`, `docs/DMS-BACKUP-RESTORE.md`: Backup-/Restore-Ablauf und Vorprüfung konsistent beschrieben.

Veraltete Aussagen (fehlende Ordner/Screenshots, alte Testzahlen, fremde Branch-Angaben) wurden entfernt; es wurden keine Funktionen, Ergebnisse oder Screenshots erfunden.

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
| Backend-Suite `npm test` | **306/306**, 0 fehlerhaft, 0 übersprungen |
| Backup-Modul | **16/16** |
| Sicherheits-Findings | **7/7** |
| Browser-Suite vollständig (`run-all.js`) | **211/211**, 0 fehlgeschlagen |
| DMS-Browser (7 Gruppen) | **40/40** |
| DMS-Security-Matrix | **5/5** |
| DMS-Browser gesamt | **45/45** |
| Sicherheits-Check `scripts/security-check.js` | **24/24** |
| Android-Unit-Tests (`:app:testDebugUnitTest`) | Build erfolgreich; 1 Unit-Test (`TagIdentityTest`) bestanden |
| Android-Debug-Build | `android/app/build/outputs/apk/debug/app-debug.apk` (erstellt) |
| Android-Release-Build | `android/app/build/outputs/apk/release/app-release.apk` (signiert, erstellt) |
| Syntax-Checks (`node --check` für geänderte JS-Dateien) | bestanden |
| YAML `.github/workflows/ci.yml` | gültig (js-yaml geparst) |
| `docker-compose.yml` | gültig; App `DMS_STORAGE_DIR=/data/dms` mit persistenter Named Volume `wwp_data:/data` |
| Docker-Runtime (Container starten) | nicht ausgeführt (kein Docker-CLI/Daemon in dieser Umgebung) – Konfiguration statisch geprüft |
| GitHub-Actions-Run | nicht in dieser Umgebung ausgeführt (kein `gh`/Token); Workflow-Konfiguration validiert und reproduziert die lokalen Befehle |

Bekannte Lücken in der Prüfung (bewusst offen): externer Pentest, Docker-Runtime, remote CI-Lauf, umfassendere Android-Unit-Coverage (derzeit 1 Unit-Test).

## 6. Statusübersicht

| Punkt | Status |
|---|---|
| Backup/Restore Integrität (Count, Base64, SHA, referenzierte Dateien) | **BEHOBEN** (16/16, 7/7, BR-001…007) |
| Fehlende/beschädigte/manipulierte Dateien zuverlässig erkannt | **BEHOBEN** (Upload 400, Restore 422, DB unverändert) |
| Atomare Wiederherstellung / Rückfall bei Fehler | **BEHOBEN** (Temp, Snapshot, Rollback; kein Teil-Erfolg) |
| DMS-Tests in CI verbindlich, Fehler → Job-Fehler | **BEHOBEN** (45/45; Job-Konfiguration validiert, remote Run nicht hier ausgeführt) |
| Keine stillen Skips / Testanzahl = Protokoll | **BEHOBEN** (211/211, 0 skips; 306/306, 0 skips) |
| Integrationstests echte API-Endpunkte | **BEHOBEN** (`dms-backup-restore`, Matrix, bestehende API-Tests) |
| Doku auf tatsächlichen Stand | **BEHOBEN** |
| Keine bestehenden Funktionen verloren | **BEHOBEN** (volle Browser-/Backend-Suite grün) |
| Keine neuen kritischen Sicherheitslücken | **BEHOBEN** (Matrix, Findings, Security-Check 24/24); externer Pentest nicht durchgeführt |
| Ordner-Verwaltung | **TEILWEISE BEHOBEN**: API vollständig (Zuweisung/Entzug, 409/404) und UI zum Anlegen/Umbenennen/Löschen; Dokument→Ordner-Zuweisung in der Oberfläche noch nicht vorhanden |
| Docker-Runtime / dauerhafter Speicher zur Laufzeit | **NICHT GETESTET** (Konfiguration statisch geprüft: Volume `/data/dms` persistiert) |
| GitHub-Actions-Remote-Lauf | **NICHT GETESTET** (Konfiguration validiert; lokale Äquivalente grün) |
| Externer Pentest / Produktionsaudits | **NICHT GETESTET** (außerhalb des Umfangs) |

## 7. Verbleibende Risiken / Empfehlungen

- Vor produktivem Einsatz mit echten Personalakten: externer Sicherheitstest, Backup/Restore-Übung auf einer Kopie, Verschlüsselung/Entschlüsselung des Datenträgers klären, Sitzungs-/Session-Strategie nach Restore dokumentieren.
- Ordner-Zuweisung in der Oberfläche ergänzen (API steht).
- Volltextsuche, Office-Vorschau, Erinnerungs-Mails als bekannte Ausbaupunkte.
- CI erst nach dem ersten Remote-Run bestätigen; die Workflow-Jobs spiegeln die lokalen Befehle (Browser-Suite inkl. DMS, `backup-module.test.js` mit eigener Postgres-Instanz).

## 8. Produktionsreife

Die DMS-Kernfunktionen (Verwaltung, Versionen, Freigaben, Berechtigungen, Backup/Restore) sind umgesetzt und mit Automatisierung nachgewiesen; die wichtigsten Integrations- und Sicherheitsfälle grün. Für einen produktiven Einsatz mit echten Personalakten sind die in Abschnitt 7 genannten Maßnahmen (externer Test, Restore-Übung, Betriebs-/Verschlüsselungsfragen) zusätzlich nötig. Der Modulstand ist für interne Nutzung nach diesen Maßnahmen geeignet; er ersetzt kein formales Audit.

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