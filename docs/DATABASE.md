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
| `016_backup_offsite.sql` | Offsite-Backup-Protokoll |
| `017_dms_approval_stale_backfill.sql` | DMS-Approval-Backfill |
| `018_dms_approval_self_approval.sql` | DMS-Selbstfreigabe |
| `019_offline_quarantine.sql` | Quarantänespeicher für unbestätigte Terminal-Buchungen (separat von `time_tracking_events`), Konflikte und Audit |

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
