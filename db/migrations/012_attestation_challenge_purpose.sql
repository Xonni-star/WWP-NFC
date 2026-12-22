-- Attestation-Challenge als eigener Challenge-Zweck erlauben.
--
-- Die Registrierung nutzt jetzt EINE maßgebliche Challenge (purpose
-- 'attestation'), mit der der Android-Keystore-Schlüssel erzeugt und die
-- später bytegenau geprüft wird. Die bisherige Prüfbedingung kannte nur
-- 'enrollment' und 'request' und lehnte die Challenge ab.
--
-- Additiv: die Bedingung wird nur erweitert, bestehende Zeilen bleiben gültig.
ALTER TABLE time_tracking_device_auth_challenges
  DROP CONSTRAINT IF EXISTS time_tracking_device_auth_challenges_purpose_check;

ALTER TABLE time_tracking_device_auth_challenges
  ADD CONSTRAINT time_tracking_device_auth_challenges_purpose_check
    CHECK (purpose IN ('enrollment', 'request', 'attestation'));
