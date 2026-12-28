-- Unbestätigte Terminal-Buchungen werden getrennt von Arbeitszeitereignissen
-- dauerhaft aufbewahrt. Diese Tabellen schreiben niemals nach
-- time_tracking_events und besitzen keine automatische Aufbewahrungs-Löschung.

CREATE TABLE IF NOT EXISTS time_tracking_quarantine_records (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL REFERENCES time_tracking_devices(id) ON DELETE RESTRICT,
  sequence_no BIGINT NOT NULL CHECK (sequence_no >= 0),
  original_payload_enc TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  original_status TEXT NOT NULL
    CHECK (original_status IN ('pending','conflict','rejected','confirmed','restored_quarantine')),
  device_security_status TEXT NOT NULL,
  trust_status TEXT NOT NULL DEFAULT 'unreviewed'
    CHECK (trust_status IN ('unreviewed','device_blocked','device_revoked','legacy_device')),
  quarantine_status TEXT NOT NULL DEFAULT 'stored'
    CHECK (quarantine_status IN ('stored','integrity_conflict','reviewed')),
  original_created_at BIGINT,
  original_last_attempt_at BIGINT,
  error_code TEXT,
  conflict_reason TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  CHECK (length(operation_id) BETWEEN 1 AND 100)
);

CREATE INDEX IF NOT EXISTS time_tracking_quarantine_device_received_idx
  ON time_tracking_quarantine_records(device_id, received_at DESC);
CREATE INDEX IF NOT EXISTS time_tracking_quarantine_status_received_idx
  ON time_tracking_quarantine_records(quarantine_status, received_at DESC);

CREATE TABLE IF NOT EXISTS time_tracking_quarantine_conflicts (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  device_id TEXT NOT NULL REFERENCES time_tracking_devices(id) ON DELETE RESTRICT,
  existing_payload_sha256 TEXT NOT NULL CHECK (existing_payload_sha256 ~ '^[0-9a-f]{64}$'),
  incoming_payload_enc TEXT NOT NULL,
  incoming_payload_sha256 TEXT NOT NULL CHECK (incoming_payload_sha256 ~ '^[0-9a-f]{64}$'),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS time_tracking_quarantine_conflicts_operation_idx
  ON time_tracking_quarantine_conflicts(operation_id, received_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS time_tracking_quarantine_conflicts_idempotency_idx
  ON time_tracking_quarantine_conflicts(operation_id, incoming_payload_sha256);

CREATE TABLE IF NOT EXISTS time_tracking_quarantine_audit (
  id TEXT PRIMARY KEY,
  quarantine_id TEXT NOT NULL REFERENCES time_tracking_quarantine_records(id) ON DELETE RESTRICT,
  actor_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (action IN ('received','integrity_conflict','reviewed')),
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS time_tracking_quarantine_audit_record_idx
  ON time_tracking_quarantine_audit(quarantine_id, created_at DESC);
