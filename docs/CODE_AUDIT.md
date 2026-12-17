# Code Audit

Stand: 2026-12-03

Diese Liste dokumentiert bestätigte schwere oder sicherheitsrelevante Befunde und die vorgenommenen reversiblen Änderungen.

## 1. TOTP-Bruteforce und Replay

- **Betroffene Stelle:** `server/index.js` (TOTP-Verify-Route), `server/totp.js`, `db/schema.sql`
- **Auswirkung:** Nach Kenntnis eines Passworts konnten TOTP-Codes unbegrenzt ausprobiert werden. Ein gültiger Zeitschritt konnte außerdem wiederholt verwendet werden.
- **Änderung:** Fünf Fehlversuche sperren den Benutzer für 15 Minuten. Erfolgreiche TOTP-Zeitschritte werden in `totp_last_counter` gespeichert und atomar nur einmal akzeptiert. Ungültige und wiederverwendete Codes werden gesperrt bzw. abgewiesen.
- **Verifikation:** `npm test` enthält TOTP-Malformed-Input- und Replay-nahe Regressionstests. `node --check server/index.js server/totp.js` bzw. die einzelnen Node-Syntaxprüfungen liefen erfolgreich.
- **Zurücksetzen:** Die Spalten `totp_failed_attempts`, `totp_locked_until` und `totp_last_counter` aus `db/schema.sql` entfernen und die frühere TOTP-Implementierung aus `server/index.js` wiederherstellen. Eine bestehende Sperre kann mit `UPDATE users SET totp_failed_attempts=0, totp_locked_until=NULL, totp_last_counter=NULL;` aufgehoben werden.

## 2. Antragsstatus konnte vom Mitarbeiter manipuliert werden

- **Betroffene Stelle:** `server/state.js`, `public/main-app.js`, `server/index.js`, `db/schema.sql`
- **Auswirkung:** Mitarbeiter konnten eigene oder fremde Statusfelder in Anträgen auf `genehmigt`/`abgelehnt` setzen und Entscheidungsmetadaten fälschen. Objektleitung und Disposition konnten kein serverseitiges Abwesenheitsdatum aus einer Genehmigung erzeugen.
- **Änderung:** Mitarbeiter-Patches dürfen Anträge nur als `offen` im eigenen Personalbereich anlegen oder zurückziehen. Fremde Statuswerte und Entscheidungsfelder werden verworfen. Genehmigung und Ablehnung laufen über eine separate Route mit Rollen-, Objektbereichs-, Versions- und Statusprüfung. Eine Genehmigung legt Abwesenheiten und einen Audit-Eintrag innerhalb derselben Transaktion an.
- **Verifikation:** Node-State-Tests prüfen die Mitarbeiterfilterung. Die Route wurde per Syntaxprüfung und regulärem Diff geprüft; keine Live-Datenbank ist in dieser Arbeitsumgebung verfügbar.
- **Verifikation:** Live-Integration am 2026-12-03 mit Compose-Stack auf Port 18096:
  - Mitarbeiter konnte über `PATCH /api/state` einen neuen offenen Antrag erstellen (`200`, Versionsstand 4).
  - Administrator konnte über `POST /api/requests/integration-request-live/decision` genehmigen (`200`, Versionsstand 5).
  - Der Server erzeugte genau zwei Abwesenheitseinträge für den Antrag im Zeitraum 2026-12-22 bis 2026-12-23.
  - Ein Mitarbeiter-Patch mit derselben bestehenden Antrag-ID und gefälschten Feldern wurde auf den vorhandenen serverseitigen Antrag reduziert (`200`, Versionsstand 6); Status, Entscheider und Entscheidungszeit blieben erhalten.
  - Direkter Entscheidungsaufruf durch den Mitarbeiter wurde mit `403 Keine Berechtigung` abgewiesen.
  - Archivzugriff durch den Mitarbeiter wurde mit `403 Keine Berechtigung für Archivdaten` abgewiesen.
  - Die Node-Regressionen bestanden anschließend mit 6/6 Tests.
- **Zurücksetzen:** Die Route `POST /api/requests/:id/decision` und die Frontend-Funktion `decideRequest()` entfernen, die frühere Frontend-Freigabelogik wiederherstellen und die frühere `employee`-/`site_lead`-/Full-Scope-Antragsverarbeitung in `server/state.js` einsetzen. Den Requests-Constraint mit `ALTER TABLE requests DROP CONSTRAINT IF EXISTS requests_status_check;` entfernen.

## 3. Hardcodierte/fallback-basierte Initialzugänge

- **Betroffene Stelle:** `server/index.js`, `docker-compose.yml`, `Dockerfile`, `docker-compose.prod.yml`
- **Auswirkung:** Bei fehlenden Umgebungsvariablen konnten öffentlich bekannte Admin-/Testpasswörter erzeugt werden. Ohne `NODE_ENV=production` konnten Testdaten geladen werden.
- **Änderung:** Starten ohne gültige `ADMIN_EMAIL`, 16 Zeichen langes `ADMIN_PASSWORD`, 32 Zeichen langes `SETTINGS_SECRET` oder `ADMIN_PASSWORD` ist kein Fallbackpfad mehr. Testdaten laden nur bei explizit gesetztem `SEED_TEST_DATA=true`, nicht in Produktion und mit mindestens 16 Zeichen langem Testpasswort.
- **Verifikation:** Compose-Startkonfiguration wurde mit Platzhalterwerten erfolgreich validiert. Code-Startprüfungen wurden syntaktisch geprüft.
- **Zurücksetzen:** Die Längenprüfungen in `seed()` und `seedTestData()` und die Docker-Compose-Variablenanforderungen entfernen; den früheren Fallback gezielt aus dem Versionsstand wiederherstellen. Keine Produktion mit den früheren Fallbackpasswörtern betreiben.

