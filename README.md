# Wachtwerk Pro – Produktionsversion

Dienstplanung für Sicherheitsdienste: Mitarbeiter, Objekte, Schichtmodelle,
Abwesenheiten, PDF-Matrizen und E-Mail-Versand.

- Node 22 + Express 5
- PostgreSQL 16
- Lokale Konten mit scrypt-Passworthashes und Pflicht-TOTP
- Serverseitige Sessions, CSRF-Schutz, Rate-Limit, Security-Header
- Rollen- und Objektbereichsfilter serverseitig
- PDF-Erzeugung und SMTP-Versand serverseitig
- Docker Compose mit App, PostgreSQL, Mailpit (Test) und Caddy/TLS
- Zeitzone für Schichtmatching und Reports (default `Europe/Berlin`, env `TIMEZONE`)
- Domain und SMTP werden **in der App** eingetragen, nicht in `.env`

---

## Voraussetzungen

- Docker Engine 24+ mit Docker Compose v2
- Server mit 2 vCPU, 2 GB RAM und 20 GB Speicher (empfohlen)
- Domain, deren DNS-A-Record auf den Server zeigt
- Offene Ports 80 und 443
- SMTP-Zugang eines Providers (später in der App eintragbar)

---

## Schnellstart lokal (Test)

```sh
git clone https://github.com/Xonni-star/WWP-NFC.git
cd WWP-NFC
cp .env.example .env
```

In `.env` ein sicheres `ADMIN_PASSWORD` (mindestens 16 Zeichen) und ein
`SETTINGS_SECRET` eintragen. Die Vorlage enthält außerdem die Pflichtwerte
`POSTGRES_PASSWORD` und `ADMIN_EMAIL`; bitte alle `CHANGE_ME`-Platzhalter
ersetzen (`.env` wird nicht versioniert):

```sh
openssl rand -hex 32
```

Dann starten:

```sh
docker compose --profile test up -d --build
```

- App: <http://127.0.0.1:8095>
- Mailpit (Test-Postfach): <http://127.0.0.1:8025>

Beim ersten Login mit `ADMIN_EMAIL` / `ADMIN_PASSWORD` anmelden. Es erscheint
die **TOTP-Einrichtung**: QR-Code mit einer Authenticator-App scannen und den
6-stelligen Code bestätigen. Ab dann ist der Code bei jeder Anmeldung nötig.

Das Testprofil legt Testdaten an (`SEED_TEST_DATA=true`). Für einen echten Betrieb
immer das Produktionsprofil unten verwenden.

---

## Produktionsinstallation

### 1. Server vorbereiten

- DNS-A-Record der Wunschdomain auf die Server-IP setzen.
- Firewall: nur 22 (SSH), 80 und 443 öffnen. Die Datenbank bleibt intern.
- Docker und Docker Compose installieren.

### 2. Projekt holen

```sh
git clone https://github.com/Xonni-star/WWP-NFC.git
cd WWP-NFC
```

### 3. `.env` erzeugen

```sh
cp .env.production.example .env
```

Drei Werte mit sicheren Zufallswerten erzeugen und in `.env` eintragen:

```sh
openssl rand -hex 32     # POSTGRES_PASSWORD
openssl rand -base64 24  # ADMIN_PASSWORD (mindestens 16 Zeichen)
openssl rand -hex 32     # SETTINGS_SECRET
```

Zusätzlich in `.env` setzen:

```sh
ADMIN_EMAIL=admin@deine-firma.de
ADMIN_NAME=Administrator
SEED_TEST_DATA=false
COOKIE_SECURE=true
```

Die Vorlage enthält Platzhalter für alle Pflichtwerte; die drei Zufallswerte und
`ADMIN_EMAIL` ersetzen.

`DOMAIN` und `SMTP_*` sind **nicht** nötig. Diese Werte werden nach dem ersten
Login in der App gespeichert.

### 4. Starten

```sh
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile public up -d --build
```

Prüfen:

```sh
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
curl -fsS http://127.0.0.1:8095/api/health
```

### 5. Erster Login (SSH-Tunnel)

Solange noch keine Domain eingetragen ist, läuft der erste Login über einen
SSH-Tunnel. Secure-Cookies funktionieren auf `127.0.0.1`.

```sh
ssh -L 8095:127.0.0.1:8095 benutzer@server
```

Dann lokal <http://127.0.0.1:8095> öffnen und mit `ADMIN_EMAIL` /
`ADMIN_PASSWORD` anmelden. TOTP einrichten.

### 6. Domain und SMTP in der App eintragen

**Einstellungen → Domain & E-Mail-Versand**

1. Öffentliche Adresse eintragen, z. B. `https://dienstplan.deine-firma.de`.
2. Speichern. Caddy stellt beim ersten HTTPS-Aufruf automatisch das
   TLS-Zertifikat aus (On-Demand-TLS).
