-- Externe Offsite-Sicherung: Protokoll der Uebertragungslaeufe.
-- Additiv und idempotent (CREATE TABLE IF NOT EXISTS).
-- status: running | ok | failed. 'not_configured' wird nicht protokolliert,
-- weil ohne Konfiguration kein Lauf stattfindet (Status siehe API).
CREATE TABLE IF NOT EXISTS backup_offsite_runs (
  id bigserial PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'running',
  object_key text,
  size_bytes bigint,
  sha256 text,
  error text
);
CREATE INDEX IF NOT EXISTS backup_offsite_runs_started_idx ON backup_offsite_runs (started_at DESC);
