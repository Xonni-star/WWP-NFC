CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('management','admin','dispatcher','site_lead','employee')),
  password_hash TEXT NOT NULL,
  totp_secret TEXT,
  totp_enabled BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'Aktiv',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));

CREATE TABLE IF NOT EXISTS sessions (
  sid_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  totp_ok BOOLEAN NOT NULL DEFAULT false,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id TEXT,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY,
  number TEXT,
  data JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  customer_id TEXT,
  data JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS shifts (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  employee_id TEXT,
  data JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS shifts_month_idx ON shifts (date);
CREATE INDEX IF NOT EXISTS shifts_site_idx ON shifts (site_id);

CREATE TABLE IF NOT EXISTS absences (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL,
  date DATE NOT NULL,
  data JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS absences_employee_idx ON absences (employee_id, date);

CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL,
  status TEXT NOT NULL,
  data JSONB NOT NULL
);
UPDATE requests SET status='offen' WHERE status NOT IN ('offen','genehmigt','abgelehnt');
ALTER TABLE requests DROP CONSTRAINT IF EXISTS requests_status_check;
ALTER TABLE requests ADD CONSTRAINT requests_status_check CHECK (status IN ('offen','genehmigt','abgelehnt'));

CREATE TABLE IF NOT EXISTS coverages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  data JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS change_log (
  id TEXT PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL,
  employee_id TEXT,
  site_id TEXT,
  data JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS change_log_at_idx ON change_log (at DESC);

CREATE TABLE IF NOT EXISTS change_seen (
  employee_id TEXT PRIMARY KEY,
  seen_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  id INT PRIMARY KEY CHECK (id = 1),
  data JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
  id INT PRIMARY KEY CHECK (id = 1),
  version INT NOT NULL DEFAULT 1,
  last_dispatch_at TIMESTAMPTZ,
  highlights_cleared_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS schedule_versions (
  id SERIAL PRIMARY KEY,
  site_id TEXT NOT NULL,
  site_name TEXT NOT NULL,
  month TEXT NOT NULL,
  month_label TEXT,
  version INT NOT NULL,
  created_by TEXT,
  recipients INT NOT NULL DEFAULT 0,
  shift_count INT NOT NULL DEFAULT 0,
  snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (site_id, month, version)
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS site_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_failed_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_locked_until TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_counter BIGINT;

ALTER TABLE meta ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS server_settings (
  id INT PRIMARY KEY CHECK (id = 1),
  public_url TEXT,
  smtp_host TEXT,
  smtp_port INT,
  smtp_secure BOOLEAN NOT NULL DEFAULT false,
  smtp_user TEXT,
  smtp_pass_enc TEXT,
  mail_from TEXT,
  mail_from_name TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
