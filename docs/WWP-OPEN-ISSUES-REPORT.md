# WWP - Offene Punkte (Stand 26.12.2026, Branch fix/qualitaet-2026-12-26)

Nur Punkte, die in dieser oder der vorherigen Runde NICHT abgeschlossen wurden - mit
Grund und naechstem Nachweis. Ergänzend zu `docs/OPEN_ISSUES_AND_RISKS.md`.

| Punkt | Status | Grund / naechster Nachweis |
|---|---|---|
| P1-5 Docker-E2E Wachbuch-Anhaenge (JPG/PNG/PDF, Container neu, Backup/Restore, SHA-Vergleich, manipuliert -> 500 + Audit) | offen | `tests/docker/docker-flow.cjs` deckt DMS-Fluss ab; Wachbuch-Upload/Restore-E2E darin noch nicht ergaenzt. Vorhanden: `test/wachbuch-docker-storage.test.js` (Konfig/Pfad/Neustart), `test/wachbuch-audit-integrity.test.js` (SHA-Pruefung/manipulierte Datei), CI-Compose-Job gruen. Naechster Schritt: eigene Flow-Phase im Docker-Skript. |
| P2-6 SMTP-Integrationstest mit Mailpit | offen | Mailpit ist im Compose-Profil `test`, aber nicht im CI; kein E2E-Test „Testmail -> Mailpit-API“. Naechster Schritt: CI-Job mit Mailpit-Service + Test ueber `/api/admin/settings` + `/test-mail` + Mailpit-API. |
| P2-7 Button-Inventur 52/52 fachlich | offen | Weiterhin 24/52 fachlich bewertet, 28 nur Klick/Fehler (siehe `docs/button-inventory.json`). Naechster Schritt: je Aktion Erwartung + DB-Vorher/Nachher in `tests/browser/`. |
| P2-8A DMS-Aufbewahrung/Loeschung | nicht aktiv (dokumentiert) | Keine fachlich verbindliche Frist; `aufbewahrung_tage`/`canPurge` bleiben ohne Funktion, nichts wird als verfuegbar dargestellt. |
| P2-9 Android-Offline-Tests/72-h-Hardwaretest | teilweise/offen | JVM-/Offline-Regressionstests vorhanden (CI); 429/409/422-Faelle nicht einzeln ergaenzt; 72-h-Test nicht ausgefuehrt (keine echte Hardware in dieser Runde). Kein Erfolg behauptet. |
| P2-10 Dienstplanung DP-003/DP-004/AB-001-004/NG-006 | offen (CI-Nachweis) | Weiterhin nur ueber CI-Browser-Suite belegt (kein lokaler Voll-Lauf in dieser Runde); Ursachenanalyse nicht neu erfolgt. |
| P2-11 Android-Update-Kette | teilweise | Version/Download/Pruefsumme/Installer-Dialog im Code + Unit-Tests; Installationslauf auf echtem Geraet offen. |
| P2-12 OWASP-ZAP + Lasttest 50/100/250 Sitzungen | offen | Vorhandene Lasttests 25 Sitzungen/100 Lesezugriffe; kein ZAP-Lauf und kein hoeherer Lasttest in dieser Runde ausgefuehrt. |
| Offsite echter Transfer (S3/MinIO) + UI-Restore-Knopf | offen | Nur Mock-Tests; echte Zugangsdaten/Ziel fehlen; Wiederherstellung ueber Modul-Funktion `downloadFromOffsite`, nicht als UI-Aktion. |
| Echte Android-Hardware/Emulator, Feldtest, Pentest, Produktionsfreigabe | offen | Keine Produktionsfreigabe; `.com`/`.de`/Demo nicht angefasst. |
