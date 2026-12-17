# Wachtwerk-Pro – Architektur-Basislinie Zeiterfassung

## Zweck und Abgrenzung

Dieses Dokument beschreibt ausschließlich den tatsächlich verifizierten Repository-Stand als Ausgangspunkt für das lizenzpflichtige Zeiterfassungsmodul `time_tracking`. Es enthält keine erfundenen Produktentscheidungen und legt keine späteren Annahmen fest.

Dieses Dokument entstand als Phase-1-Basislinie und wurde nach der Implementierung um den tatsächlichen Code- und Nachweisstand ergänzt.

## Implementierungsstand nach Phase 2 bis 8

Die nachfolgenden Punkte beschreiben den tatsächlichen Code-Stand und ersetzen keine anfängliche Sollanalyse:

- Die additive Migration `db/migrations/003_time_tracking_core.sql` legt Geräte-, Tag-, Challenge-, Event-, Korrektur- und Sync-Receipt-Tabellen an.
- Die additive Migration `db/migrations/004_time_tracking_accounts.sql` ergänzt `effective_time` und serverseitige Mitarbeiter-Zeitkonten.
- `server/time-tracking/time-tracking-router.js` implementiert Lizenz-, Rollen-, Object-Scope-, Zustands-, Dienstplan-, Idempotenz-, Geräte-, Tag-, Sync- und Berichtspfade.
- Die Browsernavigation enthält die Zeiterfassungssicht für Mitarbeiter und Personalrollen.
- Das native Android-Projekt liegt unter `android/`.
- Standard-NFC-Tags können offline in eine lokale Warteschlange aufgenommen werden; sichere Tags benötigen eine live Server-Challenge.
- Serverevents verlangen ein freigeschaltetes Gerätetoken. Browser-/Clientdaten erzeugen keine manuellen Mitarbeiterbuchungen.
- Zeitkonten, Soll-/Ist-Summen, Korrekturwirksamkeit und Live-Dashboard sind serverseitig bzw. in der Browseransicht angebunden.
- Realer Hardware- bzw. NFC-Geräteerfolg wurde nicht behauptet. Der Emulator-/Hardwaretest ist als Instrumentierung dokumentiert.
- Die Node-Suite enthält Zeiterfassungs-State-, Fingerprint-, Shift-, Secret- und Migrationstests.
- Die live PostgreSQL-Migration, Docker-App, Produktions-Override, TOTP-Sitzung und Lizenzguard wurden lokal verifiziert.

## Ist-Stand der Gesamtarchitektur

Wachtwerk-Pro ist Stand des Repository ein monolithisches Node.js-/Express-Produkt:

| Bereich | Bestand |
|---|---|
| Laufzeit | Node.js 22, Express 5 |
| Datenbank | PostgreSQL 16 |
| PostgreSQL-Treiber | `pg` |
| Frontend | Serverseitig ausgelieferte HTML-Seiten und Vanilla JavaScript |
| Sicherheit | Helmet, HSTS über Caddy, TOTP, scrypt, Datenbank-Sessions, CSRF- und Originprüfungen |
| Betrieb | Docker Compose, Caddy, Caddy On-Demand-TLS |
| Lizenz | Keine Lizenzabhängigkeit; alle Funktionen ohne Lizenzserver nutzbar |
| Mobile | Native Android-Projektstruktur unter `android/`; Debug-APK und JVM-Unittest erfolgreich, reale Hardwareabnahme ausstehend |
| Zeiterfassung | Nicht vorhanden; der Dienstplan zeigt ausdrücklich Plan-Ist-Werte |

Die Produktbeschreibung und Startbefehle stehen in `README.md`, `package.json` und den Docker-Dateien. Die Wachtwerk-Pro-Version ist laut Health-Route `2.2.0`.

## Relevante Repository-Struktur

### Backend

- `server/index.js`
  - Express-Anwendung
  - Health-, TLS-, Authentifizierungs- und Lizenzrouten
  - Datenbankverbindungen
  - Helmet/CSP
  - Session-, TOTP-, CSRF- und Origin-Middleware
  - Lizenz-Feature-Guards
  - Bootstrap, Dienstplan-, Antrag-, Mail- und Archivrouten
  - Migration-/Seed-Sequenz beim Start
- `server/state.js`
  - vollständigen Anwendungszustand aus PostgreSQL lesen
  - State nach Rolle und Object-Scope filtern
  - `PATCH /api/state` mit Versionskontrolle und Transaktionen verarbeiten
  - Mitarbeiter-, Objektleitung- und Full-Scope-Regeln
