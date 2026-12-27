# WWP - Final Quality Report (Stand 26.12.2026)

Basis `e10865b`, Branch `fix/qualitaet-2026-12-26`. Nur belegte Ergebnisse; nicht
Ausgefuehrtes steht als „offen“. **Keine Produktionsfreigabe.**

| Bereich | Ergebnis | Beleg |
|---|---|---|
| Backend | BESTANDEN (lokal 395/413, 16 Umgebungsfehlschlaege nur fehlende Owner-DB; CI siehe WWP-TEST-RESULTS.md) | `test/**/*.test.js` |
| TOTP | BESTANDEN im CI (4 Integrationstests), Einheit 2/2 lokal | `test/totp-replay-integration.test.js`, `test/totp.test.js` |
| Rollen und Rechte | BESTANDEN (Einheit + CI-Backend/DMS-Jobs) | `test/scope-visibility`, `dms-permissions-folder-scope`, `wachbuch-security` (CI) |
| DMS | BESTANDEN (Einheit, CI-DMS-Jobs); Aufbewahrung nicht aktiv (dokumentiert) | `test/dms-*`, Migration 017 |
| Wachbuch | BESTANDEN (Einheit, CI); Docker-Restore-E2E offen | `test/wachbuch-*` |
| Backup/Restore | BESTANDEN lokal (Mock-S3, Entpackgrenze, lokale Backup-Tests); echter Offsite-Transfer offen | `test/backup-*` |
| SMTP | OFFEN (kein Mailpit-E2E) | – |
| Docker | CI-Job gruen (Compose-Neustart/Persistenz/Restore, read-only-Prod-Override); Wachbuch-E2E offen | CI |
| Browser | CI-Browser-Suite gruen (siehe CI-Nachweis); Button-Inventur 52/52 offen | CI |
| Android | Unit-Debug/Release im CI gruen; Geraete-/72-h-Tests offen | CI |
| NFC/Offline | Offline-Regressionstests vorhanden (CI); keine echte Hardware | CI/Konzept |
| Dokumentation | AKTUALISIERT (android/README, PRODUCTION §9/§10, DMS, CHANGELOG, OPEN_ISSUES, 5 Berichte) | Docs |
| Produktionsreife | **GO MIT EINSCHRAENKUNGEN** fuer die gepruefte Testinstanz; **NO-GO** fuer Produktion ohne Offsite-E2E, Mailpit-Nachweis, Geraetetests, ZAP/Pentest, Feldtest | – |

## Aenderungsuebersicht dieser Runde
1. TOTP: atomarer Fehlversuchszahler + API-Integrationstests (Replay, Parallel, Sperre, Zeitfenster).
2. Android-Doku auf ECDSA/Keystore/Challenge/Replay/HTTPS/Rotation/Legacy korrigiert.
3. Offsite-Sicherung: verschluesselter S3-Upload mit Verifikation, Protokoll, Status-API/UI, Tests mit Mock.
4. DMS-Migration 017: veraltete offene Freigaben idempotent schliessen + Audit.
5. Doku/Berichte aktualisiert.

## Offen
Siehe `docs/WWP-OPEN-ISSUES-REPORT.md` (Docker-Wachbuch-E2E, Mailpit, Button-Inventur 52,
ZAP/Lasttest, Android-Hardware/Update, echter S3-Transfer, Dienstplanung DP/AB/NG).
