# Offene Punkte und Risiken

Stand: 23.12.2026 · Alle Punkte mit Nachweis.

Priorität: **P0** kritisch (Sicherheitslücke, Datenverlust, Systemausfall) · **P1** hoch · **P2** mittel · **P3** niedrig.

## Behobene Fehler (in dieser Sitzung gefunden und korrigiert)

| Priorität | Problem | Auswirkung vorher | Nachweis der Korrektur |
|---|---|---|---|
| **P1** | Server stürzte bei Datenbankunterbrechung komplett ab (Pool ohne `error`-Handler) | Jeder Datenbank-Neustart hätte den Dienst beendet | `scripts/db-interruption-test.js`: 10/10, Prozess lebt weiter, Health 503, Erholung nach Wiederherstellung |
| **P1** | Speichern antwortete mit HTTP 500 | Schichten zuweisen/löschen unmöglich | Ursache im Serverlog nachgewiesen (Parameter ohne Platzhalter, abgebrochene Transaktion); `tests/browser/scheduling.test.js` 5/5 |
| **P2** | Release-Build verlangte die Signatur auch bei Debug/Unit-Tests | CI rot ohne Produktionsschlüssel | Nur echte Release-Builds verlangen sie; Debug baut ohne Schlüssel, Release bricht mit klarer Meldung ab |
| **P2** | CI-Browser-Job ohne Testdaten (Terminal, Ausweis) und doppelte Test-E-Mail | CI rot | Fixtures ergänzt; Browser-Job in der CI grün |
| **P3** | PATCH `/api/state` ohne `state`-Feld wird mit 200 angenommen statt abgelehnt | Irreführende Erfolgsmeldung bei leerem Update | noch nicht behoben (siehe unten) |

## Nicht behobene Punkte

### ~~P3 – PATCH `/api/state` ohne Nutzdaten meldet Erfolg~~ (behoben)
- **Korrektur:** Der Endpunkt gibt jetzt 400 zurück („Keine Änderungen übermittelt"), statt mit 200 einen stillen Erfolg zu melden.

### P2 – Dienstplanung: DP-003/DP-004 nur über die App-API geprüft
- **Auswirkung:** Der Klickpfad im Browser für Zuweisen/Löschen ist nicht durchgängig getestet – die Funktion selbst ist es.
- **Nachweis:** `tests/browser/scheduling.test.js` (API-Aufbau, UI-Prüfung).
- **Maßnahme:** Stabile Selektoren für die Schicht-Aktionen ergänzen und den Klickpfad testen.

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
