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
