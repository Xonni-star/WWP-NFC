-- Migration 018: Eigenfreigabe der Geschaeftsfuehrung.
-- Additiv/idempotent: Art der Freigabe (self | foreign) und Rolle des
-- Entscheiders werden am Freigabevorgang gespeichert; die vollstaendigen
-- Angaben stehen zusaetzlich im DMS-Audit (action approve/reject, detail).
-- Bestehende Vorgaenge bleiben unveraendert (Werte NULL bis zur naechsten
-- Entscheidung; die Rolle laesst sich fuer alte Eintraege aus users ableiten).
ALTER TABLE dms_approvals ADD COLUMN IF NOT EXISTS decided_role text;
ALTER TABLE dms_approvals ADD COLUMN IF NOT EXISTS approval_kind text;
