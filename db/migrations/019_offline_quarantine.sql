-- Migration 019: Serverseitige Quarantaene fuer Offline-Buchungen.
--
-- Grenzen, die bewusst gelten:
-- * Quarantaene ist NIE eine normale Buchung. Es werden keine Zeilen in
--   time_tracking_events und keine Zeilen in time_tracking_sync_receipts
--   geschrieben. Eine Freigabe heisst nur "fuer manuelle Weiterbearbeitung
--   freigegeben"; eine automatische Neubuchung erfolgt nicht.
-- * Der Payload wird verschluesselt (AES-256-GCM ueber den Settings-Secret
--   der Anwendung) und nur durch seinen SHA-256-Pin identifiziert.
-- * time_tracking_quarantine_audit ist append-only: UPDATE, DELETE und
--   TRUNCATE sind per Trigger fuer alle Rollen verweigert, auch fuer den
--   Eigentuemer. Der Laufzeit-Client braucht ausschliesslich SELECT/INSERT;
--   UPDATE/DELETE/TRUNCATE werden zusätzlich entzogen (siehe Kommentar
--   unten). Die eigentliche Vergabe an eine separate Runtime-Rolle erfolgt
--   durch die Deployment-Konfiguration.
-- * Hashkette: prev_hash/entry_hash werden von der Anwendung mit SHA-256
--   berechnet. Der Datensatz prueft die Kette beim Einfuegen (Vergleich mit
--   dem letzten Hash) und verweigert AoPs. Eine vollstaendige Neuberechnung
--   innerhalb von PostgreSQL waere nur mit pgcrypto/external anchor moeglich;
--   die Anwendung und die Tests rechnen SHA-256 nach (verifyQuarantineAuditChain).
-- * EINSCHRANKUNG: Eine Hashkette innerhalb derselben Datenbank schuetzt nicht
--   gegen einen privilegierten DB-Admin, der die ganze Datenbank (inklusive
--   der Kette) umschreiben kann. Das erkennt Manipulation in normalen
--   Anwendungspfaden und bloesse Souligungsfehler, aber keinen gezielten
--   Admin-Angriff. Ein externer Vertrauensanker (WORM-Log, offsite-unveraenderbar)
--   ist hier NICHT implementiert. Backup/Offsite (server/backup-offsite.js) ist
--   eine Sicherung, kein verifizierter Anchor; es wird hier nicht als solcher
--   deklariert. Solange kein externer Anchor existiert, darf das System nicht
--   als "absolut manipulationssicher" bezeichnet werden.
--
-- Statuswerte (durchgängig Android/Backend/API/UI/Doku):
--   received                         - beim Upload zentral gespeichert
--   validated                        - Inhalt/Schema/Prüfsumme geprüft
--   in_review                        - Prüfung ausstehend/laufend (gesetzt)
--   approved_for_manual_processing   - freigegeben, KEINE automatische Buchung
--   rejected                         - abgelehnt
--   integrity_conflict               - Inhalt/Konflikt, nicht freigebbar
--   completed                        - manuelle Weiterbearbeitung abgeschlossen
--   failed                           - kontrolliert fehlgeschlagen

CREATE TABLE IF NOT EXISTS time_tracking_quarantine_records (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL REFERENCES time_tracking_devices(id) ON DELETE RESTRICT,
  -- Denormalisierte Objektzuordnung aus dem Gerät; damit ist der Objekt-
  -- scope fuer die Verwaltung ohne zusaetzlichen Join fest und indexierbar.
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  sequence_no BIGINT NOT NULL CHECK (sequence_no >= 0),
  original_payload_enc TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  original_status TEXT NOT NULL
    CHECK (original_status IN ('pending','conflict','rejected','confirmed','restored_quarantine')),
  device_security_status TEXT NOT NULL
    CHECK (device_security_status IN ('pending','approved','active','blocked','revoked')),
  trust_status TEXT NOT NULL DEFAULT 'unreviewed'
    CHECK (trust_status IN ('unreviewed','device_blocked','device_revoked','legacy_device')),
  quarantine_status TEXT NOT NULL DEFAULT 'received'
    CHECK (quarantine_status IN ('received','validated','in_review','approved_for_manual_processing','rejected','integrity_conflict','completed','failed')),
  original_created_at BIGINT,
  original_last_attempt_at BIGINT,
  error_code TEXT,
  conflict_reason TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  validated_at TIMESTAMPTZ,
  reviewed_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  reviewed_role TEXT,
  review_note TEXT,
  decision_action TEXT
    CHECK (decision_action IS NULL OR decision_action IN ('start_review','approve','reject','complete','fail')),
  decision_result TEXT
    CHECK (decision_result IS NULL OR decision_result IN ('success','rejected','failure','conflict')),
  decided_at TIMESTAMPTZ,
  CHECK (length(operation_id) BETWEEN 1 AND 100),
  -- Jede Entscheidung (auch in_review) braucht einen verantwortlichen
  -- Benutzer, einen Zeitpunkt und eine Begründung. Systemfälle
  -- (received/validated/integrity_conflict) sind keine Entscheidungen.
  CHECK (
    quarantine_status IN ('received','validated','integrity_conflict')
    OR (
      reviewed_by IS NOT NULL
      AND reviewed_at IS NOT NULL
      AND reviewed_role IS NOT NULL
      AND length(COALESCE(review_note, '')) >= 10
    )
  )
);

