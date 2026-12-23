# Produktionsfreigabe: Checkliste vor dem Go-live

Diese Liste muss vor dem echten Produktivstart vollständig abgehakt sein. Sie ist aus den Ergebnissen der Abschlussprüfung abgeleitet (`docs/FINAL_PRODUCTION_READINESS_REPORT.md`).

## A. Server und Umgebung
- [ ] Linux-Server mit Node.js 22 LTS (`node -v` geprüft)
- [ ] PostgreSQL 16 erreichbar (`pg_isready`)
- [ ] Anwendungscode aus dem Repository in der freigegebenen Version ausgecheckt (`git describe --tags`)
- [ ] Abhängigkeiten installiert (`npm ci`)
- [ ] Konfiguration aus `.env.production.example` erstellt – **nicht** aus der Testumgebung übernommen
- [ ] `SETTINGS_SECRET` (mindestens 32 zufällige Zeichen) gesetzt
- [ ] `DATABASE_URL` zeigt auf die Produktionsdatenbank
- [ ] `NODE_ENV=production` gesetzt
- [ ] `COOKIE_SECURE=true` gesetzt

## B. HTTPS und Zugriff
- [ ] TLS-Zertifikat gültig (`openssl s_client -connect ... -servername ...`)
- [ ] Reverse Proxy (nginx) leitet auf die Anwendung weiter, `X-Forwarded-*` gesetzt
- [ ] HSTS aktiv (`curl -sI` zeigt `strict-transport-security`)
- [ ] Anwendung nur über HTTPS erreichbar, nicht über HTTP
- [ ] Firewall: nur 443 (und ggf. 80 für die Weiterleitung) offen

## C. Zugangsdaten
- [ ] Administrator-Konto mit starkem, einzigartigem Passwort
- [ ] TOTP für den Administrator eingerichtet und der Wiederherstellungscode sicher verwahrt
- [ ] Alle Standard-/Demo-Konten entfernt oder mit neuen Passwörtern versehen
- [ ] Keine Zugangsdaten im Repository, in Logs oder in Screenshots
- [ ] Dateirechte: `.env` 600, Schlüsselverzeichnisse 700

## D. Datenbank
- [ ] Datenbank angelegt, alle Migrationen beim Start durchgelaufen (Log geprüft)
- [ ] Feste IP des Datenbank-Servers dokumentiert (Verbindung in `DATABASE_URL`)
- [ ] Datenbankbenutzer nur mit den nötigen Rechten (kein Superuser)
- [ ] Erstes vollständiges Backup erzeugt und in eine Wegwerf-Datenbank zurückgespielt (einmal echt, nicht nur logisch)

## E. Backups und Wiederherstellung
- [ ] Tägliches automatisches Backup eingerichtet (`scripts/backup.sh` per cron)
- [ ] Aufbewahrungsdauer festgelegt (Standard: 14 Tage)
- [ ] Backup-Dateien liegen außerhalb des Servers (zweiter Ort)
- [ ] Ein Restore wurde einmal durchgeführt und die Daten wurden geprüft
- [ ] Backup-Verschlüsselung/Zugriffsrechte geklärt

## F. Monitoring und Betrieb
- [ ] Health-Endpunkt überwacht (`/api/health`), Alarm bei Ausfall
- [ ] Dienst als systemd-Service eingerichtet (`deploy/wachtwerk-apleona.service`), Neustart bei Absturz
- [ ] Festplattenplatz überwacht (Logs, Backups)
- [ ] Protokollrotation eingerichtet
- [ ] Wer wird bei einem Ausfall benachrichtigt?

## G. Updates und Rollback
- [ ] Update-Ablauf dokumentiert: Backup → Code → `npm ci` → Migrationen beim Start → Neustart → Health-Prüfung
- [ ] Rollback-Ablauf festgelegt (vorherige Version + Datenbank-Backup)
- [ ] Ablauf für die Schlüsselrotation der Terminals dokumentiert (Rotation nur bei aktivem Gerät; alter Schlüssel bleibt bis zur Serverbestätigung gültig)
- [ ] Ein Update wurde mindestens einmal auf der Testumgebung durchgespielt (`scripts/deploy-update-test.js`)

## H. Android-Terminal
- [ ] Terminal-App mit der Produktionssignatur installiert (`apksigner verify`)
- [ ] Gerät registriert und durch einen Administrator freigegeben (Zustand `active`)
- [ ] Versionsdatei für Updates erreichbar (`/downloads/terminal-version.json`)
- [ ] Terminal meldet „Server: online", „Gerät: aktiv", „Sync: 0 wartend"
- [ ] Ausweise gedruckt/getestet und Mitarbeitern zugeordnet
- [ ] Admin-PIN gesetzt – nur für berechtigte Ausweise
- [x] Ein Offline-Test auf dem Gerät durchgeführt (Buchungen offline, Neustart, wieder online, Synchronisierung – auf dem Samsung bestanden; in einem späteren Durchgang erneut mit 100 Buchungen und App-Neustart bestätigt)

## I. Freigabeentscheidung
- [ ] Offene Punkte aus `docs/OPEN_ISSUES_AND_RISKS.md` bewertet: keine P0/P1 mehr
- [ ] Go/No-Go im Team entschieden und dokumentiert
- [ ] Verantwortlicher für den Produktivstart benannt

**Freigabekriterium:** Erst wenn alle Punkte abgehakt sind und kein P0- oder P1-Punkt mehr offen ist, darf „GO" gegeben werden.
