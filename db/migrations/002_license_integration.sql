CREATE TABLE IF NOT EXISTS license_local_state (
  id INT PRIMARY KEY CHECK (id = 1),
  installation_id TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS license_installations (
  id TEXT PRIMARY KEY,
  license_id TEXT NOT NULL,
  tenant_id TEXT,
  kid TEXT,
  artifact JSONB,
  status TEXT NOT NULL DEFAULT 'unconfigured',
  entitlements JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMPTZ,
  last_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT license_installations_status_check CHECK (
    status IN ('unconfigured','active','offline','offline_expired','expired','revoked','invalid')
  )
);
CREATE INDEX IF NOT EXISTS license_installations_license_idx ON license_installations (license_id);
CREATE INDEX IF NOT EXISTS license_installations_status_idx ON license_installations (status);

CREATE TABLE IF NOT EXISTS license_verifications (
  id BIGSERIAL PRIMARY KEY,
  installation_id TEXT,
  license_id TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  entitlements JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS license_verifications_checked_idx ON license_verifications (checked_at DESC);