- `server/totp.js`
  - TOTP-Geheimnis und Codeprüfung
- `server/settings.js`
  - verschlüsselte SMTP-Konfiguration
- `server/mail.js`
  - SMTP und Mailversand

### Datenbank

- `db/schema.sql`
  - Basisschema und additive Spaltenergänzungen
- `db/migrations/002_license_integration.sql`
  - additive Lizenztabellen
- `db/seed-state.json`
  - Test-/Demodaten mit Mitarbeitern, Objekten, Schichten, Benutzern und Abwesenheiten

Die Startlogik führt in `server/index.js` zuerst `db/schema.sql` und danach alle numerisch sortierten SQL-Migrationen aus.

### Frontend

- `public/index.html`
  - Login-/TOTP-Seitenrahmen
- `public/login.js`
  - Login, TOTP-Einrichtung und TOTP-Verifikation
- `server/views/app.html`
  - Hauptanwendung und Navigation
- `public/main-app.js`
  - Frontend-Logik für Dashboard, Dienstplanung, Mitarbeiter, Objekte, Benutzer, Einstellungen, Lizenz und Berichte
- `public/app.css` und `public/styles.css`
  - UI-Stile

Die Navigation enthält bereits folgende Bereiche:

- Überblick
- Dienstplanung
- Mein Dienstplan
- Mitarbeiter
- Kunden & Objekte
- Benutzer & Rechte
- Einstellungen
- Lizenz
- Abwesenheiten
- Berichte

Die Dienstplanansicht berechnet im Browser eine Ist-Stundenanzeige aus geplanten Schichten. `public/main-app.js` kennzeichnet dies ausdrücklich als Plan-Ist und nicht als gestempelte Arbeitszeit.

### Betrieb

- `Dockerfile`
- `docker-compose.yml`
- `docker-compose.prod.yml`
- `Caddyfile`
- `.env.example`
- `.env.production.example`
- `scripts/backup.sh`
- `scripts/restore.sh`
- `scripts/prod-check.sh`
- `docs/PRODUCTION.md`

## Tatsächliches Datenmodell

### Benutzer und Authentifizierung

`users` enthält:

- ID, E-Mail, Name, Rolle
- scrypt-Passworthash
- optionales TOTP-Secret
- TOTP-Aktivierungsstatus
- Benutzerstatus
- verknüpfte `employee_id`
- `site_ids` als JSON-Array
- TOTP-Fehlversuche, Sperrzeit und letzter TOTP-Zeitschritt

`sessions` enthält SID-Hash, Benutzer-ID, CSRF-Token, TOTP-Status und Ablaufdatum.

### Mitarbeiter und Einsatzdaten

`employees` enthält ID, Personalnummer und JSON-Stammdaten.

`customers` enthält Kunden-ID und JSON-Stammdaten.

`sites` enthält Objekt-ID, optional Kunden-ID und JSON-Stammdaten. Objekte dienen als zentrale Object-Scope-Grenze.

`shifts` enthält Objekt-ID, Datum, Start-/Endzeit, optional Mitarbeiter-ID und JSON-Daten. Es ist die bestehende Dienstplanbasis.

`absences` enthält Mitarbeiter-ID, Datum und JSON-Daten.

`requests` enthält Mitarbeiter-ID, Status und JSON-Daten. Die Statusmenge ist auf `offen`, `genehmigt` und `abgelehnt` beschränkt.

`coverages` enthält Benutzer-ID, Objekt-ID und Vertretungszeitraum.

`change_log` und `change_seen` bilden serverseitige Planänderungen und Sichtstatus ab.

### Globale Zustände

`meta` enthält die globale Versionsnummer und Zeitpunkte für Versand bzw. Markierungsverwaltung.

`schedule_versions` speichert Dienstplan-Snapshots je Objekt und Monat.

`settings` enthält nicht-geheime Firmen-/UI-Einstellungen. SMTP-Geheimnisse werden getrennt behandelt.

`server_settings` enthält öffentliche URL und verschlüsselte SMTP-Konfiguration.

### Lizenzdaten

`license_local_state` enthält die stabile Installations-ID.

`license_installations` enthält Lizenz-ID, Installation-ID, Tenant-ID, Key-ID, Artefakt, Status, Entitlements, Ablauf und letzter Verifikationszeitpunkt.

`license_verifications` enthält Prüfzeitpunkt, Quelle, Status, Grund und Entitlements.

Die Lizenzmigration enthält keine `DROP TABLE`, `DROP COLUMN`, `TRUNCATE` oder `DELETE FROM`-Operationen.

