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

### P3 – PATCH `/api/state` ohne Nutzdaten meldet Erfolg
- **Auswirkung:** Ein Aufruf ohne `state` erhöht die Version, ändert aber nichts. Kein Datenverlust, aber eine irreführende Antwort.
- **Nachweis:** `scripts/stability-test.js` (Vorfall beim Aufbau des Tests).
- **Maßnahme:** Validierung ergänzen (`state` muss ein Objekt sein), dann 400 zurückgeben.

### P2 – Dienstplanung: DP-003/DP-004 nur über die App-API geprüft
- **Auswirkung:** Der Klickpfad im Browser für Zuweisen/Löschen ist nicht durchgängig getestet – die Funktion selbst ist es.
- **Nachweis:** `tests/browser/scheduling.test.js` (API-Aufbau, UI-Prüfung).
- **Maßnahme:** Stabile Selektoren für die Schicht-Aktionen ergänzen und den Klickpfad testen.

### P2 – E-Mail-Versand nicht gegen Mailpit getestet
- **Auswirkung:** Ob eine Mail wirklich zugestellt wird, ist nicht belegt; geprüft sind nur die Fehlerbehandlung ohne SMTP und die Abweisung ungültiger Adressen.
- **Nachweis:** `tests/browser/settings.test.js` (EI-005, EI-005b).
- **Maßnahme:** Mailpit in der CI starten und den Versand prüfen.

### P2 – Button-Inventur nicht vollständig
- **Auswirkung:** 83 Aktionen im Code; viele sind durch Testgruppen abgedeckt, nicht jede einzeln.
- **Nachweis:** Inventur aus `public/main-app.js`.
- **Maßnahme:** Automatische Inventur: jede Aktion muss in mindestens einem Test vorkommen.

### P2 – Backup/Restore nur logisch getestet
- **Auswirkung:** `scripts/backup.sh`/`restore.sh` (binärer pg_dump-Restore) sind nicht ausgeführt – auf diesem Rechner gab es kein `pg_dump` und keinen Docker-Zugriff.
- **Nachweis:** `scripts/backup-restore-test.js`: 29/29 (logischer Daten-Restore).
- **Maßnahme:** Auf einem System mit PostgreSQL-Werkzeugen einmal `backup.sh` → `restore.sh` in eine Wegwerf-Datenbank ausführen.

### P2 – Rollback und Android-Update-Kette nicht geprüft
- **Auswirkung:** Ob ein fehlgeschlagenes Update zurückgerollt werden kann, ist nicht nachgewiesen.
- **Maßnahme:** Rollback-Anleitung schreiben und einmal durchspielen.

### P3 – Resilienz gegen echte Last begrenzt geprüft
- **Auswirkung:** 100 parallele Zugriffe wurden getestet (p95 ca. 560 ms), nicht hunderte echte Benutzer.
- **Nachweis:** `scripts/stability-test.js` 14/14.
- **Maßnahme:** Lasttest mit mehreren hundert gleichzeitigen Sitzungen vor dem echten Einsatz.

### P3 – Kein automatisierter Schwachstellen-Scanner
- **Auswirkung:** Die Sicherheitsprüfung ist gezielt und nachvollziehbar, aber eine eigene Stichprobe (24/24) – kein ZAP-/OWASP-Lauf.
- **Maßnahme:** OWASP ZAP einmal gegen die Testinstanz laufen lassen.

### P3 – XSS nur strukturell nachgewiesen
- **Auswirkung:** Maskierungsfunktion vorhanden und an 283 Stellen genutzt; ob eine Nutzlast im Browser wirklich nicht ausgeführt wird, ist nicht im Browser getestet.
- **Maßnahme:** Nutzlast in einem Datensatz speichern und im Browser prüfen, dass sie als Text erscheint.

### P3 – Hardwaretests nicht vollständig
- **Auswirkung:** Samsung-Terminal ausführlich getestet (Buchungen, Offline, Update-Dialog); ein real gesperrtes Gerät beim NFC-Lesen wurde nicht live nachgestellt – der Schutz ist über die Geräteauthentifizierung abgedeckt (gesperrtes Gerät → 403).
- **Maßnahme:** Auf einem Testgerät einmal sperren und NFC-Lesen versuchen.
