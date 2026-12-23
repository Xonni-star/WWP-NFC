-- DMS (Dokumentenmanagement) - Phase 1
-- Additiv: Es werden ausschliesslich neue Tabellen angelegt, keine bestehende
-- Struktur geaendert. Verweise auf bestehende Tabellen sind ON DELETE RESTRICT:
-- ein Dokument verschwindet nie stillschweigend, weil ein Mitarbeiter oder
-- Objekt geloescht wird.

-- Kategorien (Personal, Objekt, Vertrag, Dienstanweisung, Vorlage ...)
CREATE TABLE IF NOT EXISTS dms_categories (
  id text PRIMARY KEY,
  name text NOT NULL,
  scope text NOT NULL DEFAULT 'allgemein', -- allgemein | personal | objekt | kunde | vertrag
  sortierung int NOT NULL DEFAULT 0,
  aktiv boolean NOT NULL DEFAULT true
);

-- Ordnerstruktur (optional, Dokumente koennen auch ohne Ordner existieren)
CREATE TABLE IF NOT EXISTS dms_folders (
  id text PRIMARY KEY,
  name text NOT NULL,
  parent_id text REFERENCES dms_folders(id) ON DELETE RESTRICT,
  scope text NOT NULL DEFAULT 'allgemein',
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text REFERENCES users(id) ON DELETE RESTRICT
);

