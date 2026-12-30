# Deployment 2026-12-30: Demo und D-/apleona

## D-/apleona

- Vorheriger Stand/Backup: `backup_2026-12-30_14-41-28` – 50 Tabellen, 2282 Zeilen, 78 DMS-Dateien; `SHA256SUMS` und `VERIFICATION` OK.
- Neustart: 14:42:16, cwd `/home/xonni/WWP-NFC`, HEAD `0cfbac5`, neuer Prozess.
- Health: `8098/api/health` und `8097/apleona/api/health` liefern `2.6.0`; Proxy aktiv, `/api/auth/me` 401, `/api/dms/overview` 401, Login 200.
- Fachzahlen: 21 Mitarbeiter, 1251 Schichten, 2 Standorte, 3 Users, 1 DMS-Dokument, 150 Time-Events, 41 Receipts – identisch zum Backup. Quarantäne-Trigger und Audit-Kette vorhanden.
- Die alten `device_id`-Logzeilen stammen aus dem alten Prozess; der neue Lauf ist sauber. Der Fix `9684e07` ist geladen.

## Demo

- Homepage-Backup: `backup_2026-12-30_14-51-16` – `demo-app.tar.gz`, `nginx-alfasecuritysoft-de.tar.gz`, `site.tar.gz`, `varlib.tar.gz` mit SHA256 OK; `demo-runtime` wurde ergänzt.
- Demo-Runtime-Backup: DB-Dump (`wachtwerk`), pgdata-Volume, `wwp_data`-Volume, `.env`/Compose/Inspect und `SHA256SUMS`; Prüfung OK.
- Deploy: Source aus `origin/main` plus die sechs Demo-Eigenheiten; `node --check` OK; Build/Start mit Docker Compose; App `2.6.0`.
- Verifikation: Health `8095`, `8094/demos/Wachtwerk-Pro/api/health` und die öffentliche Demo-URL liefern `2.6.0`; `/api/auth/demo-users` liefert 5 Konten mit `demo:true`; `login.js` enthält `await loadDemoAccounts();`.
- Browser-Test: Login-Seite mit fünf Rollenkarten, Klick auf „Administrator“ führt zu `/demos/Wachtwerk-Pro/app`; Dashboard „Guten Tag, Administrator“ mit Mitarbeitern, Kunden/Objekten, Einsätzen, Schichten und Abwesenheiten geladen.
- Live-Quellcode ist identisch mit dem vorbereiteten Demo-Stand; Migration 019/`time_tracking_quarantine_records` wurde im Deploy-Smoke geprüft. Nginx/Prefix unverändert; `.env`/`docker-compose.yml` der Demo bleiben erhalten.

## Tests / Grenzen

- HTTP- und Backup-Prüfungen erfolgten auf dem Host; die Demo-Runtime ist root-only (700) und wurde als Root gesichert/geprüft.
- Die Demo ist eine reine Online-Demo ohne echte Daten; es wurden keine echten Zugangsdaten verwendet.
- Keine Code-Änderung im Repo durch diesen Deploy; der Code-HEAD bleibt `0cfbac5`. Dieser Report ist ein separater Dokumentationscommit.