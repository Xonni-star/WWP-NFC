# Wachtwerk Pro 2.4.0 – Web / Android-Terminal 1.2.8

## Terminal
- Dauerhaft im Hintergrund aktiv: Vordergrunddienst mit sichtbarer Benachrichtigung, Bildschirm bleibt an, Ausnahme vom Akku-Sparmodus – Android friert das Terminal nicht mehr ein.
- Eigene Tageszeiten nach jeder Buchung: Kommen, Pause und Gehen werden angezeigt und nach 5 Sekunden automatisch ausgeblendet. Die Zeiten kommen vom Server, nicht von der Handy-Uhr.
- Buchung wird vor dem Absenden bestätigt („Ja, buchen" / „Abbrechen") – ein versehentlicher Scan bucht nichts mehr.
- Scan-Sperre: nur eine Buchung gleichzeitig, 3 Sekunden Mindestabstand, Zeitlimit für hängende Netzaufrufe.

## Zeiterfassung
- Nachtschichten werden am richtigen Kalendertag zugeordnet. Vorher wurde das Datum aus der Datenbank als UTC gelesen und lag einen Tag zu früh – Buchungen ab 18:00 wurden abgelehnt.
- Buchungen in der Mitarbeiterkartei korrigieren und löschen (Pflicht-Grund, Audit-Log mit Akteur und Datensatz); Ereignislisten zeigen die gebuchte Zeit statt der Aufnahmezeit.

## Behoben
- Akustische Pausen-Erinnerung nach 30 Minuten offener Pause am Terminal.
- Mitarbeiterkartei breiter und übersichtlicher.

## Qualitätsnachweis
- Backend-Tests: 198 von 198 bestanden.
- CI-Prüfskript (Migrationen, Dokumentation): erfolgreich.
- Android: Unit-Tests, Debug- und Release-Build erfolgreich.

## Hinweise
- Die angehängte APK ist der Debug-Build (installierbar, mit Debug-Schlüssel signiert) für Tests. Für eine Verteilung im Store muss der Release-Build mit dem Produktionssignaturschlüssel signiert werden.
- Terminal installieren, ohne die App vorher zu deinstallieren – sonst geht die Geräteidentität verloren.
- Vollständige Änderungen: `docs/CHANGELOG.md`.
