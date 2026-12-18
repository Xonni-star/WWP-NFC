ALTER TABLE time_tracking_devices
  ALTER COLUMN site_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS public_key_pem TEXT,
  ADD COLUMN IF NOT EXISTS security_status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS legacy_auth_allowed BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS android_id TEXT,
  ADD COLUMN IF NOT EXISTS manufacturer TEXT,
  ADD COLUMN IF NOT EXISTS model TEXT,
  ADD COLUMN IF NOT EXISTS android_version TEXT,
  ADD COLUMN IF NOT EXISTS security_patch TEXT,
  ADD COLUMN IF NOT EXISTS key_security_level TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS attestation_status TEXT NOT NULL DEFAULT 'not_provided',
  ADD COLUMN IF NOT EXISTS attestation_json JSONB,
  ADD COLUMN IF NOT EXISTS registered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS last_authenticated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revoked_by TEXT REFERENCES users(id) ON DELETE RESTRICT;

UPDATE time_tracking_devices
   SET security_status = CASE
     WHEN activation_status = 'revoked' OR status = 'disabled' THEN 'revoked'
     WHEN status = 'suspended' THEN 'blocked'
     WHEN status = 'active' THEN 'active'
     WHEN activation_status = 'pending' THEN 'pending'
     ELSE 'active'
   END,
       activation_status = CASE
         WHEN status = 'disabled' THEN 'revoked'
         WHEN status = 'suspended' THEN 'blocked'
         WHEN status = 'active' THEN 'active'
         ELSE activation_status
       END,
       registered_at = COALESCE(registered_at, created_at),
       attestation_status = COALESCE(attestation_status, 'not_provided'),
       legacy_auth_allowed = (public_key_pem IS NULL)
 WHERE registered_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'time_tracking_devices_security_status_check'
       AND conrelid = 'time_tracking_devices'::regclass
  ) THEN
    ALTER TABLE time_tracking_devices
      ADD CONSTRAINT time_tracking_devices_security_status_check
      CHECK (security_status IN ('pending','approved','active','blocked','revoked'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'time_tracking_devices_attestation_status_check'
       AND conrelid = 'time_tracking_devices'::regclass
  ) THEN
    ALTER TABLE time_tracking_devices
      ADD CONSTRAINT time_tracking_devices_attestation_status_check
      CHECK (attestation_status IN ('not_provided','unverified','verified','unsupported','failed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'time_tracking_devices_key_security_level_check'
       AND conrelid = 'time_tracking_devices'::regclass
  ) THEN
    ALTER TABLE time_tracking_devices
      ADD CONSTRAINT time_tracking_devices_key_security_level_check
      CHECK (key_security_level IN ('software','hardware','strongbox','unknown'));
  END IF;
END $$;

ALTER TABLE time_tracking_devices
  DROP CONSTRAINT IF EXISTS time_tracking_devices_activation_status_check;
ALTER TABLE time_tracking_devices
  ADD CONSTRAINT time_tracking_devices_activation_status_check
  CHECK (activation_status IN ('pending','approved','active','blocked','revoked'));

CREATE INDEX IF NOT EXISTS time_tracking_devices_security_status_idx
  ON time_tracking_devices(security_status, created_at DESC);

CREATE TABLE IF NOT EXISTS time_tracking_device_auth_challenges (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  nonce TEXT NOT NULL,
  public_key_pem TEXT,
  metadata JSONB,
  request_method TEXT,
  request_path TEXT,
  request_body_hash TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT time_tracking_device_auth_challenges_purpose_check
    CHECK (purpose IN ('enrollment','request')),
  CONSTRAINT time_tracking_device_auth_challenges_expiry_check
    CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS time_tracking_device_auth_challenges_expiry_idx
  ON time_tracking_device_auth_challenges(expires_at);

CREATE INDEX IF NOT EXISTS time_tracking_tag_challenges_expiry_idx
  ON time_tracking_tag_challenges(expires_at);

CREATE INDEX IF NOT EXISTS time_tracking_device_auth_challenges_active_idx
  ON time_tracking_device_auth_challenges(device_id, expires_at)
  WHERE consumed_at IS NULL;
