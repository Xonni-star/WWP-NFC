-- Migration 015: Prüfsummen-Before/After im Audit protokollieren.
--
-- Die Kettencheck in server/wachbuch/audit.js verifiziert auch die pro Zeile
-- gespeicherten before_hash/after_hash. Diese Spalten waren in 014 noch nicht
-- enthalten; 015 ergänzt sie idempotenterweise für bereits migrierte Datenbanken.
-- Bestehende Zeilen behalten ihre bisherige Prüfsumme (before/after waren dort
-- null und werden als null neu berechnet) - die Kette bleibt damit gültig.
ALTER TABLE wachbuch_audit ADD COLUMN IF NOT EXISTS before_hash CHAR(64);
ALTER TABLE wachbuch_audit ADD COLUMN IF NOT EXISTS after_hash CHAR(64);

-- Kommentar/Index für Abfragen der letzten Änderungen:
CREATE INDEX IF NOT EXISTS wachbuch_audit_hash_idx
  ON wachbuch_audit (before_hash, after_hash);