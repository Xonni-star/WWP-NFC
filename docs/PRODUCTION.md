# Produktionsbetrieb – Checkliste

Diese Anleitung beschreibt den letzten Schritt vom getesteten Docker-Stack zum öffentlichen Betrieb.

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

```sh
./scripts/backup.sh
```

Empfohlen: täglicher Cronjob, Aufbewahrung 14 Tage, zusätzlich verschlüsselte Offsite-Kopie.

Restore-Test:

```sh
./scripts/restore.sh backups/wachtwerk-YYYYMMDD-HHMMSS.sql.gz
```

Der Restore ist erst akzeptiert, wenn er auf einer Testinstanz erfolgreich war.

## 6. Updates

```sh
./scripts/backup.sh
git pull
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile public up -d --build
curl -fsS https://deine-domain.de/api/health
```

## 7. Sicherheits-Check vor Go-Live

- [ ] `SEED_TEST_DATA=false`, keine Testkonten
- [ ] starke Passwörter, TOTP für alle Konten
- [ ] `COOKIE_SECURE=true`, HTTPS erzwungen
- [ ] Domain in den App-Einstellungen gespeichert, DNS zeigt auf den Server
- [ ] SMTP in den App-Einstellungen gespeichert, Testmail angekommen
- [ ] Firewall: nur 22, 80, 443 offen; DB nicht von außen erreichbar
- [ ] Backup und Restore getestet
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
