# Produktionsbetrieb – Checkliste

Stand: 25.12.2026 · Commit `33c07b` (Docker-Integration/CI-Job, Parent-Commit;
davor `ee1e80a`, Code `82786c3`). Docker-Lauf/Container-Integration ist
noch nicht grün nachgewiesen; der CI-Lauf `51799206898` hat den
Docker-Job fehlgeschlagen (Healthcheck, Exit 1), Gesamtlauf nicht grün.
Dieses Dokument beschreibt die Bedienung, keine aktuelle Produktionsfreigabe.

Diese Anleitung beschreibt den letzten Schritt vom vorbereiteten Docker-Stack
(Konfiguration/Unit-Tests; Lauf offen) zum öffentlichen Betrieb. Der aktuelle
Betrieb auf diesem Server läuft ohne Docker als systemd-Benutzerdienste
(siehe unten); der Docker-Produktionspfad ist die Alternative/öffentliches
Profil und wurde nicht ausgeführt.

## Aktueller Betrieb auf diesem Server (Unterpfad)

Die laufende Produktivinstanz wird nicht über Docker, sondern als systemd-Benutzerdienste betrieben:

| Dienst | Port |
|---|---|
| `wachtwerk-apleona.service` (Express-App) | `127.0.0.1:8098` |
| `wachtwerk-apleona-proxy.service` (Unterpfad-Proxy) | `127.0.0.1:8097` |
| nginx (Systemdienst, TLS) | `https://alfasecuritysoft.com/apleona` |

Konfiguration: `/home/xonni/.config/wachtwerk/apleona.env` (Rechte 600),
Datenbank `wachtwerk_apleona`. Details unter `docs/SUBPATH_DEPLOYMENT.md`.

## 1. Voraussetzungen

- Server in Deutschland/EU mit Docker und Docker Compose
- Domain, DNS-A-Record auf den Server
- Ports 80 und 443 erreichbar
- SMTP-Zugang eines Providers (Host, Port, Benutzer, Passwort, Absender) – wird später in der App eingetragen
- Entscheidung zu DSGVO-Unterlagen (VVT, AVV, Löschkonzept, ggf. DSFA/Betriebsrat)
- In Produktion ist `ANDROID_SIGNING_SHA256` PFLICHT: 64 hexadezimale Zeichen
  (Doppelpunkte erlaubt) des Signaturzertifikats des auszuliefernden
  Release-APKs. Fehlt der Wert oder ist er ungültig, startet der Server in
  `NODE_ENV=production` nicht mehr (fail-closed). Der Wert in
  `.env.production.example` ist ein Beispiel/Platzhalter und kein Freigabebeweis;
  trage den tatsächlichen Fingerabdruck ein. Neue Geräte benötigen
  `versionCode >= 13`; ältere Terminals müssen aktualisiert werden.

## 2. Konfiguration

```sh
cp .env.production.example .env
```

Werte ersetzen:

```sh
openssl rand -hex 32     # POSTGRES_PASSWORD
openssl rand -base64 24  # ADMIN_PASSWORD
openssl rand -hex 32     # SETTINGS_SECRET
```

Pflichtwerte in `.env`:

- `ADMIN_EMAIL`, `ADMIN_PASSWORD` (mindestens 16 Zeichen)
- `POSTGRES_PASSWORD` (mindestens 20 Zeichen)
- `SETTINGS_SECRET` (mindestens 32 Zeichen, verschlüsselt das SMTP-Passwort)
- `SEED_TEST_DATA=false`
- `COOKIE_SECURE=true`
- `ANDROID_SIGNING_SHA256` (64 hex, Pflicht in Produktion; siehe Voraussetzungen)

Domain und SMTP werden **nicht** in `.env` eingetragen. Nach dem ersten Login
öffnest du **Einstellungen → Domain & E-Mail-Versand** und trägst dort ein:

- Öffentliche Adresse, z. B. `https://dienstplan.deine-firma.de`
- SMTP-Server, Port, Benutzer, Passwort, Absenderadresse und Absendername

