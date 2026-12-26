# Offene Punkte und Risiken

Stand: 25.12.2026 (aktualisiert; ursprünglich 23.12.2026) · Commit `33c07b`
(Docker-Integration/CI-Job, Parent-Commit; davor `ee1e80a`, Code `82786c3`).
Alle Punkte mit Nachweis; nicht Nachgewiesenes ist ausdrücklich offen. Eine
aktuelle Produktionsfreigabe wird durch diese Datei nicht behauptet.

## Stand 26.12.2026 (Qualitaetsrunde nach Gesamtaudit)

Bearbeitet auf Branch `fix/qualitaet-2026-12-26` (Basis `e10865b`, Merge von PR #6).
Umgesetzt und mit Tests belegt (Details in `docs/WWP-CHANGELOG-FIXES.md` und
`docs/FEHLERBEHEBUNG-GESAMTBERICHT.md`): TOTP-Replay-Integrationstests + atomarer
Fehlversuchszahler; `android/README.md` auf den tatsaechlichen ECDSA/Keystore-Stand;
Offsite-Sicherung (verschluesselt, S3-kompatibel, Status „nicht konfiguriert“ ohne
Konfiguration, Verifikation per Ruecklesen); Migration 017 (veraltete offene
Freigaben). Weiterhin offen und hiernach unveraendert gueltig: Mailpit-SMTP-Test,
Button-Inventur 52/52 fachlich, OWASP-ZAP-Lauf, Lasttest > 25 Sitzungen, 72-h-Hardware-
und Geraete-Update-Test, vollstaendiger Docker-Wachbuch-Restore-E2E, Dienstplanung
DP-003/DP-004 (CI-Nachweis, kein lokaler Voll-Lauf). Keine Produktionsfreigabe.

Priorität: **P0** kritisch (Sicherheitslücke, Datenverlust, Systemausfall) · **P1** hoch · **P2** mittel · **P3** niedrig.

## Behobene Fehler (in dieser Sitzung gefunden und korrigiert)

| Priorität | Problem | Auswirkung vorher | Nachweis der Korrektur |
|---|---|---|---|
| **P1** | Server stürzte bei Datenbankunterbrechung komplett ab (Pool ohne `error`-Handler) | Jeder Datenbank-Neustart hätte den Dienst beendet | `scripts/db-interruption-test.js`: 10/10, Prozess lebt weiter, Health 503, Erholung nach Wiederherstellung |
| **P1** | Speichern antwortete mit HTTP 500 | Schichten zuweisen/löschen unmöglich | Ursache im Serverlog nachgewiesen (Parameter ohne Platzhalter, abgebrochene Transaktion); `tests/browser/scheduling.test.js` 5/5 |
| **P2** | Release-Build verlangte die Signatur auch bei Debug/Unit-Tests | CI rot ohne Produktionsschlüssel | Nur echte Release-Builds verlangen sie; Debug baut ohne Schlüssel, Release bricht mit klarer Meldung ab |
| **P2** | CI-Browser-Job ohne Testdaten (Terminal, Ausweis) und doppelte Test-E-Mail | CI rot | Fixtures ergänzt; Browser-Job in der CI grün |
| **P3** | PATCH `/api/state` ohne `state`-Feld wird mit 200 angenommen statt abgelehnt | Irreführende Erfolgsmeldung bei leerem Update | behoben (siehe unten; 400 statt 200) |

## Nicht behobene Punkte

### ~~P3 – PATCH `/api/state` ohne Nutzdaten meldet Erfolg~~ (behoben)
- **Korrektur:** Der Endpunkt gibt jetzt 400 zurück („Keine Änderungen übermittelt"), statt mit 200 einen stillen Erfolg zu melden.

### P2 – Dienstplanung: DP-003/DP-004 Klickpfad (lokal beobachtet, CI grün)
- **Auswirkung:** Der Klickpfad im Browser für Zuweisen/Löschen ist nur teilweise dicht; lokal tritt bei DP-003 ein `null.id`-Fehler auf, während die API-Funktion grün ist.
- **Nachweis:** `tests/browser/scheduling.test.js` (API-Aufbau, UI-Prüfung); CI-Browser 224/224 (Lauf `51789700609`, Code `82786c3`). Lokaler Voll-Lauf 218/224 mit 6 Zustandsfehlern (AB-001–004, DP-003, NG-006); der CI-Lauf ist grün, der lokale Lauf nicht vollständig.
- **Maßnahme:** Stabile Selektoren/Klickpfad weiter beobachten; nach Änderungen CI 224/224 und lokalen Lauf erneut prüfen. Kein stiller Skip; der CI-Nachweis deckt den Test ab.

### P2 – E-Mail-Versand nicht gegen Mailpit getestet
- **Auswirkung:** Ob eine Mail wirklich zugestellt wird, ist nicht belegt; geprüft sind nur die Fehlerbehandlung ohne SMTP und die Abweisung ungültiger Adressen.
- **Nachweis:** `tests/browser/settings.test.js` (EI-005, EI-005b).
- **Maßnahme:** Mailpit in der CI starten und den Versand prüfen.

### P2 – Button-Inventur: 24 von 52 Aktionen fachlich bewertet
- **Stand:** Jede sichtbare Aktion wird in frischem Zustand ausgelöst (52 Aktionen, 61 Prüfungen, keine JS-Fehler). Bei 24 Aktionen wird die **fachliche Wirkung** geprüft (erwarteter Dialoginhalt), die übrigen 28 nur auf Fehler – das steht ausdrücklich in `docs/button-inventory.json` (`evaluatedEffect` / `clickedOnly`).
- **`disable-time-device`** erscheint in der Inventur als „nicht erreichbar", weil der Knopf nur bei einem *aktiven* Gerät gerendert wird. Gesondert geprüft und BESTANDEN: Knopf erscheint, Sicherheitsabfrage „Gerät dauerhaft widerrufen? Dieser Schritt kann nicht rückgängig gemacht werden." erscheint, Abbruch lässt das Gerät aktiv.
- **Exporte geprüft (23.12.):** `tests/browser/exports.test.js` 4/4 – die erzeugten Dateien selbst werden kontrolliert (CSV mit Kopfzeile und Daten der Testinstanz, PDF gueltig mit %%EOF, Dienstplan-Export mit Schichten).
- **Maßnahme:** weitere Aktionen mit Erwartung versehen.

### P3 – pg_dump-Binary nicht testbar (Restore-Kette geprüft)
- **Stand:** `scripts/backup-restore-test.js` 29/29 (logischer Restore) und `scripts/sql-dump-restore-test.js` 5/5 (SQL-Dump gzip → Transaktion, alle 27 Tabellen identisch, beschädigter Dump bricht ohne halben Restore ab).
- **Einschränkung:** Das `pg_dump`-Binary selbst ist auf diesem Rechner nicht verfügbar (kein apt-Paket, kein Docker, keine npm/pip-Alternative), deshalb ist das binaere pg_dump-Format nicht geprüft.
- **Maßnahme:** Auf einem System mit PostgreSQL-Werkzeugen einmal `backup.sh` → `restore.sh` in eine Wegwerf-Datenbank ausführen.

### P3 – Rollback geprüft, Android-Update-Kette nicht
- **Stand:** `scripts/rollback-test.js` 6/6 – ein absichtlich scheiterndes Update wird zurückgerollt, der alte Stand bleibt unverändert, das Backup stellt die Daten wieder her.
- **Offen:** Die Update-Kette der Android-App (Version JSON → Download → Prüfsumme → Installer) ist auf dem Gerät nur bis zum Installer-Dialog nachgewiesen; ein vollständiger Update-Lauf über die Infrastruktur fehlt.

### P3 – Lasttest auf diesem Rechner begrenzt
- **Stand:** `scripts/load-test.js` 7/7 – 25 gleichzeitige Sitzungen, 100 parallele Lesezugriffe (p95 584 ms), 10 gleichzeitige Schreibzugriffe ohne Serverfehler und ohne Schreibverlust, Mischlast stabil. `scripts/stability-test.js` 14/14.
- **Einschränkung:** Kein Test mit hunderten echten Benutzern auf Produktionshardware.
- **Maßnahme:** Lasttest mit mehreren hundert gleichzeitigen Sitzungen vor dem echten Einsatz.

### P3 – Kein automatisierter Schwachstellen-Scanner
- **Auswirkung:** Die Sicherheitsprüfung ist gezielt und nachvollziehbar, aber eine eigene Stichprobe (24/24) – kein ZAP-/OWASP-Lauf.
- **Maßnahme:** OWASP ZAP einmal gegen die Testinstanz laufen lassen.

### ~~P3 – XSS nur strukturell nachgewiesen~~ (behoben)
- **Nachweis:** `tests/browser/xss.test.js` 2/2 – Nutzlast in einem Datensatz gespeichert, in Liste und Dialog nur als Text angezeigt, nie ausgeführt (kein Dialog, kein Skriptelement).

### ~~P3 – Gesperrtes Gerät beim NFC-Lesen nicht live getestet~~ (vollständig live nachgestellt)
- **Live-Nachweis (Samsung SM-S901B, Testgerät):**
  1. Gerät über die Verwaltung gesperrt → Terminal nach Neustart: **„Gerät: gesperrt"**, Objekt ausgeblendet.
  2. Ausweis am Leser vorgehalten → Terminal zeigte **„Buchung nicht möglich – Gerät ist noch nicht freigeschaltet – Dieses Gerät wurde gesperrt."** Die Buchung wurde also wirklich abgelehnt.
  3. Gerät sofort wieder freigegeben → **„Gerät: aktiv"**, Datenbank-Status `active`.
- Ergänzt durch `test/blocked-device-bookings.test.js` (5/5) auf der Serverseite (403 `device_blocked` / `device_revoked`).

### P3 – Docker/Container-Integration (neuer Commit `33c07b`, CI-Lauf läuft)
- **Stand:** `docs/DOCKER-INTEGRATION.md` mit Manual-Ablauf, isolierter
  `docker-compose.docker-test.yml`, `scripts/docker-integration-test.sh` und
  `tests/docker/docker-flow.cjs` in `33c07b`; der CI-Job
  „Docker-Compose-Integration (Neustart/Persistenz/Restore)“ ist Teil des
  Laufs `51799206898` (9 Jobs). Dieser Lauf hat den Docker-Job fehlgeschlagen
  (Healthcheck, Exit 1); Gesamtlauf nicht grün, Reparatur/neuer Lauf offen.
  Lokal ist kein Daemon-/Rechtezugriff vorhanden. Ein grüner Lauf wird
  nicht behauptet.
- **Offen:** echter Stack-Lauf mit Neustart/Persistenz/Restore, Advisory
  Lock, Fehlerfälle und Prüfsummen/Dateianzahl; 72-Stunden-Hardwaretest
  separat ausstehend.

### P2/P3 – Android-Offline/Instrumentation (parallel umgesetzt, nicht ausgeführt)
- **Stand:** `SyncBatchProcessorRegressionTest` und
  `SyncOfflineIntegrationTest` sind im Working Tree/parallel umgesetzt, aber
  nicht in `33c07b`/CI enthalten. Der Commit-Stand hat 26/26 JVM-Tests; der
  Release-Build läuft in der CI grün. Der neue Arbeitsstand hat 42/42
  JVM-Tests (16 neue Regressionstests); die Offline-Regression ist lokal
  grün (16/16), die Instrumentation ist kompiliert, aber nicht ausgeführt
  (Gerät offline).
- **Offen:** Instrumentation/Emulator/`OfflineQueueStressTest`, die neue
  Offline-Regression, 72-Stunden-Hardwaretest und signierter Release lokal
  (Release-CI grün).

### P3 – P6-Checkliste, Penetrationstest, Feldtest, Produktionsfreigabe
- **Offen:** vollständiger P6-Sicherheitscheckliste mit reproduzierbarem Test
  pro Befund, externer Penetrationstest, kontrollierter Feldtest mit echten
  Daten und eine aktuelle Produktionsfreigabe. Kein externer Pentest und kein
  Feldtest werden behauptet; der CI-Lauf allein ist kein solcher Nachweis.
