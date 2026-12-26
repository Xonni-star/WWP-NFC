# WWP - Sicherheits-Audit-Bericht (Stand 26.12.2026)

Basis: Gesamtaudit (PR #6, `4019ff2`, CI 51997474459 9/9 gruen) + Qualitaetsrunde 2
(`fix/qualitaet-2026-12-26`). Nur belegte Aussagen.

## In dieser Runde behandelt
| ID | Bereich | Befund/Risiko | Massnahme | Nachweis |
|---|---|---|---|---|
| SEC-Q2-01 | TOTP | Fehlversuchs-Counter nicht atomar (parallele Fehlversuche) | atomares `UPDATE … +1`, Sperre ab 5 (15 Min, 429) | `server/index.js`; `test/totp-replay-integration.test.js` (CI) |
| SEC-Q2-02 | TOTP | Replay-Schutz nur behauptet, nicht getestet | API-Integrationstests Replay 409, Parallel genau 1x 200 | `test/totp-replay-integration.test.js` (CI) |
| SEC-Q2-03 | Backup/Offsite | Externe Kopie unverschluesselt/ungesichert, kein Status | AES-256-GCM (`OFFSITE_BACKUP_KEY`), SigV4-Upload, Ruecklese-Verifikation, Status „nicht konfiguriert“, kein Erfolg ohne Verifikation | `test/backup-offsite.test.js` 9/9 |
| SEC-Q2-04 | Android-Doku | Doku beschrieb alten HMAC-/Secret-Ablauf (Widerspruch zum Code) | Doku auf ECDSA/Keystore/Challenge/Replay/HTTPS/Rotation/Legacy korrigiert | `android/README.md`, `docs/ANDROID.md` |
| SEC-Q2-05 | DMS-Freigaben | Offene Altantraege mit veralteter Version | Migration 017 markiert `veraltet` + Audit | `test/migrations-016-017.test.js` |

## Aus dem Gesamtaudit (unveraendert gueltig)
Ordner-Sichtbarkeit/`dms_folders.scope`, vertrauliche Dokumente ohne Rollenausnahme,
versionsgebundene atomare Freigaben (409), Versionswiederherstellung nur management/admin,
Admin-Audit ohne globale Eintraege, Objektbereich/Berechtigungen (aktive Vertretung),
State-Speicherfehler 422/Rollback, DST-sichere Zeitkorrekturen, atomare Zeitkonten,
Wachbuch-SHA-Pruefung + vollstaendige Audit-Kette, Backup-Entpackgrenze, CSV-Formelschutz
- Details `docs/FEHLERBEHEBUNG-GESAMTBERICHT.md`.

## Offen (nicht behoben/nicht geprueft)
- OWASP-ZAP-Lauf gegen isolierte Testinstanz: nicht ausgefuehrt; kein Scannerbericht.
- Kein externer Penetrationstest, kein Feldtest.
- Keine echte Offsite-Uebertragung (nur Mock); S3-Zugangsdaten des Betreibers stehen aus.
- Docker-Wachbuch-Restore-E2E offen (siehe WWP-OPEN-ISSUES-REPORT.md).
- Produktionshärtung (Zwei-Rollen-DB) ist dokumentiert (`docs/PRODUCTION.md` §9), auf den
  Live-Instanzen nicht umgestellt (keine Aenderung an `.com`/`.de`/Demo).
