# WWP - Offene Punkte (Stand 26.12.2026, Branch fix/qualitaet-2026-12-26)

Nur Punkte, die in dieser oder der vorherigen Runde NICHT abgeschlossen wurden - mit
Grund und naechstem Nachweis. Ergänzend zu `docs/OPEN_ISSUES_AND_RISKS.md`.

| Punkt | Status | Grund / naechster Nachweis |
|---|---|---|
| P1-5 Docker-E2E Wachbuch-Anhaenge (JPG/PNG/PDF, Container neu, Backup/Restore, SHA-Vergleich, manipuliert -> 500 + Audit) | offen | `tests/docker/docker-flow.cjs` deckt DMS-Fluss ab; Wachbuch-Upload/Restore-E2E darin noch nicht ergaenzt. Vorhanden: `test/wachbuch-docker-storage.test.js` (Konfig/Pfad/Neustart), `test/wachbuch-audit-integrity.test.js` (SHA-Pruefung/manipulierte Datei), CI-Compose-Job gruen. Naechster Schritt: eigene Flow-Phase im Docker-Skript. |
| P2-6 SMTP-Integrationstest mit Mailpit | offen | Mailpit ist im Compose-Profil `test`, aber nicht im CI; kein E2E-Test „Testmail -> Mailpit-API“. Naechster Schritt: CI-Job mit Mailpit-Service + Test ueber `/api/admin/settings` + `/test-mail` + Mailpit-API. |
| P2-7 Button-Inventur 52/52 fachlich | offen | Weiterhin 24/52 fachlich bewertet, 28 nur Klick/Fehler (siehe `docs/button-inventory.json`). Naechster Schritt: je Aktion Erwartung + DB-Vorher/Nachher in `tests/browser/`. |
| P2-8A DMS-Aufbewahrung/Loeschung | nicht aktiv (dokumentiert) | Keine fachlich verbindliche Frist; `aufbewahrung_tage`/`canPurge` bleiben ohne Funktion, nichts wird als verfuegbar dargestellt. |
| P2-9 Android-Offline-Tests/72-h-Hardwaretest | teilweise/offen | JVM-/Offline-Regressionstests vorhanden (CI) und in Runde 3 um 21 Aufbewahrungs-/Konflikt-/Export-Tests + 2 SQLite-Migrationstests erweitert (429/409/422 jetzt abgedeckt); Instrumentationstests nur kompiliert, nicht ausgefuehrt (kein Emulator/KVM, kein Geraet angeschlossen); 72-h-Test nicht ausgefuehrt. Kein Erfolg behauptet. |
| P2-10 Dienstplanung DP-003/DP-004/AB-001-004/NG-006 | offen (CI-Nachweis) | Weiterhin nur ueber CI-Browser-Suite belegt (kein lokaler Voll-Lauf in dieser Runde); Ursachenanalyse nicht neu erfolgt. |
| P2-11 Android-Update-Kette | teilweise | Version/Download/Pruefsumme/Installer-Dialog im Code + Unit-Tests; Installationslauf auf echtem Geraet offen. |
| P2-12 OWASP-ZAP + Lasttest 50/100/250 Sitzungen | offen | Vorhandene Lasttests 25 Sitzungen/100 Lesezugriffe; kein ZAP-Lauf und kein hoeherer Lasttest in dieser Runde ausgefuehrt. |
| Offsite echter Transfer (S3/MinIO) + UI-Restore-Knopf | offen | Nur Mock-Tests; echte Zugangsdaten/Ziel fehlen; Wiederherstellung ueber Modul-Funktion `downloadFromOffsite`, nicht als UI-Aktion. |
| Echte Android-Hardware/Emulator, Feldtest, Pentest, Produktionsfreigabe | offen | Keine Produktionsfreigabe; `.com`/`.de`/Demo nicht angefasst. |

## Nachtrag Runde 3 (27.12.2026, Branch fix/offline-datenverlust-2026-12-27)

Behoben: automatische 7-Tage-Loeschung von Konflikten/Ablehnungen in der Android-Offline-Warteschlange (P1 Datenverlust). Details: `docs/WWP-P1-OFFLINE-DATENVERLUST-BERICHT.md`.
Weiterhin offen (unveraendert): kein automatischer Server-Quarantaene-Upload (Export ist der dokumentierte, autorisierte Uebergabeweg an die Verwaltung); Instrumentationstests auf Emulator/Geraet nicht ausgefuehrt; 72-h-Hardwaretest; manuelle Bearbeitung im Terminal = Pruefvermerk/Korrektur als neue Operation (kein Inline-Editor fuer Buchungsdaten).

## P1.1-Nachtrag (2026-12-28, `fix/p1-offline-device-failure-protection-mainline`, Basis `ee3e200bb7c4e8c7d8e47d7c184add8f7d13b75c`)

- Umgesetzt (Code): vollständiger Export offener/unbestätigter Zustände, verschlüsselter Export v2 + Legacy-v1-Import mit Warnung, Restore als `restored_quarantine`, Room v4→v5, separater Server-Quarantäneendpoint mit bestehender ECDSA-Auth, Quarantäne-DB (Migration 019), Admin-Quarantäneansicht/Prüfvermerk.
- Offen: echte Android-Geräte-/Keystore-/NFC-Tests, 72h-Offline, SAF-Persistenz über reale Anbieter/Kiosk-Policy, signierter Release, Docker/Browser-Integration nicht vollständig ausgeführt, CI-Lauf ausstehend.
- Nicht behauptet: produktive Abnahme; keine Produktivänderungen.
