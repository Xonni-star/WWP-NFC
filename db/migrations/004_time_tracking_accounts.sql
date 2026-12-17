ALTER TABLE time_tracking_events
  ADD COLUMN IF NOT EXISTS effective_time TIMESTAMPTZ;

UPDATE time_tracking_events
   SET effective_time=COALESCE(effective_time,server_time)
 WHERE effective_time IS NULL;

CREATE INDEX IF NOT EXISTS time_tracking_events_effective_idx
  ON time_tracking_events(employee_id,effective_time DESC);

CREATE TABLE IF NOT EXISTS time_tracking_time_accounts (
  employee_id TEXT PRIMARY KEY REFERENCES employees(id) ON DELETE RESTRICT,
  contract_monthly_minutes INTEGER NOT NULL DEFAULT 0,
  overtime_balance_minutes BIGINT NOT NULL DEFAULT 0,
  leave_balance_days NUMERIC(8,2) NOT NULL DEFAULT 0,
  as_of_date DATE,
  updated_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS time_tracking_time_account_entries (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  period_from DATE NOT NULL,
  period_to DATE NOT NULL,
  planned_minutes INTEGER NOT NULL DEFAULT 0,
  worked_minutes INTEGER NOT NULL DEFAULT 0,
  adjustment_minutes INTEGER NOT NULL DEFAULT 0,
  balance_delta_minutes INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT time_tracking_time_account_period_check
    CHECK (period_from <= period_to)
);
CREATE INDEX IF NOT EXISTS time_tracking_time_account_entries_employee_idx
  ON time_tracking_time_account_entries(employee_id,period_from DESC,period_to DESC);