-- Dokumentkopf. Die eigentliche Datei liegt NICHT in der Datenbank, sondern in
-- der Dokumentenablage ausserhalb des Webroots (siehe docs/DMS-ARCHITECTURE.md).
CREATE TABLE IF NOT EXISTS dms_documents (
  id text PRIMARY KEY,
  titel text NOT NULL,
  beschreibung text NOT NULL DEFAULT '',
  category_id text REFERENCES dms_categories(id) ON DELETE RESTRICT,
  folder_id text REFERENCES dms_folders(id) ON DELETE RESTRICT,
  -- Verknuepfung mit den vorhandenen Stammdaten (keine doppelten Datensaetze):
  employee_id text REFERENCES employees(id) ON DELETE RESTRICT,
  site_id text REFERENCES sites(id) ON DELETE RESTRICT,
  customer_id text REFERENCES customers(id) ON DELETE RESTRICT,
  -- Vertragsdaten (Phase 2) - hier bereits vorgesehen:
  vertrag_von date,
  vertrag_bis date,
  kuendigungsfrist text,
  verantwortlich text REFERENCES users(id) ON DELETE RESTRICT,
  gueltig_ab date,
  laeuft_ab date,
  status text NOT NULL DEFAULT 'entwurf', -- entwurf | pruefung | freigegeben | abgelehnt | archiviert
  vertraulichkeit text NOT NULL DEFAULT 'normal', -- normal | intern | vertraulich | streng-vertraulich
  -- Aktuell gueltige Version (Detail in dms_document_versions):
  current_version int NOT NULL DEFAULT 0,
  -- Weiches Loeschen: wiederherstellbar, siehe deleted_at
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text REFERENCES users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text REFERENCES users(id) ON DELETE RESTRICT,
  deleted_at timestamptz,
  deleted_by text REFERENCES users(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS dms_documents_employee_idx ON dms_documents(employee_id);
CREATE INDEX IF NOT EXISTS dms_documents_site_idx ON dms_documents(site_id);
CREATE INDEX IF NOT EXISTS dms_documents_customer_idx ON dms_documents(customer_id);
CREATE INDEX IF NOT EXISTS dms_documents_status_idx ON dms_documents(status);
CREATE INDEX IF NOT EXISTS dms_documents_created_idx ON dms_documents(created_at DESC);

-- Jede Version bleibt erhalten - eine Datei wird nie ueberschrieben.
-- storage_name ist der interne, nicht erratbare Bezeichner in der Ablage;
-- der Originaldateiname steht nur hier in der Datenbank.
CREATE TABLE IF NOT EXISTS dms_document_versions (
  id text PRIMARY KEY,
  document_id text NOT NULL REFERENCES dms_documents(id) ON DELETE RESTRICT,
  version_no int NOT NULL,
  original_name text NOT NULL,
  storage_name text NOT NULL UNIQUE,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 text NOT NULL,
  change_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text REFERENCES users(id) ON DELETE RESTRICT,
  UNIQUE (document_id, version_no)
);

-- Schlagworte
CREATE TABLE IF NOT EXISTS dms_tags (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS dms_document_tags (
  document_id text NOT NULL REFERENCES dms_documents(id) ON DELETE RESTRICT,
  tag_id text NOT NULL REFERENCES dms_tags(id) ON DELETE RESTRICT,
  PRIMARY KEY (document_id, tag_id)
);

-- Freigaben (Phase 4 vorbereitet, Tabelle schon vorhanden)
CREATE TABLE IF NOT EXISTS dms_approvals (
  id text PRIMARY KEY,
  document_id text NOT NULL REFERENCES dms_documents(id) ON DELETE RESTRICT,
  version_no int NOT NULL,
  status text NOT NULL DEFAULT 'offen', -- offen | genehmigt | abgelehnt
  submitted_by text REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  decided_by text REFERENCES users(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  reason text
);

-- Ausdrueckliche DMS-Berechtigungen (siehe docs/DMS-PERMISSIONS.md).
-- employee_id/site_id NULL = alle. can_* = Art der Freigabe.
CREATE TABLE IF NOT EXISTS dms_permissions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  employee_id text REFERENCES employees(id) ON DELETE RESTRICT,
  site_id text REFERENCES sites(id) ON DELETE RESTRICT,
  can_view boolean NOT NULL DEFAULT false,
  can_edit boolean NOT NULL DEFAULT false,
  can_approve boolean NOT NULL DEFAULT false,
  granted_by text REFERENCES users(id) ON DELETE RESTRICT,
  granted_at timestamptz NOT NULL DEFAULT now()
);

-- Audit-Log: append-only. Enthaelt NIE Dateiinhalte, nur Metadaten.
CREATE TABLE IF NOT EXISTS dms_audit (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  user_id text,
  user_email text,
  action text NOT NULL,       -- upload | download | view | version | approve | reject | archive | delete | restore | permission
  document_id text,
  result text NOT NULL,       -- ok | denied | error
  detail jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS dms_audit_document_idx ON dms_audit(document_id, at DESC);
CREATE INDEX IF NOT EXISTS dms_audit_at_idx ON dms_audit(at DESC);

-- Schutz gegen nachtraegliche Aenderung: Das Protokoll ist nur anhaengbar.
-- (Rechte werden beim Start vergeben - siehe server/dms/dms-audit.js.)

-- DMS-Einstellungen (eine Zeile)
CREATE TABLE IF NOT EXISTS dms_settings (
  id int PRIMARY KEY DEFAULT 1,
  max_upload_bytes bigint NOT NULL DEFAULT 52428800, -- 50 MB
  allowed_types text NOT NULL DEFAULT 'pdf,jpg,jpeg,png,txt,csv,docx,xlsx,odt',
  aufbewahrung_tage int NOT NULL DEFAULT 3650,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO dms_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Grundkategorien
INSERT INTO dms_categories (id, name, scope, sortierung) VALUES
  ('cat-allgemein', 'Allgemein', 'allgemein', 10),
  ('cat-personal', 'Personal', 'personal', 20),
  ('cat-objekt', 'Objekt', 'objekt', 30),
  ('cat-kunde', 'Kunde', 'kunde', 40),
  ('cat-vertrag', 'Vertrag', 'vertrag', 50),
  ('cat-dienstanweisung', 'Dienstanweisung', 'allgemein', 60),
  ('cat-vorlage', 'Vorlage / Formular', 'allgemein', 70)
ON CONFLICT (id) DO NOTHING;
