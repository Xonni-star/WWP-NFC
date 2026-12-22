-- Admin-Ausweis für die Verwaltung am Terminal (Karte + PIN).
-- Additiv: bestehende Ausweise bleiben normale Buchungs-Ausweise.
--
-- is_admin      : Ausweis ist ein Admin-Ausweis (löst die PIN-Abfrage aus)
-- admin_pin_hash: scrypt-Hash der PIN (nie im Klartext gespeichert)
-- admin_user_id : Benutzerkonto, dessen Rolle die Rechte bestimmt
ALTER TABLE time_tracking_tags
  ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS admin_pin_hash TEXT,
  ADD COLUMN IF NOT EXISTS admin_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  -- Fehlversuche der PIN-Eingabe: nach 5 Versuchen kurz gesperrt.
  ADD COLUMN IF NOT EXISTS admin_failed_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS admin_locked_until TIMESTAMPTZ;

-- Höchstens ein aktiver Admin-Ausweis je Benutzerkonto.
CREATE UNIQUE INDEX IF NOT EXISTS time_tracking_tags_admin_user_idx
  ON time_tracking_tags (admin_user_id)
  WHERE is_admin AND admin_user_id IS NOT NULL;