CREATE INDEX IF NOT EXISTS time_tracking_quarantine_device_received_idx
  ON time_tracking_quarantine_records(device_id, received_at DESC);
CREATE INDEX IF NOT EXISTS time_tracking_quarantine_status_received_idx
  ON time_tracking_quarantine_records(quarantine_status, received_at DESC);
CREATE INDEX IF NOT EXISTS time_tracking_quarantine_site_received_idx
  ON time_tracking_quarantine_records(site_id, received_at DESC);

CREATE TABLE IF NOT EXISTS time_tracking_quarantine_conflicts (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  device_id TEXT NOT NULL REFERENCES time_tracking_devices(id) ON DELETE RESTRICT,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  existing_payload_sha256 TEXT NOT NULL CHECK (existing_payload_sha256 ~ '^[0-9a-f]{64}$'),
  incoming_payload_enc TEXT NOT NULL,
  incoming_payload_sha256 TEXT NOT NULL CHECK (incoming_payload_sha256 ~ '^[0-9a-f]{64}$'),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS time_tracking_quarantine_conflicts_operation_idx
  ON time_tracking_quarantine_conflicts(operation_id, received_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS time_tracking_quarantine_conflicts_idempotency_idx
  ON time_tracking_quarantine_conflicts(operation_id, incoming_payload_sha256);

-- Append-only-Audit mit Hashkette. quarantine_id ist nur fuer exportierte
-- System-Events NULL; alle datensatzbezogenen Einträge referenzieren eine
-- Quarantaenezeile (ON DELETE RESTRICT: kein Löschen von Zielen).
CREATE TABLE IF NOT EXISTS time_tracking_quarantine_audit (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  quarantine_id TEXT REFERENCES time_tracking_quarantine_records(id) ON DELETE RESTRICT,
  actor_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  actor_role TEXT NOT NULL DEFAULT 'system'
    CHECK (actor_role IN ('device','system','management','admin','dispatcher','site_lead','employee')),
  action TEXT NOT NULL
    CHECK (action IN ('received','validated','integrity_conflict','start_review','approved_for_manual_processing','rejected','completed','failed','export')),
  result TEXT NOT NULL
    CHECK (result IN ('success','duplicate','conflict','rejected','failure')),
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  detail_sha256 TEXT NOT NULL CHECK (detail_sha256 ~ '^[0-9a-f]{64}$'),
  prev_hash TEXT NOT NULL CHECK (prev_hash ~ '^[0-9a-f]{64}$'),
  entry_hash TEXT NOT NULL UNIQUE CHECK (entry_hash ~ '^[0-9a-f]{64}$'),
  hash_algorithm TEXT NOT NULL DEFAULT 'sha256' CHECK (hash_algorithm = 'sha256'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (quarantine_id IS NOT NULL OR action = 'export')
);
CREATE INDEX IF NOT EXISTS time_tracking_quarantine_audit_record_idx
  ON time_tracking_quarantine_audit(quarantine_id, seq DESC);
CREATE INDEX IF NOT EXISTS time_tracking_quarantine_audit_chain_idx
  ON time_tracking_quarantine_audit(seq DESC);

-- Kette: genau ein Anchor-Row. Der INSERT-Trigger setzt/verifiziert den
-- vorherigen Hash und aktualisiert den Anchor; die Anwendung liest den
-- Anchor ebenfalls mit FOR UPDATE, damit parallele Uploads serialisiert
-- werden und eine verlorene Kette nicht entsteht.
CREATE TABLE IF NOT EXISTS time_tracking_quarantine_audit_chain (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
  last_entry_id TEXT,
  last_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO time_tracking_quarantine_audit_chain (id, last_entry_id, last_hash, updated_at)
SELECT true, NULL, repeat('0', 64), now()
WHERE NOT EXISTS (SELECT 1 FROM time_tracking_quarantine_audit_chain WHERE id = true);

CREATE OR REPLACE FUNCTION quarantine_audit_forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'time_tracking_quarantine_audit ist append-only: % ist verboten', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

DROP TRIGGER IF EXISTS time_tracking_quarantine_audit_no_update ON time_tracking_quarantine_audit;
CREATE TRIGGER time_tracking_quarantine_audit_no_update
  BEFORE UPDATE OR DELETE ON time_tracking_quarantine_audit
  FOR EACH ROW EXECUTE FUNCTION quarantine_audit_forbid_mutation();

DROP TRIGGER IF EXISTS time_tracking_quarantine_audit_no_truncate ON time_tracking_quarantine_audit;
CREATE TRIGGER time_tracking_quarantine_audit_no_truncate
  BEFORE TRUNCATE ON time_tracking_quarantine_audit
  FOR STATEMENT EXECUTE FUNCTION quarantine_audit_forbid_mutation();

-- Haetten ein UPDATE/DELETE/TRUNCATE je auch die Kette zerstoerfen; der
-- Trigger oben verweigert sie bereits. Der Anchor wird nur durch den
-- vorbereiteten INSERT-Trigger fortgeschrieben.
CREATE OR REPLACE FUNCTION quarantine_audit_seal() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  expected_hash TEXT;
BEGIN
  IF NEW.entry_hash !~ '^[0-9a-f]{64}$' OR NEW.prev_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Quarantaene-Audit-Hashformat ungueltig' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT c.last_hash INTO expected_hash
    FROM time_tracking_quarantine_audit_chain c
   WHERE c.id = true
     FOR UPDATE;
  IF NEW.prev_hash <> expected_hash THEN
    RAISE EXCEPTION 'Quarantaene-Audit-Hashkette unterbrochen (erwarteter Prev-Hash %)', expected_hash
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE time_tracking_quarantine_audit_chain
     SET last_entry_id = NEW.id, last_hash = NEW.entry_hash, updated_at = now()
   WHERE id = true;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS time_tracking_quarantine_audit_seal ON time_tracking_quarantine_audit;
CREATE TRIGGER time_tracking_quarantine_audit_seal
  BEFORE INSERT ON time_tracking_quarantine_audit
  FOR EACH ROW EXECUTE FUNCTION quarantine_audit_seal();

-- Minimalrechte für den Audit-Tisch: kein UPDATE/DELETE/TRUNCATE, auch nicht
-- für PUBLIC. Der Eigentümer (Migrationsrolle) kann die Trigger umgehen,
-- sobald er sie droppt; genau das ist die dokumentierte DB-Admin-Schwelle.
REVOKE ALL ON time_tracking_quarantine_audit FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON time_tracking_quarantine_audit FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON time_tracking_quarantine_audit_chain FROM PUBLIC;

COMMENT ON TABLE time_tracking_quarantine_audit IS
  'Append-only-Audit (received/validated/conflict/decisions/export) mit SHA-256-Hashkette. '
  'Keine Passwörter, privaten Schlüssel oder vollständigen Buchungspayloads. '
  'Grenze: ein DB-Admin kann die Datenbank inklusive Kette umschreiben; dafür ist ein '
  'externer Vertrauensanker (WORM/offsite-unveraenderbar) erforderlich und hier nicht implementiert.';

COMMENT ON TABLE time_tracking_quarantine_records IS
  'Zentrale, verschlüsselte Ablage unbebestätigter Offline-Datensätze. Keine normalen '
  'time_tracking_events/receipts. Freigabe = approved_for_manual_processing, keine automatische Neubuchung.';