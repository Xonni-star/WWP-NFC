# WWP - Testergebnisse


## Runde 3 - P1 Offline-Datenverlust (27.12.2026, Branch fix/offline-datenverlust-2026-12-27)

Lokal ausgefuehrt (JDK 17 Temurin, Android SDK Plattform 35, Build-Tools 35.0.0):

| Pruefung | Ergebnis |
|---|---|
| `./gradlew :app:testDebugUnitTest --no-daemon` | **67 Tests, 67 bestanden, 0 fehlgeschlagen, 0 skipped** (OfflineDataRetentionTest 21, OfflineSchemaMigrationTest 2, SyncBatchProcessorTest 10, SyncBatchProcessorRegressionTest 16, SecureTagReaderTest 4, ScanPolicyTest 5, UpdateCheckerTest 2, TagIdentityTest 7) |
| `./gradlew :app:assembleDebug --no-daemon` | BUILD SUCCESSFUL, `app/build/outputs/apk/debug/app-debug.apk` erzeugt |
| `./gradlew :app:compileDebugAndroidTestKotlin --no-daemon` | BUILD SUCCESSFUL (Instrumentationstests kompilieren) |
| `./gradlew :app:connectedDebugAndroidTest` | **nicht ausgefuehrt**: `adb devices` leer, kein AVD vorhanden, `/dev/kvm` fuer xonni nicht zugaenglich (Gruppe `kvm`) |
| Backend (Quell-/Verhaltenspruefungen Android-Sync + Zeiterfassung/Geraet): `node --test test/android-offline-sync.test.js test/android-sync-queue.test.js test/blocked-device-bookings.test.js test/time-tracking*.test.js test/device*.test.js` | **74 Tests, 74 bestanden, 0 fehlgeschlagen** (die 4 Quellpruefungen auf die neue P1-Architektur aktualisiert) |
| Signierter Release-Build | nur CI (`Android release build`), kein lokaler Keystore |
| GitHub-CI | **Lauf 52099845066 (PR #8, Commit `f1e4959`): 9/9 Jobs gruen** inkl. `Android unit tests and debug build` (67 JVM-Tests + Debug-APK), `Android release build (nur mit Produktionssignatur)`, `Backend tests and syntax`, `Documentation consistency`, Browser-/Docker-/DMS-Jobs |

# Runde 2 (26.12.2026)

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
CI-Lauf **52005915412** (Pull Request #7, Commit `2872ace`, Branch
`fix/qualitaet-2026-12-26`): **9/9 Jobs gruen** — Backend tests and syntax (inkl. der
4 TOTP-Integrationstests und 12 Wachbuch-Sicherheitstests sowie aller neuer Tests),
DMS-Audit-Hardening, DMS-Audit P4, Docker-Compose-Integration (Neustart/Persistenz/Restore,
read-only-Prod-Override, enthaelt Migration 016/017), Browser-Tests (Webverwaltung),
Backup-/Restore-Integration (DMS-Dateien), Android unit tests and debug build,
Android release build, Documentation consistency.

## Fruehere Runde (Basis, unveraendert gueltig)
- Lauf 51997474459 (Commit `4019ff2`): 9/9 Jobs gruen.
- Lauf 51981875890 (Commit `48f24b1`): 9/9 Jobs gruen.


## Runde 4 - DMS Eigenfreigabe Geschaeftsfuehrung (27.12.2026, Branch fix/dms-eigenfreigabe-geschaeftsfuehrung)

| Pruefung | Ergebnis |
|---|---|
| `node --test test/dms-self-approval.test.js` (echte API, Testdatenbank) | **6/6 bestanden** (Szenarien 1-5 + Doku/Frontend), 0 skipped; Details `docs/DMS-EIGENFREIGABE-TESTBERICHT.md` |
| Bestehende DMS-Tests (`dms-permissions-folder-scope`, `dms-security-findings`, `dms-audit-errors`, `migrations-016-017`) | **26/26 bestanden** |
| `node --check server/dms/dms-router.js public/main-app.js` | OK |
| GitHub-CI | **Lauf 52112828268 (PR #9, `e24e0a0`): 9/9 Jobs gruen** (Backend inkl. dms-self-approval, Browser inkl. dms-approvals, DMS-Audit, Docker, Backup/Restore, Doku, Android) |
