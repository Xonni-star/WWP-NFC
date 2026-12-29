# Datenbank

## Struktur

- `db/schema.sql` – Basisschema (Benutzer, Personal, Kunden, Objekte, Dienste,
  Abwesenheiten, Anträge, Sessions, Einstellungen, Audit-Log).
- `db/migrations/*.sql` – ausschließlich additive Migrationen, beim Start
  sortiert ausgeführt (`server/index.js` → `migrate()`). Jede Migration ist
  idempotent (`IF NOT EXISTS`).

| Migration | Inhalt |
|---|---|
| `002_license_integration.sql` | historische Lizenzintegration |
| `003_time_tracking_core.sql` | Zeiterfassungs-Tabellen (Geräte, Ausweise, Ereignisse, Korrekturen, Sync-Receipts) |
| `004_time_tracking_accounts.sql` | `effective_time`, Zeitkonten |
| `005_time_tracking_terminal.sql` | Aktivierungsstatus, Geräteereignisse |
| `006_remove_license.sql` | Lizenzverwaltung entfernt |
| `007_device_identity_security.sql` | Geräteidentität, Sicherheitsstatus, Auth-Challenges |
| `008_nfc_tag_discoveries.sql` | Scan-Log für NFC-UIDs |
| `009_terminal_geofence.sql` | Radius-Spalte (Standortprüfung wurde zurückgenommen, Spalte bleibt harmlos) |
| `010_break_auto_checkout.sql` | Automatisches Ausbuchen nach zu langer Pause |
| `011_admin_nfc_access.sql` | Admin-NFC-Zugriff/Challenge-Zweck |
| `012_attestation_challenge_purpose.sql` | Zweck bei Attestation-Challenges |
| `013_dms.sql` | DMS-Dokumente, Versionen, Freigaben, Audit |
| `014_wachbuch_core.sql` | Online-Wachbuch: Kategorien, Objektzuordnungen, Einträge, Revisionen, Anhänge, Append-only-Audit mit Hash-Kette; Trigger gegen UPDATE/DELETE/TRUNCATE |
| `015_wachbuch_audit_hash_columns.sql` | `before_hash`/`after_hash` im Audit für die Zeilenprüfsumme der Kette |
| `019_offline_quarantine.sql` | Offline-Quarantäne: `time_tracking_quarantine_records`, `-conflicts`, `-audit` (append-only, SHA-256-Hashkette, Identity/`seq`, Review/Pflichtbegründung), `-audit_chain` (Anchor); additiv/idempotent, Migration 018→019 |

## Offline-Quarantäne (Migration 019)

- `time_tracking_quarantine_records`: eine Quarantänezeile pro Operation/Conflict; `operation_id` unique, Device/Site/Status/Payload-Hash/Originalstatus/Zeitstempel, Review-Benutzer/Rolle/Notiz/Entscheidung; Status `received/validated/in_review/approved_for_manual_processing/rejected/integrity_conflict/completed/failed`; `approved_for_manual_processing` bedeutet manuelle Freigabe, **keine** automatische Buchung.
- `time_tracking_quarantine_conflicts`: Konflikt/Idempotenz je Operation+Payload-Hash; Original-/Incoming-Payload-Hashes.
- `time_tracking_quarantine_audit`: append-only (Trigger gegen UPDATE/DELETE/TRUNCATE), `seq` Identity, `quarantine_id`/Actor/Rolle/Action/Resultat/`detail_sha256`/`prev_hash`/`entry_hash`/`hash_algorithm`; System-Events `export` dürfen `quarantine_id` NULL haben.
- `time_tracking_quarantine_audit_chain`: genau ein Anchor-Row; INSERT-Trigger setzt/verifiziert die Kette und fortgeführt den Anchor; parallele Uploads serialisiert.
- Restore/Recovery: DMS-Backup/Restore setzt die Append-only-Trigger für die Quarantäne-Audit-Tabelle während der Restore-Transaktion aus, reaktiviert sie nach den Inserten und prüft die Kette/Anchor vor Commit (fail-closed); normale App-Pfade bleiben append-only. `OVERRIDING SYSTEM VALUE` für Identity-Spalten erlaubt die Wiederherstellung der gespeicherten Sequenzen.
- Rechte/Grenzen: Rollen/Objekt-Scope/Pflichtbegründung/403/409/400 im Router; DB-Administrator kann Daten ändern (dokumentierte Grenze); kein externer WORM/Anker; `.com`/`.de` Daten nur nach Freigabe/Backup.

## Objekte und Mitarbeiter

Die Stammdaten liegen als JSONB (`employees.data`, `sites.data`,
`customers.data`). Spalten wie `number`, `employee_id` oder `site_id` sind
Ableitungen für Verknüpfungen. Beispiel: der Objektname steht in
`sites.data->>'name'`, nicht in einer eigenen Spalte.

## Zeiterfassung

- `time_tracking_events` – akzeptierte Buchungen (Mitarbeiter, Objekt, Schicht,
  Gerät, Ausweis, Ereignistyp, Client-/Server-/effektive Zeit, Zustand, Quelle).
- `time_tracking_sync_receipts` – idempotente Antworten je Operation-ID.
- `time_tracking_device_auth_challenges` – einmalige Challenges für Geräte.
- `time_tracking_tag_challenges` – Challenges für sichere NFC-Tags.
- `time_tracking_tag_discoveries` – aggregiertes Scan-Log pro UID.

## Sicherungen

- `scripts/backup.sh` und `scripts/restore.sh` für Datenbank-Backups.
- Vor riskanten Datenänderungen werden zusätzlich JSON-Sicherungen abgelegt
  (z. B. Schichten vor dem Leeren des Dienstplans).