3. SMTP-Server, Port, Benutzer, Passwort und Absenderadresse eintragen.
4. **Testmail senden** und den Eingang prüfen.

Das SMTP-Passwort wird AES-256-GCM-verschlüsselt in PostgreSQL gespeichert und
nie an den Browser zurückgegeben. E-Mail-Schaltflächen erscheinen erst, wenn
SMTP konfiguriert ist.

### 7. Produktionscheck

```sh
./scripts/prod-check.sh
```

Der Check liest Domain und SMTP aus der Datenbank. Fehlende Angaben werden als
`INFO` gemeldet, sicherheitskritische Punkte als `FAIL`.

Danach `https://deine-domain.de` aufrufen und prüfen, ob das Zertifikat gültig
ist. Erst danach echte Benutzer und Stammdaten anlegen.

---

## Backups

```sh
./scripts/backup.sh
```

Erzeugt `backups/wachtwerk-<Zeitstempel>.sql.gz` und löscht Dateien älter als
14 Tage. Empfohlen: täglicher Cronjob plus verschlüsselte Offsite-Kopie.

Wiederherstellen:

```sh
./scripts/restore.sh backups/wachtwerk-YYYYMMDD-HHMMSS.sql.gz
```

Der Restore verlangt eine Bestätigung mit `JA`. Vorher testen – ein
ungetestetes Backup ist kein Backup.

---

## Updates

```sh
./scripts/backup.sh
git pull
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile public up -d --build
curl -fsS https://deine-domain.de/api/health
```

---

## Nützliche Befehle

```sh
# Logs
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f app

# Status
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps

# Stoppen
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile public down

# Nur lokaler Testbetrieb
docker compose --profile test up -d --build
```

---

## Dokumentation

- `docs/ARCHITECTURE.md` – Systemarchitektur
- `docs/ANDROID.md` – Android-Terminal und Geräteidentität
- `docs/DEVICE_SECURITY.md` – Geräteidentität, Freigabe und Statusmodell
- `docs/KEY_ATTESTATION.md` – serverseitige Key-Attestation und Sicherheitsstufen
- `docs/KEY_ATTESTATION_AUDIT_REPORT.md` – Auditbericht zur Attestation-Korrektur
- `docs/NFC_SECURITY.md` – NFC-/Ausweisverarbeitung und Schutzmaßnahmen
- `docs/OFFLINE_SYNC.md` – Offline-Synchronisierung und Konfliktmanagement
- `docs/ROLES_PERMISSIONS.md` – Rollen und Berechtigungen
- `docs/DATABASE.md` – Datenbankschema und Migrationen
- `docs/TESTING.md` – Testverfahren und Nachweise
- `docs/CHANGELOG.md` – nachvollziehbare Änderungen
- `docs/PRODUCTION.md` – Go-Live-Checkliste, Sicherheit, DSGVO, Betrieb
- `docs/DEVICE_IDENTITY_SECURITY.md` – Detaildokument Geräteregistrierung und Signaturen
- `docs/ANDROID_TERMINAL_UI.md` – Terminal-UI, Designsystem, Kiosk-Darstellung
- `docs/SUBPATH_DEPLOYMENT.md` – Betrieb unter einem Unterpfad (z. B. `/apleona`)
- `docs/PRODUCTION_READINESS_REPORT.md` – Abschlussbericht der Produktionsreife-Prüfung
- `docs/BROWSER-TESTREPORT.md` – Browser-Tests, Ergebnisübersicht und Screenshot-Nachweise
- `docs/BENUTZERHANDBUCH-GRUNDLAGE.md` – Grundlage für das Benutzerhandbuch
- `docs/HOMEPAGE-SCREENSHOT-GUIDE.md` – Auswahl und Einbindung der Produktbilder
- `docs/screenshots/SCREENSHOT-INDEX.md` – Index aller Screenshots
- `.env.production.example` – Vorlage für die Produktionsumgebung

---

## Wichtige Grenzen

- Nur ein Unternehmen, keine Mandantenfähigkeit.
- Kein SSO/OIDC; lokale Konten mit Pflicht-TOTP.
- Keine Lohnabrechnung; Zeiterfassungsterminals sind serverautoritative NFC-Terminals mit administrierter Gerätebindung.
- Backup/Restore, DSGVO-Unterlagen und Betriebskonzept sind Betreiberpflichten.
- Vor echten Personendaten: `docs/PRODUCTION.md` vollständig abarbeiten.

## Lizenzmanagement

Wachtwerk-Pro benötigt keine Lizenzaktivierung und keinen externen Lizenzserver.
Alle Funktionen sind ohne Lizenzschlüssel, Lizenzartefakt oder Verbindung zu
einem Lizenzserver nutzbar. Die Zeiterfassung, Dienstplanung, Mitarbeiter- und
Objektverwaltung sowie alle Auswertungen stehen ohne Einschränkungen zur Verfügung.
