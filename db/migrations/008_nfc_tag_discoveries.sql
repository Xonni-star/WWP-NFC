CREATE TABLE IF NOT EXISTS time_tracking_tag_discoveries (
  tag_id TEXT PRIMARY KEY,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  scan_count INTEGER NOT NULL DEFAULT 1 CHECK (scan_count >= 1),
  last_device_id TEXT,
  last_site_id TEXT
);

CREATE INDEX IF NOT EXISTS time_tracking_tag_discoveries_last_seen_idx
  ON time_tracking_tag_discoveries(last_seen_at DESC);
