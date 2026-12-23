# DMS – Datenbank

Stand: 23.12.2026 · Migration `013_dms.sql` · additiv, keine bestehende Tabelle geändert.

## Grundsätze
- Alle DMS-Tabellen beginnen mit `dms_`.
- Verweise auf bestehende Tabellen (`employees`, `sites`, `customers`, `users`) sind `ON DELETE RESTRICT`: Ein Dokument verschwindet nie stillschweigend, weil ein Mitarbeiter oder Objekt gelöscht wird.
- Dokumente werden **weich** gelöscht (`deleted_at`), damit ein Fehler rückgängig gemacht werden kann.
- Versionen werden nie überschrieben – jede ist eine eigene Zeile.

## Tabellen
| Tabelle | Zweck | Wichtige Spalten |
|---|---|---|
| `dms_categories` | Kategorien | `id`, `name`, `scope`, `sortierung`, `aktiv` |
| `dms_folders` | Ordner | `id`, `name`, `parent_id`, `scope` |
| `dms_documents` | Dokumentkopf | `titel`, `category_id`, `employee_id`, `site_id`, `customer_id`, `status`, `vertraulichkeit`, `current_version`, `gueltig_ab`, `laeuft_ab`, `vertrag_von`, `vertrag_bis`, `kuendigungsfrist`, `verantwortlich`, `deleted_at` |
| `dms_document_versions` | Jede Dateiversion | `version_no`, `original_name`, `storage_name` (eindeutig), `mime_type`, `size_bytes`, `sha256`, `change_note`, `created_by` |
| `dms_tags` / `dms_document_tags` | Schlagworte | `name` / `document_id`, `tag_id` |
| `dms_approvals` | Freigabevorgänge | `version_no`, `status`, `submitted_by`, `decided_by`, `decided_at`, `reason` |
| `dms_permissions` | Ausdrückliche DMS-Freigaben | `user_id`, `employee_id`, `site_id`, `can_view`, `can_edit`, `can_approve`, `granted_by` |
| `dms_audit` | Append-only-Protokoll | `at`, `user_id`, `user_email`, `action`, `document_id`, `result`, `detail` (JSONB – **nie Dateiinhalte**) |
| `dms_settings` | Einstellungen | `max_upload_bytes`, `allowed_types`, `aufbewahrung_tage` |

## Beziehungen
```
employees ─┐
sites ─────┼── dms_documents ── dms_document_versions
customers ─┘        │                    (storage_name -> Datei in der Ablage)
users ──────────────┤
                    ├── dms_approvals
                    ├── dms_document_tags ── dms_tags
                    └── dms_audit (document_id)
users ── dms_permissions ── employees / sites
```

## Dateispeicherung
Die eigentlichen Dateien liegen **nicht** in PostgreSQL, sondern außerhalb des Webroots
(`DMS_STORAGE_DIR`, Standard `~/.local/share/wachtwerk/dms/<2 Zeichen>/<uuid>`).
Die Datenbank enthält nur den internen Bezeichner (`storage_name`), nie den Pfad.

## Konsistenzregeln
- Eine Version gehört immer zu genau einem Dokument (`UNIQUE (document_id, version_no)`).
- `storage_name` ist eindeutig – eine Datei kann nicht zwei Versionen zugeordnet sein.
- `current_version` zeigt auf eine vorhandene Version (beim Schreiben in einer Transaktion gesetzt).
- Prüfsumme `sha256` ist bei jeder Version Pflicht und wird bei jedem Lesen verglichen.

## Backup
`server/backup.js` sichert alle Tabellen **und** die Dokumentdateien (mit Prüfsumme). Ein Restore stellt beides wieder her und meldet fehlende oder beschädigte Dateien.