Die Werte werden serverseitig gespeichert; das SMTP-Passwort AES-256-GCM-verschlüsselt.
E-Mail-Schaltflächen erscheinen erst, wenn ein SMTP-Server konfiguriert ist.

## 3. Start

```sh
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile public up -d --build
```

Caddy nutzt On-Demand-TLS: Es stellt ein Zertifikat aus, sobald die in der App
gespeicherte Domain per DNS auf den Server zeigt und zum ersten Mal über HTTPS
aufgerufen wird. Vorher werden keine Zertifikate angefordert.

Danach:

```sh
./scripts/prod-check.sh
```

`prod-check.sh` prüft Konfiguration/Compose-Validierung und Health-Check; ein
bestehender Check ist kein Nachweis eines gestarteten Container-Stacks. Der
Docker-Stack wurde in dieser Runde nicht ausgeführt (kein Daemon-/Rechtezugriff);
die systemd-Betriebsvariante oben ist der aktive Betrieb auf diesem Server.

## 4. Erster Login

Der erste Login erfolgt über einen SSH-Tunnel, solange noch keine Domain
eingetragen ist (Secure-Cookies funktionieren auf `127.0.0.1`):

```sh
ssh -L 8095:127.0.0.1:8095 benutzer@server
```

Dann lokal `http://127.0.0.1:8095` öffnen und mit `ADMIN_EMAIL` /
`ADMIN_PASSWORD` aus `.env` anmelden. TOTP einrichten (QR-Code).

Anschließend **Einstellungen → Domain & E-Mail-Versand**:

1. Öffentliche Adresse eintragen, z. B. `https://dienstplan.deine-firma.de`.
2. DNS-A-Record dieser Domain auf den Server zeigen lassen.
3. SMTP-Zugang eintragen und **Testmail senden**.

Ab jetzt leitet Caddy HTTP auf HTTPS um, und das TLS-Zertifikat wird beim
ersten Aufruf automatisch ausgestellt. Danach echte Benutzer und Stammdaten
anlegen; keine Testdaten.

## 5. Backups

### 5.1 Datenbank-Backup (Skript)
```sh
./scripts/backup.sh
```
Erstellt einen logischen PostgreSQL-Dump (`pg_dump --clean --if-exists`,
komprimiert) unter `backups/wachtwerk-YYYYMMDD-HHMMSS.sql.gz`, Rechte 600 und
räumt Dateien älter als 14 Tage auf. **Wichtig:** Dieses Skript enthält nur
die Datenbank. DMS-Dokumentdateien unter `/data/dms` und App-Backups unter
`/data/backups` werden nicht mit erfasst.

### 5.2 Vollständiges Backup inkl. DMS-Dateien
Für einen vollständigen Betriebsbackup verwendest du das Admin-Backup der
App (`/api/admin/backup`, Oberfläche/API mit Admin-/Management-Berechtigung).
Die App-Backups enthalten Datenbank, DMS-Dateien (`/data/dms`), Wachbuch-Anhänge
(`/data/wachbuch`) und Backup-Dateien (`/data/backups`) mit Prüfsummen/Dateianzahl
und sind der Weg für Restore inklusive Dateien. Alle drei Ordner liegen auf dem
Volume `wwp_data`; es muss dem App-Benutzer `node` (UID/GID 1000) gehören
(`docker run --rm -v <projekt>_wwp_data:/data alpine:3.20 chown -R 1000:1000 /data`),
sonst schlägt der erste Upload mit 500 fehl. Alternativ kannst du die persistenten
Bereiche `/data/dms`, `/data/wachbuch` und `/data/backups` separat sichern (z. B. per
`docker run --rm -v wwp_data:/data ... tar` oder dem Host-/Backup-Tool).
Empfohlen: täglicher Cronjob für das Vollbackup, Aufbewahrung 14 Tage,
zusätzlich verschlüsselte Offsite-Kopie. Der DB-Dump aus 5.1 ist als
Zusatz-/Point-in-Time-Wiederaufnahme nützlich, ersetzt aber kein vollständiges
DMS-Backup.

