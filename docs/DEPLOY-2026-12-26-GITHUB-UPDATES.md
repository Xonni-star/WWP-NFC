# Deploybericht 26.12.2026: GitHub-Updates auf Demo und `.de/apleona`

- Datum: 26.12.2026
- Branch: `main`
- Stand: `a14be35` (fix Wachbuch-Berechtigungen/Anhänge/SPA-Routen) + `46fa55e` (CI Postgres-Testdatenbank) + `48f24b1` (CI-Fix Passwort)
- Deployt auf: `https://alfasecuritysoft.de/apleona/` (Testinstanz, `.de`) und `https://alfasecuritysoft.de/demos/Wachtwerk-Pro/` (Demo)
- Nicht angefasst: `https://alfasecuritysoft.com/apleona/` (`.com`-Produktion auf anderem Server)

## CI-Fix 48f24b1

In `46fa55e` stand in `.github/workflows/ci.yml` bei `WWP_SECURITY_OWNER_DATABASE_URL`
ein Platzhalter (`***`) statt des Postgres-Passworts der CI-Service-Datenbank. Der
Backend-Job brach deshalb mit „password authentication failed for user postgres“ ab
(Läufe 51960137042 und 51962959711 rot). `48f24b1` setzt das echte CI-Passwort
(`postgres`/`postgres`, reine Testdatenbank). CI-Lauf **51981875890** zu `48f24b1`:
**9/9 Jobs grün** (Backend, DMS-Audit-Hardening, DMS-Audit P4, Docker-Compose,
Browser-Tests, Backup/Restore, Android Unit+Debug, Documentation consistency,
Android Release).

## Backup (vor jeder Änderung)

- `/home/xonni/homepage-backups/backup_2026-12-26_18-27-07`: Website, `/var/lib/alfasecuritysoft.de`,
  `.de`-nginx-Vhost, Demo-Quelle; Restore-Diff OK, SQLite OK, sha256 OK.
- Eingebettet `apleona/` (`.de`-Testinstanz): VERIFICATION ok=true, 45 Tabellen,
  1890 Zeilen, 54 DMS-Dateien; `SHA256SUMS` OK.
- Demo-Runtime zusätzlich im selben Backup unter `demo-runtime/`:
  `demo-db.sql.gz`, `demo-pgdata-volume.tar.gz`, `demo.env`, `docker-compose.yml`,
  `docker-inspect.json`, `SHA256SUMS` (geprüft).

## `.de/apleona` (Testinstanz)

- `git pull --ff-only` auf `48f24b1` (lokale Screenshot-/Doku-Änderungen vorher
  gestasht als `stash@{0}`; `docs/PHASE2-IMPLEMENTIERUNGSBERICHT.md` bleibt unversioniert).
- Neustart `wachtwerk-apleona.service` 2026-12-26 18:27:49 CET, NRestarts=0, Proxy aktiv.
- Health 8098/8097/live: Version 2.6.0 ok; `/api/auth/me` 401, `/api/dms/overview` 401,
  `/api/wachbuch/meta` 401, Loginseite 200, `/app` 302.
- Fachzahlen vorher/nachher identisch: 21 Mitarbeiter, 946 Schichten, 2 Objekte,
  2 Benutzer, 152 Abwesenheiten, 1 DMS-Dokument, 12 Wachbuch-Kategorien.
- Migrationen idempotent (Neustart ohne Fehler, 35 Wachbuch-Trigger vorhanden),
  Log ohne Fehler (nur bekannte Single-Role-Warnung DMS).

## Demo (`/demos/Wachtwerk-Pro/`)

Die Demo-Quelle `/home/xonni/Wachtwerk-Pro` stand noch auf dem Stand vor Phase 2
(ohne Wachbuch, ohne DMS-Frontend v12). Sie wurde auf den Repo-Stand `48f24b1`
gebracht und die Demo-Zusätze wurden wieder eingearbeitet:

- `server/index.js`: `DEMO_MODE`, `/api/auth/demo-users`, `/api/auth/demo-login`,
  `createSession(user.id, DEMO_MODE)`, `totpRequired`-Logik, `/api/auth/me`,
  403-Sperren für E-Mail-Einstellungen/Testmail/Matrizen, `demoMode` in `/api/bootstrap`.
- `server/mail.js`: kein SMTP/Versand im Demo-Modus.
- `public/index.html`, `public/login.js`, `public/styles.css`, `public/main-app.js`:
  Demo-Kontenliste/Rollenlogin, `demoMode`-State, Demo-Hinweis im Einstellungs-Panel.
- Alles andere (inkl. `server/wachbuch/`, `public/wachbuch-app.js`, Migrationen
  `014`/`015`, `docs/`) kommt unverändert aus dem Repo; `.env`/`docker-compose.yml`
  der Demo blieben erhalten.

Deploy über `/home/xonni/homepage-demo-update-2026-12-26.sh` (root): Runtime-Backup
(bereits vorhanden, übersprungen) → Quelle synchronisiert → `docker compose build app`
+ `up -d` → Volume-Rechte 1000:1000 → Smoke-Tests, Exit 0.

Prüfung live:

- `/api/health` 2.6.0 ok, `/api/auth/demo-users` `"demo":true` mit 5 Rollen,
  `wachbuch-app.js` 200, `main-app.js` 200.
- Browser: Loginseite zeigt Rollenauswahl („Demo starten“), Anmeldung als
  Objektleitung ohne Passwort/TOTP, App lädt, Navigation enthält „Online-Wachbuch“,
  Ansicht „Wachbuch & Schichtübergaben“ rendert mit Kategorien/Objektzuordnungs-Hinweis,
  keine Ressourcen-Fehler ≥ 400.
- Admin-Demo-Login: 200, `totpRequired: "none"`, `/api/bootstrap` `demoMode: true`,
  Einstellungen zeigen den Demo-Hinweis („In dieser Online-Demo deaktiviert“).
- Tabellen `wachbuch_entries`, `wachbuch_categories`, `wachbuch_attachments`,
  `wachbuch_audit` in der Demo-DB vorhanden (Migrationen 014/015 angewendet).

## CI-Nachlauf Doku-Commit `9728ac2`

CI-Lauf 51984272718 (nur Doku geändert) war im ersten Anlauf rot: der Job
„Android release build (nur mit Produktionssignatur)“ scheiterte bei der
Gradle-Plugin-Auflösung (`Plugin [id: 'com.google.devtools.ksp', version:
'2.1.0-1.0.29'] was not found`, „could not resolve plugin artifact“), also ein
transienter Download-/Repository-Fehler — dieselben `android/`-Dateien waren im
Lauf 51981875890 (48f24b1) grün. Die 8 übrigen Jobs waren auch im ersten Anlauf
grün. Re-Run der fehlgeschlagenen Jobs (`gh run rerun 51984272718 --failed`):
**Versuch 2, 9/9 Jobs grün, Gesamtlauf success**.

## Tests / Grenzen

- Neu in `a14be35`: `test/wachbuch-security.test.js` (12 Sicherheitstests) +
  `test/wachbuch-security-helpers.js`; im CI grün (Backend-Job mit Postgres-Service).
- Lokal konnten die neuen Sicherheitstests nicht laufen, weil der lokale
  Test-DB-Benutzer (`wwp_browsertest`) kein `CREATEDB` hat; die lokale
  `browsertest.env` zeigte zudem noch auf die alte Container-IP `172.18.0.2`
  (aktuell `172.18.0.3`). Lokaler `npm test`-Lauf daher mit 8 Fehlschlägen in
  `test/backup-module.test.js` (lokale Test-DB referenziert eine fehlende DMS-Datei)
  und 12 Fehlern der Sicherheitstests (CREATEDB) — beides umgebungsbedingt, im CI grün.
- Offen: Offsite-Zweitkopie nicht konfiguriert; DMS-Single-Role-Warnung
  (keine separate Runtime-Rolle); 72-h-Hardware-/Offline-Test bleibt ausstehend;
  `.com/apleona` wurde nicht angefasst.
