# Browser-Testbericht

> **Hinweis (23.12.2026):** Dieser Bericht ist der Stand vom 20.12.2026.
> Aktueller Stand: `docs/WEB_FUNCTIONAL_TEST_REPORT.md` und
> `docs/FINAL_PRODUCTION_READINESS_REPORT.md` (Browser-Suite zuletzt 144/144).

Datum der Prüfung: 20. Dezember 2026
Commit: Stand `main` = `d2a7089` plus die Änderungen dieser Sitzung (Tests unter `tests/browser/`)

## Testumgebung

| Punkt | Wert |
|---|---|
| Testinstanz | `http://127.0.0.1:8099` (separater Prozess, eigene Datenbank `wachtwerk_browsertest`) |
| Daten | **synthetische Demo-Daten** aus `db/seed-state.json` (6 fiktive Mitarbeiter, 3 Objekte, Domain `@nordwacht.example`) – keine echten Personaldaten |
| Browser | Chromium (lokal installiert, gesteuert über `playwright-core` 1.66.1) |
| Testkonten | `admin@wwp-test.local` (Admin), `m.yilmaz@nordwacht.example` (Mitarbeiter), `l.hoffmann@nordwacht.example` (Objektleitung), `anna.krueger@nordwacht.example` (Disposition) |
| Auflösungen | 1920×1080, 1600×900, 1366×768, 1024×768, 768×1024, 390×844 |
| Ausführung | `LD_LIBRARY_PATH=<chromium> node tests/browser/run-all.js` |
| Voraussetzungen | Testinstanz mit `FS_ENV=.config/wachtwerk/browsertest.env` gestartet; die Tests lesen das TOTP-Secret ausschließlich aus der **Testdatenbank** |

Die Tests verändern ausschließlich Testdaten. Die Testdatenbank lässt sich jederzeit
neu aus dem Seed erzeugen.

## Getestete Bereiche

| Bereich | Testdatei |
|---|---|
| Anmeldung, Abmeldung, Sitzungsschutz | `tests/browser/login.test.js` |
| Navigation und alle Hauptansichten | `tests/browser/navigation.test.js` |
| Rollen und Berechtigungen | `tests/browser/roles.test.js` |
| Responsive Darstellung | `tests/browser/responsive.test.js` |

## Ergebnisse

Stand des letzten vollständigen Laufs: **30/30 bestanden**.

| Bereich | Ergebnis |
|---|---|
| Anmeldeseite vollständig angezeigt | BESTANDEN |
| Geschützte Seite ohne Anmeldung leitet zur Anmeldung | BESTANDEN |
| API ohne Anmeldung wird abgewiesen (401) | BESTANDEN |
| Falsche Zugangsdaten werden abgelehnt | BESTANDEN |
| Anmeldung als Administrator | BESTANDEN |
| API mit Anmeldung erreichbar | BESTANDEN |
| Abmeldung beendet die Sitzung | BESTANDEN |
| Alle 9 Ansichten laden vollständig | BESTANDEN |
| Keine JavaScript-Fehler während der Navigation | BESTANDEN |
| Mobile Navigation (Hamburger) | BESTANDEN |
| Mitarbeiter sieht keine Verwaltungsmenüs | BESTANDEN |
| Mitarbeiter erhält auf Verwaltungs-API 403 | BESTANDEN |
| Mitarbeiter kann keine fremde Zeitbuchung erstellen | BESTANDEN |
| Objektleitung sieht Verwaltungsmenüs | BESTANDEN |
| Objektleitung kann keine Benutzer verwalten (403) | BESTANDEN |
| Responsive 1920×1080 / 1600×900 / 1366×768 / 1024×768 / 768×1024 / 390×844 (je ohne horizontalen Überlauf) | BESTANDEN |

Nicht testbare Funktionen: NFC-Hardwarebuchungen, Gerätefreigabe mit echtem Terminal,
PDF-Druckdialog – diese laufen über Android-Terminal bzw. Hardware und sind im
Browser nicht simulierbar.

## Während der Tests gefundene und behobene Testfehler

- Das Login-Helper scheiterte an der TOTP-Pflicht und am Replay-Schutz: jetzt
  automatische Einrichtung (erster Login) bzw. Secret aus der Testdatenbank und
  Verwendung des nächsten 30-Sekunden-Fensters.
- Ein Ansichtswechsel ohne vorherige Abmeldung war nicht möglich: der Helper
  meldet jetzt zuerst ab.
- Für „Zeiterfassung“ existieren zwei Menüeinträge (Mitarbeiter-/Verwaltungsvariante):
  geklickt wird der sichtbare.
- Die Rollenprüfung für Mitarbeiter fragte zu früh ab: jetzt wartet sie auf
  `body.role-employee`.
- Die erwartete Navigation bei 1024 px war falsch: der Hamburger erscheint laut
  CSS erst unter 780 px – der Test bildet jetzt das tatsächliche Verhalten ab.

Anwendungsfehler wurden in diesem Lauf nicht gefunden; die genannten Punkte
betrafen ausschließlich die Test-Skripte selbst.

## Screenshots

Alle Bilder stammen aus der laufenden Anwendung und liegen unter
`docs/screenshots/` (Index: `docs/screenshots/SCREENSHOT-INDEX.md`).

## Offene Punkte

- Firefox und WebKit wurden nicht getestet (nur Chromium verfügbar).
- Die Tests decken Navigation, Anmeldung, Rollen und Responsive ab; Formular-
  E2E-Tests für alle Dialoge (Daten anlegen/ändern/löschen) wären der nächste Ausbauschritt.
- Es gibt einen bekannten Optik-Hinweis: auf Smartphone-Breite werden einige
  Emoji-Symbole als leere Kästchen dargestellt (Font-Glyphen des Testbrowsers,
  kein Layoutfehler der Anwendung).
