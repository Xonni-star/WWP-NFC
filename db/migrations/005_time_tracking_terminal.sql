ALTER TABLE time_tracking_devices
  ADD COLUMN IF NOT EXISTS activation_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS activated_by TEXT REFERENCES users(id) ON DELETE RESTRICT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'time_tracking_devices_activation_status_check'
      AND conrelid = 'time_tracking_devices'::regclass
  ) THEN
    ALTER TABLE time_tracking_devices
      ADD CONSTRAINT time_tracking_devices_activation_status_check
      CHECK (activation_status IN ('pending','active','revoked'));
  END IF;
END $$;

ALTER TABLE time_tracking_sync_receipts
  ADD COLUMN IF NOT EXISTS device_id TEXT REFERENCES time_tracking_devices(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS tag_id TEXT REFERENCES time_tracking_tags(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS employee_id TEXT REFERENCES employees(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS server_status TEXT;

CREATE INDEX IF NOT EXISTS time_tracking_sync_receipts_device_idx
  ON time_tracking_sync_receipts(device_id, received_at DESC);

CREATE TABLE IF NOT EXISTS time_tracking_device_events (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES time_tracking_devices(id) ON DELETE RESTRICT,
  actor_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS time_tracking_device_events_device_idx
  ON time_tracking_device_events(device_id, created_at DESC);
