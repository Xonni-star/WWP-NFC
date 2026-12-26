# WWP - Testergebnisse Qualitaetsrunde 2 (26.12.2026)

Branch `fix/qualitaet-2026-12-26` (Basis `e10865b`). Umgebung lokal: Linux, Node 26.15.1,
PostgreSQL-16-Docker (`wachtwerk_browsertest`, `BROWSER_TEST_ENV` auf aktuelle Container-IP);
kein Docker-Daemon-Zugriff lokal (Docker-Jobs nur im CI).

## Backend (lokal)
`node --test --test-concurrency=1 "test/**/*.test.js"`:
- **413 Tests, 395 bestanden, 16 fehlgeschlagen, 2 uebersprungen.**
- Die 16 Fehlschlaege sind ausschliesslich Umgebungsfehler „WWP_SECURITY_OWNER_DATABASE_URL
  (oder DATABASE_URL) fehlt“: 12x `test/wachbuch-security.test.js`, 4x
  `test/totp-replay-integration.test.js`. Beide brauchen eine Owner-Rolle mit `CREATEDB`
  (wie im CI-Service-Postgres) und laufen im CI-Backend-Job.
- Neue Tests dieser Runde: `totp-replay-integration` (4, nur CI), `backup-offsite` 9/9,
  `migrations-016-017` 3/3, `totp.test.js` 2/2.

## Nicht lokal ausgefuehrt (ehrlich)
- Browser-Suite (229): nur CI.
- Android Unit/Debug/Release: nur CI (Android-Jobs).
- Docker-Compose-Integration (Neustart/Persistenz/Restore): nur CI (kein Daemon-Zugriff).
- TOTP-Integrationstests (4), Wachbuch-Sicherheitstests (12): lokal nicht moeglich (CREATEDB), CI.
- Echter S3-/MinIO-Transfer: nicht ausgefuehrt; Offsite-Tests nutzen einen lokalen S3-Mock.
- OWASP-ZAP-Lauf, Lasttest > 25 Sitzungen, 72-h-Hardwaretest, Android-Update auf echtem Geraet:
  nicht ausgefuehrt (offen, siehe WWP-OPEN-ISSUES-REPORT.md).

## CI
CI-Lauf fuer den Branch-PR: siehe Abschnitt „CI-Nachweis“ (nach dem Lauf ergaenzt).

## Fruehere Runde (Basis, unveraendert gueltig)
- Lauf 51997474459 (Commit `4019ff2`): 9/9 Jobs gruen.
- Lauf 51981875890 (Commit `48f24b1`): 9/9 Jobs gruen.