### 5.3 Restore
- **Vollständig (DB + DMS-Dateien):** Admin-Backup über
  `/api/admin/backup/<name>/restore` mit `confirm=WIEDERHERSTELLEN`
  (Oberfläche/API). Die Wiederherstellung prüft Base64/SHA-256/Dateianzahl/
  referenzierte Dateien, arbeitet mit Journal/Snapshot und Rollback und
  stellt DB und Dateien zusammen. Sitzungen werden nach dem Restore
  invalidiert (Nutzer werden ersetzt).
- **Nur Datenbank:** `./scripts/restore.sh backups/wachtwerk-YYYYMMDD-HHMMSS.sql.gz`
  (nach Bestätigung `JA`). Dies ist ein DB-Restore und **nicht** für einen
  DMS-vollständigen Restore geeignet. Wenn nur die DB wiederhergestellt wird,
  musst du die zugehörigen DMS-Dateien separat aus dem Vollbackup wiederherstellen
  und Prüfsummen/Dateianzahl prüfen; sonst fehlen referenzierte Dokumente.
- Der Restore ist erst akzeptiert, wenn er auf einer Testinstanz erfolgreich
  war (inkl. DMS-Dateien/Prüfsummen). Ein DB-only-Restore ohne DMS-Prüfung
  ist kein vollständiger Restore-Nachweis.

## 6. Updates

```sh
# Vollbackup inkl. DMS-Dateien (Admin-Backup/API), nicht nur DB-Dump
# bzw. zusätzlich /data/dms und /data/backups sichern
git pull
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile public up -d --build
curl -fsS https://deine-domain.de/api/health
```

Vor dem Update ein vollständiges Backup (DB + DMS-Dateien) anlegen; der
DB-only-Dump aus `./scripts/backup.sh` allein reicht für ein Update mit
DMS-Dokumenten nicht. Nach dem Start Health-Check und bei Bedarf einen
Restore-Test auf einer Kopie/Testinstanz durchführen.

## 7. Sicherheits-Check vor Go-Live

- [ ] `SEED_TEST_DATA=false`, keine Testkonten
- [ ] starke Passwörter, TOTP für alle Konten
- [ ] `COOKIE_SECURE=true`, HTTPS erzwungen
- [ ] Domain in den App-Einstellungen gespeichert, DNS zeigt auf den Server
- [ ] SMTP in den App-Einstellungen gespeichert, Testmail angekommen
- [ ] Firewall: nur 22, 80, 443 offen; DB nicht von außen erreichbar
- [ ] Backup und Restore getestet – vollständig inkl. DMS-Dateien/Prüfsummen,
  nicht nur DB-Dump
- [ ] `ANDROID_SIGNING_SHA256` aktuell/gültig (Server startet in Produktion
  sonst nicht); neue Terminals `versionCode >= 13`
- [ ] Logs enthalten keine Passwörter/TOTP-Secrets
- [ ] DSGVO: VVT, AVV mit Hoster/Mailprovider, Löschfristen
- [ ] Betriebsrat/§ 87 BetrVG für Änderungsprotokoll geklärt
- [ ] Notfallzugang und Verantwortlichkeiten dokumentiert

## 8. Bewusste Grenzen

- Lokale Konten + TOTP; kein SSO/OIDC
- Kein Mandantenbetrieb
- Keine Lohnabrechnung
- Zeiterfassungsterminals benötigen keine Lizenzaktivierung
- Backup/Restore und DSGVO-Prozesse sind Betreiberpflichten
- `./scripts/backup.sh`/`restore.sh` sind DB-Dump/DB-Restore; für DMS-Dokumente
  ist das Admin-Vollbackup inkl. Dateien/Prüfsummen erforderlich
- Docker-Stack/Container-Integration ist in dieser Runde nicht ausgeführt
  (kein Daemon-/Rechtezugriff); der aktive Betrieb läuft per systemd. Eine
  Produktionsfreigabe wird durch diese Bedienungsanleitung nicht behauptet.
