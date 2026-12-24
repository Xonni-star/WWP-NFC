# DMS – Änderungsverlauf

## 23.12.2026 – Korrekturen: Backup-/Restore-Integrität, CI-Anbindung, Dokumentation

### Behoben (Fehler 1: Backup/Wiederherstellung)
- `dmsFileCount` wird beim Restore mit der tatsächlichen Anzahl der Dateien verglichen; Abweichung → Abbruch.
- Jede Datei wird strikt als Base64 geprüft (Alphabet/Länge/Roundtrip) und gegen SHA-256 geprüft; `saveUploadedBackup` prüft das jetzt schon beim Upload.
- Die Vollständigkeit wird gegen die Datenbank geprüft: jede referenzierte `storage_name` (auch alte Versionen) muss im Backup liegen. Fehlende Dateien führen zu einem Abbruch, nicht zu einem Teil-Erfolg.
- Beim Backup-Erstellen wird abgewiesen, wenn eine referenzierte Datei fehlt – es entsteht kein unvollständiges Backup.
- Restore: Dateien werden vor der Datenbanktransaktion in einen Temp-Bereich kopiert und dort geprüft; danach Dateien verschieben (Snapshot überschriebener Dateien), Datenbank committen und nachprüfen. Bei Fehlern werden die alten Dateien zurückgeholt; es gibt keinen „DB neu / Dateien fehlt“-Zustand.
- Erweiterte Tests: Anzahl, abweichende Anzahl, fehlende referenzierte Datei, fehlende Datei beim Backup, ungültiges Base64, Rollback (16/16 im Modultest; 7/7 über die API).

### Behoben (Fehler 2: DMS-Tests in CI)
- `tests/browser/run-all.js` führt jetzt alle DMS-Gruppen aus: `dms-api`, `dms-approvals`, `dms-employee`, `dms-folders`, `dms-permissions`, `dms-ui` und neu `dms-backup-restore` (46 Prüfungen).
- Neuer Integrationstest `dms-backup-restore.test.js` über die echten API-Endpunkte (manipulierte Prüfsumme, fehlende Datei, ungültiges Base64, gültiger Restore, Rollen).
- CI: eigener Job `backup-restore` mit Postgres + Testinstanz + `backup-module.test.js`; Browser-Job setzt `DMS_STORAGE_DIR=/tmp/dms-test-storage` und leert die Ablage, damit Testdateien nicht in der Produktionsablage landen und das Aufräumen passt.
- Testdatenbank: alte `perm-*`-Artifact-Freigaben werden am Start der DMS-Rechtetests entfernt (maskierten sonst Rechteprüfungen).

### Dokumentation
- `DMS-FINAL-REPORT.md`, `DMS-TESTING.md`, `DMS-BACKUP-RESTORE.md`, `DMS-ARCHITECTURE.md` auf den tatsächlichen Stand von `main` korrigiert (Alt-Aussagen zu fehlenden Ordnern, fehlenden Screenshots und alten Testzahlen entfernt).

### Offen
- Siehe „Bekannte Einschränkungen“ im Abschlussbericht (keine Volltextsuche, keine Office-Vorschau, kein externer Pentest, Restore invalidiert Sitzungen, hartes Absturzfenster zwischen Datei- und DB-Commit mit Rückfall über das Sicherheitsbackup).

## 23.12.2026 – Phase 0 bis 5

### Neu
- **Datenbank** (`db/migrations/013_dms.sql`, additiv): 10 Tabellen `dms_*`, 7 Grundkategorien. Keine bestehende Tabelle geändert.
- **Server** (`server/dms/`):
  - `dms-storage.js` – Ablage außerhalb des Webroots, Dateityp am Inhalt, SHA-256 bei jedem Lesen, atomares Schreiben.
  - `dms-permissions.js` – serverseitiges Berechtigungskonzept (Rollen, Akte, Vertraulichkeit, eigene freigegebene Dokumente).
  - `dms-audit.js` – append-only-Protokoll ohne Dateiinhalte.
  - `dms-router.js` – Dokumente, Versionen, Schlagworte, Personal-/Objektakten, Fristen, Kunden/Verträge, Freigaben, Archiv, Audit.
