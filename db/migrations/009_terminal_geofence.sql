ALTER TABLE time_tracking_devices
  ADD COLUMN IF NOT EXISTS geofence_radius_m INTEGER;

CREATE INDEX IF NOT EXISTS time_tracking_devices_geofence_idx
  ON time_tracking_devices(site_id) WHERE geofence_radius_m IS NOT NULL;