## 4. Archivdaten für Mitarbeiter sichtbar

- **Betroffene Stelle:** `server/index.js` (`GET /api/archives`)
- **Auswirkung:** Mitarbeiter konnten Objekt-/Monats-/Empfänger- und Versionsmetadaten fremder Objekte abfragen.
- **Änderung:** Die Route verweigert jetzt Rolle `employee`; Objektleitung bleibt auf den eigenen Objektbereich begrenzt.
- **Verifikation:** Route-Syntax geprüft; Server-Start und Live-API nicht verfügbar.
- **Zurücksetzen:** Die Blockade `if (req.session.role === 'employee')` in `server/index.js` entfernen.

## 5. SMTP-Hostwechsel ohne neues Passwort

- **Betroffene Stelle:** `server/settings.js`, `server/index.js`, `server/mail.js`
- **Auswirkung:** Ein Hostwechsel konnte ein bestehendes SMTP-Passwort auf einen neuen Server übernehmen. Nicht-verifizierte TLS-Verbindungen waren möglich.
- **Änderung:** Bei Änderung von Host oder Benutzer wird ein neues Passwort verlangt. SMTP-Verbindungen verlangen außerhalb des lokalen Testports TLS und prüfen Zertifikate.
- **Verifikation:** `npm test` enthält einen SMTP-TLS-/Zertifikatskonfigurations-Test. Compose und Syntaxprüfungen liefen erfolgreich.
- **Zurücksetzen:** Die Host-/Benutzerwechsel-Prüfungen in `server/settings.js` und `server/index.js` entfernen und die SMTP-Konfiguration in `server/mail.js` auf den früheren Stand reduzieren.

## 6. Unvollständige Backup-/Restore-Garantien

- **Betroffene Stelle:** `scripts/backup.sh`, `scripts/restore.sh`, `docs/PRODUCTION.md`
- **Auswirkung:** Backups und Restore lieferten ohne klare Fehlerkontrolle uneindeutige Ergebnisse; Restore-Eingaben konnten mit SQL-Fehlern teilweise angewendet werden.
- **Änderung:** `pg_dump --clean --if-exists` erzeugt saubere SQL-Dumps. Restore läuft mit `ON_ERROR_STOP=1` und `--single-transaction`, damit Fehler die Datenbank nicht teilweise verändern.
- **Verifikation:** `bash -n scripts/*.sh` erfolgreich; Docker-Compose-Konfiguration erfolgreich.
- **Zurücksetzen:** Die Flags in `scripts/backup.sh` und `scripts/restore.sh` auf die frühere Einzelbefehlsfassung zurücksetzen.

## 7. Produktkonfiguration und Compose

- **Betroffene Stelle:** `Dockerfile`, `docker-compose.yml`, `docker-compose.prod.yml`, `scripts/prod-check.sh`
- **Auswirkung:** Das Image konnte ohne Produktionsumgebungsflag starten. Der Produktionscheck prüfte einen veralteten `SEED_DEMO`-Namen.
- **Änderung:** Image setzt `NODE_ENV=production`, Compose verlangt Pflichtwerte, Produktions-Override erzwingt Secure-Cookies und Testdaten-aus, der Produktionscheck prüft `SEED_TEST_DATA=false`.
- **Verifikation:** Am 2026-12-03 wurden beide Compose-Dateien mit realistischen Pflichtwerten (`POSTGRES_PASSWORD`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `SETTINGS_SECRET`, `TEST_DATA_PASSWORD`) erfolgreich gerendert. Docker 29.10.1/Compose v5.8.1 bauten das Image erfolgreich und starteten DB sowie App auf einem freien konfigurierbaren Host-Port. Der Live-Healthcheck `GET /api/health` antwortete auf `127.0.0.1:18096` mit HTTP 200 und `{"ok":true,"service":"wachtwerk-pro","version":"2.2.0"}`. Der feste Port 8095 war durch den bereits laufenden fremden Stack belegt; deshalb wurde die App über den neuen `APP_PORT`-Parameter auf 18096 gestartet. Der reguläre Stand lässt den bisherigen Default 8095 unverändert.
- **Zurücksetzen:** `ENV NODE_ENV=production` aus dem Dockerfile entfernen, die Compose-Pflichtwertdeklarationen und Prod-Variablen aus den früheren Fassungen wiederherstellen und `SEED_DEMO=false` im Check verwenden, falls die alte Codebasis wiederhergestellt wird.

## 8. Weitere bestätigte Integritätsverbesserung

- **Betroffene Stelle:** `server/state.js`, `db/schema.sql`
- **Auswirkung:** Das ChangeLog konnte von Objektleitung/Disposition durch Clientdaten ersetzt oder gefälscht werden.
- **Änderung:** Change-Log-Einträge erhalten serverseitigen Zeitpunkt, Benutzername und Rolle. Bestehende Einträge werden bei Objektupdates nicht mehr gelöscht. Die Requests-Tabelle erzwingt gültige Statuswerte.
- **Verifikation:** `npm test` prüft Scope-/Secret-Filtration. SQL-Schema wurde per Compose-/Syntaxprüfung nicht gegen eine Live-Datenbank ausgeführt.
- **Zurücksetzen:** Die JSON-Log-Normalisierung in `server/state.js` entfernen und den Status-Constraint in `db/schema.sql`/der Datenbank mit `ALTER TABLE requests DROP CONSTRAINT IF EXISTS requests_status_check;` entfernen.
