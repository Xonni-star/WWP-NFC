# DMS – Änderungsverlauf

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
