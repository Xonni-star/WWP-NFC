CREATE TABLE IF NOT EXISTS time_tracking_devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active',
  registration_secret_enc TEXT,
  app_version TEXT,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT time_tracking_devices_status_check
    CHECK (status IN ('active','suspended','disabled'))
);
CREATE INDEX IF NOT EXISTS time_tracking_devices_site_idx
  ON time_tracking_devices(site_id, status);

CREATE TABLE IF NOT EXISTS time_tracking_tags (
  id TEXT PRIMARY KEY,
  tag_type TEXT NOT NULL,
  site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT,
  employee_id TEXT REFERENCES employees(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active',
  label TEXT,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT time_tracking_tags_type_check
    CHECK (tag_type IN ('standard','secure')),
  CONSTRAINT time_tracking_tags_status_check
    CHECK (status IN ('active','suspended','disabled'))
);
CREATE INDEX IF NOT EXISTS time_tracking_tags_site_idx
  ON time_tracking_tags(site_id, status);
CREATE INDEX IF NOT EXISTS time_tracking_tags_employee_idx
  ON time_tracking_tags(employee_id, status);

CREATE TABLE IF NOT EXISTS time_tracking_tag_challenges (
  id TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  device_id TEXT NOT NULL REFERENCES time_tracking_devices(id) ON DELETE RESTRICT,
  tag_id TEXT NOT NULL REFERENCES time_tracking_tags(id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT time_tracking_tag_challenges_expiry_check
    CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS time_tracking_tag_challenges_active_idx
  ON time_tracking_tag_challenges(device_id, tag_id, expires_at)
  WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS time_tracking_events (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  sequence_no BIGINT,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  shift_id TEXT REFERENCES shifts(id) ON DELETE RESTRICT,
  device_id TEXT NOT NULL REFERENCES time_tracking_devices(id) ON DELETE RESTRICT,
  tag_id TEXT NOT NULL REFERENCES time_tracking_tags(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL,
  client_time TIMESTAMPTZ,
  server_time TIMESTAMPTZ NOT NULL DEFAULT now(),
  state_after TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'accepted',
  source TEXT NOT NULL DEFAULT 'android',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT time_tracking_events_operation_unique UNIQUE (operation_id),
  CONSTRAINT time_tracking_events_type_check
    CHECK (event_type IN ('check_in','break_start','break_end','check_out')),
  CONSTRAINT time_tracking_events_state_check
    CHECK (state_after IN ('checked_in','on_break','checked_out')),
  CONSTRAINT time_tracking_events_status_check
    CHECK (status IN ('accepted','rejected'))
);
CREATE INDEX IF NOT EXISTS time_tracking_events_employee_time_idx
  ON time_tracking_events(employee_id, server_time DESC);
CREATE INDEX IF NOT EXISTS time_tracking_events_site_time_idx
  ON time_tracking_events(site_id, server_time DESC);
CREATE INDEX IF NOT EXISTS time_tracking_events_shift_idx
  ON time_tracking_events(shift_id, server_time);

CREATE TABLE IF NOT EXISTS time_tracking_event_corrections (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES time_tracking_events(id) ON DELETE RESTRICT,
  requested_time TIMESTAMPTZ NOT NULL,
  reason TEXT NOT NULL,
  requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  decided_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT time_tracking_corrections_status_check
    CHECK (status IN ('pending','approved','rejected'))
);
CREATE INDEX IF NOT EXISTS time_tracking_corrections_status_idx
  ON time_tracking_event_corrections(status, created_at DESC);
CREATE INDEX IF NOT EXISTS time_tracking_corrections_event_idx
  ON time_tracking_event_corrections(event_id, created_at DESC);

CREATE TABLE IF NOT EXISTS time_tracking_sync_receipts (
  operation_id TEXT PRIMARY KEY,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  event_id TEXT REFERENCES time_tracking_events(id) ON DELETE RESTRICT,
  error_code TEXT,
  error_detail TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT time_tracking_sync_status_check
    CHECK (status IN ('accepted','duplicate','conflict','rejected'))
);
CREATE INDEX IF NOT EXISTS time_tracking_sync_receipts_time_idx
  ON time_tracking_sync_receipts(received_at DESC);