## Rollen und Object-Scope

Die Rollen werden sowohl in Serverrouten als auch in `scopeFor()` und `filterStateForUser()` behandelt:

| Rolle | Aktueller Scope |
|---|---|
| `management` | Vollzugriff |
| `admin` | Vollzugriff |
| `dispatcher` | Vollzugriff im vorhandenen Anwendungsmodell |
| `site_lead` | Zugewiesene Objekte, aktive Vertretungen und abgeleitete Mitarbeiter |
| `employee` | Eigene Mitarbeiterdaten, eigene Schichten, Anträge und Abwesenheiten |

Der Mitarbeiter-Scope wird über `employee_id` und der Objektleiter-Scope über `site_ids` plus aktive Vertretungen ermittelt. Das spätere Zeiterfassungsmodul muss dieselben Grenzen als Serverentscheidung verwenden.

## Authentifizierung und Browser-Sicherheit

### Login und TOTP

- Login ist auf 10 Versuche pro 15 Minuten begrenzt.
- Passwortprüfung erfolgt mit scrypt.
- Neue Session wird erst nach Login angelegt.
- Bei aktiviertem TOTP muss zusätzlich `totp_ok=true` in der Session erreicht sein.
- TOTP verwendet Fehlversuchssperre und atomaren Replay-Schutz über `totp_last_counter`.
- Passwortänderungen können bestehende Sessions eines Benutzers löschen.

### Sessions und CSRF

- Browser-Cookie: `ww_sid`
- Datenbank-Speicherung nur des SHA-256-Hashes des SID
- CSRF-Token wird als eigener Sessionwert gespeichert
- Mutationen müssen CSRF-Header und Origin-/Same-Origin-Prüfung erfüllen
- Produktivbetrieb setzt `COOKIE_SECURE=true`

### HTTP-Schutz

- `express-rate-limit`
- Helmet mit CSP
- `X-Powered-By` deaktiviert
- HSTS und zusätzliche Header über Caddy
- JSON-Payload-Limit 512 kB
- Trust-Proxys gesetzt

## Docker, Produktion und Betrieb

Der Compose-Stack enthält:

- PostgreSQL 16 mit persistentem Volume `pgdata`
- Express-App
- Caddy für Profil `public`
- Mailpit für Testprofil `test`
- internes Backend-Netz ohne externen DB-Zugriff

Der Produktions-Override setzt `NODE_ENV=production`, verbietet Testdaten, aktiviert Secure-Cookies, setzt Healthcheck, Read-only-Dateisystem, `no-new-privileges` und reduziert Linux-Capabilities.

Die Caddy-On-Demand-TLS-Entscheidung fragt `GET /api/tls/allow` ab. Zertifikate werden nur für die in der App gespeicherte öffentliche Domain ausgestellt.

## Backup und Restore

`scripts/backup.sh` erstellt `pg_dump --clean --if-exists` als gzip-Backup und löscht lokale Backups älter als 14 Tage.

`scripts/restore.sh` verlangt Bestätigung mit `JA`, verwendet `ON_ERROR_STOP=1` und `--single-transaction`.

Die Zeiterfassung erweitert dieselbe PostgreSQL-Datenbank; dadurch nehmen ihre Tabellen ohne zusätzliche Backupkonfiguration automatisch am SQL-Dump teil. Abnahmekriterium ist ein Restore mit Zeitstempel-, Korrektur- und Sync-Daten auf einer Testinstanz.

## Bestehende Testabdeckung

Das Repository enthält vier Node-Testdateien:

- `test/licensing.test.js`
  - gültige Lizenz
  - Tampering
  - Offline-Grace
  - additive Migration
- `test/totp.test.js`
  - gültiger TOTP-Code
  - fehlerhafte Eingabe
  - Replay-nahe Abdeckung
- `test/settings.test.js`
  - SMTP-TLS-Konfiguration
- `test/state.test.js`
  - Mitarbeiter-Scope
  - Objektleiter-Scope
  - Secret-Strippen

`npm test` führt Node-Tests aus. Es gibt keine Datenbank-Integrationstests mit echter PostgreSQL-Instanz in der Basissuite und keine Android-Testprojekte.

Bestehende Browserberichte und Screenshots dokumentieren nur einen eingeschränkten Lizenz-/Login-Bereich. Der tatsächliche authentifizierte Zeiterfassungsflow ist nicht getestet.

## Verbindliche Master-Spezifikation

Das spätere Modul muss mindestens enthalten:

- eigenes, lizenzpflichtiges Zeiterfassungsmodul
- Geräteverwaltung
- Standard- und sichere NFC-Tags
- Zustandsautomat für Buchungsereignisse
- Offline-Synchronisation
- serverseitige Zuordnung zu Mitarbeiter, Objekt und Dienstplan
- Zeitkorrekturen und Korrekturhistorie
- Auswertungen und Exporte
- Lizenzentitlement `time_tracking`
- Android-App
- Browser-, Rollen-, NFC- und Hardwaretests

Die Master-Spezifikation erweitert damit die bestehende Dienstplanung. Sie darf nicht als Ersatz für das Dienstplanmodell missverstanden werden. Gestempelte Ist-Zeit und geplante Soll-Zeit bleiben separate Datenflüsse.

## Risiko- und Lückenanalyse

### Hohe Risiken

1. Ohne serverautoritative Zustandsmaschine könnten Offline- oder Android-Daten den tatsächlichen Arbeitszeitstatus manipulieren.
2. Ohne Operation-ID und Payload-Fingerprint können Wiederholungen beim Sync Doppelbuchungen erzeugen.
3. Ohne Object-Scope-Prüfung könnten sichere Geräte oder Tagleseereignisse fremde Mitarbeiterdaten offenlegen.
4. Standard-NFC-Tags sind nicht automatisch replay-sicher. Die sichere Variante benötigt eigene Challenge-/Authentifizierungsmechanismen.
5. Eine reine Offline-Anwendung kann Dienstplanänderungen oder Lizenzstatus nicht ohne spätere Serverabgleichung zuverlässig anzeigen.

### Mittlere Risiken

1. Der bestehende State-Patch ist ein umfangreicher JSON-Ersatzpfad. Neue Zeiterfassung sollte nicht über diesen Patch laufen, sondern eigene transaktionale Endpunkte erhalten.
2. Der monolithische `server/index.js` wächst weiter. Für das Modul ist ein kleinerer Router-/Service-Layer sinnvoll.
3. Der Lizenzguard zählt Offline-Prüfungen bei jedem Check mit. Die spätere Implementierung muss Schreibpfade gegen den Entitlement-Status absichern.
4. Die Browseranwendung hat CSP und Same-Origin-Schutz. Neue Android-/Geräteendpunkte benötigen dieselbe serverseitige Autorität.

### Operative Grenzen

- Das bestehende Backup skriptet die Datenbank, aber nicht zusätzliche Android-Dateien oder Tag-Schlüssel; Geräte-/Tag-Konfiguration ist in PostgreSQL zu führen.
- Emulatoren können NFC nicht vollständig ersetzen.
- Physische Hardwaretests benötigen reale Smartphones und reale Tags.
- Eine einzelne Docker-/Browservalidierung beweist keine NFC-Sicherheit.
- Die Produktion umfasst keine Apple-/iOS-Anwendung.

## Hardware- und Emulatorgrenzen

Standard-NFC-Tags sind per Tag-UID oder gespeicherte Tag-Identität prüfbar. Ihre Sicherheitsgrenze liegt in Lesbarkeit, Kopierbarkeit und Manipulierbarkeit des Tags; diese Eigenschaften dürfen nicht als kryptografische Sicherheit dargestellt werden.

Sichere NFC-Tags benötigen protokollierte Hardware-/Softwarefähigkeiten des eingesetzten Produkts. Dieses Repository enthält dafür keine bestehende Chip-, Schlüssel-, HCE- oder Challenge-Auswahl.

Android-Emulatoren können keinen echten NFC-Tagkontakt, keine Antennenqualität und keine physische Tag-Fertigung vollständig abbilden. Für Emulatorläufe sind deshalb separate Fake-/Recorded-NFC-Adapter, Offline-Sync und UI-Tests erforderlich. Physische Geräte- und Tagläufe bleiben Teil der Abnahme.

## Nicht festgelegte spätere Entscheidungspunkte

Die folgende Planung darf diese Punkte nicht mit erfundenen Werten vorbelegen:

- Android-Mindestversion und getestete Gerätegenerationen
- konkrete sichere NFC-Chip-/Tagfamilie
- HCE-/Secure-Element-/Schlüsselspeicherstrategie
- exakte Schichttoleranz- und Überlappungsregeln
- maximale erlaubte Offline-Dauer
- unterstützte Pausen- und Sonderbuchungsarten
- PDF-Exportformat

Diese Punkte müssen in der Implementierungsphase als explizite Entscheidung oder Abnahmeanforderung dokumentiert werden.
