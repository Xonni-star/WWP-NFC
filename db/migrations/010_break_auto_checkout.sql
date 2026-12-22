-- Automatisches Ausbuchen nach zu langer Pause (einstellbar in der Zeiterfassung).
-- Additiv: Spalte kommt nur hinzu, bestehende Daten bleiben unverändert.
ALTER TABLE server_settings
  ADD COLUMN IF NOT EXISTS break_auto_checkout_minutes INTEGER;
