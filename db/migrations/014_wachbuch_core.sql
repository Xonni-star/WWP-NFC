-- Phase 2: Online-Wachbuch – Modulgrundlage, Objektzuordnung und Einträge.
--
-- Additive Migration. Keine Änderung an bestehenden Tabellen/Reihenfolgen.
-- Der App-Start wendet Migrationen sortiert an; vorher wurde ein verifiziertes
-- Backup erstellt. Rückweg: Backup/Restore oder gezieltes Contra-Update.

BEGIN;

-- Kategorien der Wachbuch-Einträge. Die Kategorien folgen den Pflichtenhefts-
-- Kategorien für Ereignisse/Vorfälle; „Sonstiges“ bleibt als Auffangoption.
CREATE TABLE IF NOT EXISTS wachbuch_categories (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global' CHECK (scope IN ('global','site')),
  sort_order INT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO wachbuch_categories (id, code, name, sort_order) VALUES
  ('cat-vorfall', 'vorfall', 'Vorfall', 10),
  ('cat-einbruch', 'einbruch', 'Einbruch', 20),
  ('cat-sachschaden', 'sachschaden', 'Sachschaden', 30),
  ('cat-störung', 'technische_störung', 'Technische Störung', 40),
  ('cat-brand', 'brand', 'Brand', 50),
  ('cat-polizei', 'polizei', 'Polizeieinsatz', 60),
  ('cat-feuerwehr', 'feuerwehreinsatz', 'Feuerwehreinsatz', 70),
  ('cat-erstehilfe', 'erste_hilfe', 'Erste Hilfe', 80),
  ('cat-sicherheitsvorfall', 'sicherheitsvorfall', 'Sicherheitsvorfall', 90),
  ('cat-schlüsselverlust', 'schlüsselverlust', 'Schlüsselverlust', 100),
  ('cat-rundgangabweichung', 'rundgangabweichung', 'Rundgangabweichung', 110),
  ('cat-sonstiges', 'sonstiges', 'Sonstiges', 999)
ON CONFLICT (code) DO NOTHING;

-- Effektive Objektzuweisungen. Die Quellen sind die bestehenden Stammdaten:
-- basis (employees.sites), temp (employees.tempAssignments), shift (shifts),
-- coverage (Vertretung, nur für einsatzberechtigte Rollen) und manual.
-- Die Tabelle ist ein Nachweis/Snapshot, nicht der einzige Quell der Wahrheit:
-- die serverseitige Auflösung liest die bestehenden Daten erneut.
CREATE TABLE IF NOT EXISTS wachbuch_object_assignments (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  source TEXT NOT NULL CHECK (source IN ('base','temporary','shift','coverage','manual')),
  valid_from DATE NOT NULL,
  valid_to DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','expired','revoked')),
  reason TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  supersedes_id TEXT REFERENCES wachbuch_object_assignments(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS wachbuch_object_assignments_lookup_idx
  ON wachbuch_object_assignments (employee_id, valid_from, valid_to, status);
CREATE INDEX IF NOT EXISTS wachbuch_object_assignments_site_idx
  ON wachbuch_object_assignments (site_id, valid_from, valid_to);

CREATE TABLE IF NOT EXISTS wachbuch_assignment_changes (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES wachbuch_object_assignments(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('created','superseded','expired','revoked','restored')),
  reason TEXT,
  actor_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wachbuch_assignment_changes_idx
  ON wachbuch_assignment_changes (employee_id, created_at DESC);

-- Wachbucheintrag. Die Zeile ist der aktuelle Stand; Korrekturen und
-- Stornierungen werden als Revisionen/Nachweise geführt, nicht still gelöscht.
CREATE TABLE IF NOT EXISTS wachbuch_entries (
  id TEXT PRIMARY KEY,
  entry_no TEXT NOT NULL UNIQUE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  shift_id TEXT REFERENCES shifts(id) ON DELETE SET NULL,
  category_id TEXT NOT NULL REFERENCES wachbuch_categories(id),
  entry_type TEXT NOT NULL DEFAULT 'vorfall' CHECK (entry_type IN ('vorfall','hinweis','notiz','mangel','besuch','post','sonstiges')),
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','amended','cancelled')),
  revision INT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  supersedes_id TEXT REFERENCES wachbuch_entries(id) ON DELETE SET NULL,
  cancelled_reason TEXT,
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web','android','api','offline')),
  client_operation_id TEXT,
  device_id TEXT,
  tag_id TEXT,
  assignment_source TEXT,
  assignment_valid_from DATE,
  assignment_valid_to DATE,
  schema_version INT NOT NULL DEFAULT 1,
  integrity_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (length(title) BETWEEN 1 AND 240),
  CHECK (length("text") BETWEEN 1 AND 20000),
  CHECK (revision >= 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS wachbuch_entries_client_op_uq
  ON wachbuch_entries (created_by, client_operation_id)
  WHERE client_operation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS wachbuch_entries_site_time_idx
  ON wachbuch_entries (site_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS wachbuch_entries_employee_time_idx
  ON wachbuch_entries (employee_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS wachbuch_entries_status_idx
  ON wachbuch_entries (status, occurred_at DESC);

-- Append-only-Nachträge/Korrekturen. Jede Änderung erzeugt eine Revision mit
-- vorherigem/nachfolgendem Stand und einer Integritätsprüfsumme.
CREATE TABLE IF NOT EXISTS wachbuch_entry_revisions (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL REFERENCES wachbuch_entries(id) ON DELETE CASCADE,
  revision INT NOT NULL CHECK (revision >= 2),
  action TEXT NOT NULL CHECK (action IN ('amend','cancel')),
  reason TEXT NOT NULL,
  before JSONB NOT NULL,
  after JSONB NOT NULL,
  before_hash TEXT,
  after_hash TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entry_id, revision)
);
CREATE INDEX IF NOT EXISTS wachbuch_entry_revisions_entry_idx
  ON wachbuch_entry_revisions (entry_id, revision DESC);

-- Anhänge (Fotos, Dokumente, Bestätigungen). Polymorpher Bezug; die
-- tatsächliche Datei liegt außerhalb des Webroots und wird per SHA-256 geprüft.
CREATE TABLE IF NOT EXISTS wachbuch_attachments (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('entry','event','patrol_checkpoint','checklist_answer','key_movement','visitor_briefing','ticket')),
  entity_id TEXT NOT NULL,
  storage_name TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  kind TEXT NOT NULL DEFAULT 'file',
  uploaded_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wachbuch_attachments_entity_idx
  ON wachbuch_attachments (entity_type, entity_id, created_at DESC);

-- Append-only-Audit mit Hash-Kette. Eine Zeile referenziert die vorherige
-- Zeile; die Kette wird bei jedem Schreiben neu berechnet und regelmäßig
-- verifiziert. Triggers verhindern UPDATE/DELETE/TRUNCATE.
CREATE TABLE IF NOT EXISTS wachbuch_audit (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  result TEXT NOT NULL CHECK (result IN ('ok','denied','error')),
  reason TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  prev_hash CHAR(64) NOT NULL,
  hash CHAR(64) NOT NULL UNIQUE,
  before_hash CHAR(64),
  after_hash CHAR(64),
  schema_version INT NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS wachbuch_audit_entity_idx
  ON wachbuch_audit (entity_type, entity_id, at DESC);
CREATE INDEX IF NOT EXISTS wachbuch_audit_action_idx
  ON wachbuch_audit (action, at DESC);

CREATE TABLE IF NOT EXISTS wachbuch_audit_state (
  id INT PRIMARY KEY CHECK (id = 1),
  last_hash CHAR(64) NOT NULL,
  last_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO wachbuch_audit_state (id, last_hash)
VALUES (1, repeat('0', 64))
ON CONFLICT (id) DO NOTHING;

-- Append-only-Enforcement. Auch die Laufzeitrolle kann die Historie nicht
-- verändern; die Eigentümerrolle kann Trigger nur aktiv entfernen, was im
-- Audit/Deployment nachvollziehbar sein muss.
CREATE OR REPLACE FUNCTION wachbuch_forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Tabelle % ist append-only', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS wachbuch_audit_no_mutation ON wachbuch_audit;
CREATE TRIGGER wachbuch_audit_no_mutation
BEFORE UPDATE OR DELETE ON wachbuch_audit
FOR EACH ROW EXECUTE FUNCTION wachbuch_forbid_mutation();

DROP TRIGGER IF EXISTS wachbuch_audit_no_truncate ON wachbuch_audit;
CREATE TRIGGER wachbuch_audit_no_truncate
BEFORE TRUNCATE ON wachbuch_audit
FOR EACH STATEMENT EXECUTE FUNCTION wachbuch_forbid_mutation();

DROP TRIGGER IF EXISTS wachbuch_entry_revisions_no_mutation ON wachbuch_entry_revisions;
CREATE TRIGGER wachbuch_entry_revisions_no_mutation
BEFORE UPDATE OR DELETE ON wachbuch_entry_revisions
FOR EACH ROW EXECUTE FUNCTION wachbuch_forbid_mutation();

DROP TRIGGER IF EXISTS wachbuch_attachments_no_mutation ON wachbuch_attachments;
CREATE TRIGGER wachbuch_attachments_no_mutation
BEFORE UPDATE OR DELETE ON wachbuch_attachments
FOR EACH ROW EXECUTE FUNCTION wachbuch_forbid_mutation();

DROP TRIGGER IF EXISTS wachbuch_assignment_changes_no_mutation ON wachbuch_assignment_changes;
CREATE TRIGGER wachbuch_assignment_changes_no_mutation
BEFORE UPDATE OR DELETE ON wachbuch_assignment_changes
FOR EACH ROW EXECUTE FUNCTION wachbuch_forbid_mutation();

COMMIT;