- **Oberfläche** (`public/main-app.js`, `server/views/app.html`): Menüpunkt „Dokumente (DMS)", Tabs, Liste/Suche/Filter, Upload, Details, Download, Freigaben.
- **Backup** (`server/backup.js`): sichert und wiederherstellt jetzt auch die DMS-Dokumentdateien mit Prüfsumme.
- **Dokumentation:** `DMS-ARCHITECTURE`, `DMS-DATABASE`, `DMS-PERMISSIONS`, `DMS-SECURITY`, `DMS-BACKUP-RESTORE`, `DMS-TESTING`, `DMS-USER-MANUAL`, `DMS-CHANGELOG`.
- **Tests:** `dms-api` 11/11, `dms-ui` 6/6, `dms-approvals` 6/6, `dms-permissions` 5/5, `backup-module` 11/11.

### Gefundene und behobene Fehler
| Fehler | Auswirkung | Korrektur |
|---|---|---|
| Endlosschleife `render → loadDms → render` | DMS-Ansicht blockierte die Tabs | Laden nur beim Wechsel der Ansicht |
| `pool.query('BEGIN')` für Transaktionen | Dokument + Version konnten getrennt gespeichert werden (Version fehlte) | `withTransaction()` auf einer Verbindung |
| Fristen-Abfrage mit `$1` ohne Parameter | HTTP 500 beim Laden der Fristen | Parameter übergeben |
| Upload-Prüfung für Personalakten verworren | Freigabe wurde nicht sauber geprüft | klare Trennung Einsicht/Bearbeitung |

### Offen / Einschränkungen
- Keine Volltextsuche in PDF/Office (nur Metadaten).
- Kein externer Schwachstellen-Scanner gegen das DMS.
- Verschlüsselung im Ruhezustand ist Serveraufgabe (nicht eingerichtet).
- `pg_dump`-Binary auf dem Prüfrechner nicht verfügbar.

### Nachsteuerung derselben Abnahme (Testisolation und Nachweis)
- Neuer `dms-security-matrix.test.js` (5/5): Ohne Freigabe 404; can_view nur Lesen; can_edit ohne approve bearbeiten ja/freigeben nein; can_approve ohne edit freigeben ja/bearbeiten nein; Eigenfreigabe abgelehnt. Jede Rolle in eigenem Browser-Kontext, eigene Konten/Daten, Aufräumung im `finally`.
- `dms-employee.test.js`: erzeugt bei fehlendem Seed-Paar ein eigenes Mitarbeiterkonto/Personalakte (inkl. vollständiger `employees.data`) und räumt Dokument, Versionen, Dateien, Berechtigungen, Konto und Personalakte in korrekter FK-Reihenfolge ab. Kein Anhängen an fremde/veraltete Seed-Daten.
- `scripts/ci-browser-fixtures.js`: verknüpft das Mitarbeiterkonto mit einer tatsächlich existierenden Personalakte (früher feste ID `e-001`, die zum Seed-Schema `e1` passte → dangling FK/404).
- `dms-backup-restore.test.js`: nutzt die exakte `storage_name` der hochgeladenen Version (nicht den SHA, es könnten Duplikate geben) und räumt die Testablage korrekt ab.
- DMS-Negativprüfungen akzeptieren 403 **oder** 404: Die API verrät bei fehlendem Recht bewusst keine Existenz (404), 403 ist ebenfalls ein Abweisen. Beide werden als abgewiesen gewertet; positiv bleibt 200.
- CI-Browser-Job (Fix nach CI-Fehler): Die DMS-Tests gewähren Freigaben jetzt dem angemeldeten Admin-Konto (`admin@wwp-test.local`) statt des ersten Admins nach `id` (auch `dms-permissions`/DR-001). Vorher konnte ein anderer Admin (z. B. Fixture/DB-Reihenfolge, wie im CI) die Freigabe erhalten, während die Session `admin@wwp-test.local` sie nicht hatte → 404/403 bei Upload/Version in `dms-api`, `dms-approvals`, `dms-employee` und 403 in `dms-permissions` (DR-001). A/B mit zusätzlichem Admin `a-admin` (sortiert vor `u-admin`): Original-Tests 17/22 (DMS-006/007/008, FR-001…005, EM-001…), korrigiert 22/22; `dms-permissions` mit Decoy 5/5 (DR-001 vorher 403, jetzt 201).
- Gesamt DMS-Browser-Tests: 40/40 (sieben Gruppen) + 5/5 Matrix = **45/45**.
