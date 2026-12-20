# Wachtwerk Pro 2.3.0 – Web / Android-Terminal 1.2.0

## Android-Terminal 1.2.1–1.2.3 – Nachlauf zu 2.3.0

- Akustische Pausen-Erinnerung: ab 30 Minuten offener Pause zwei Alarmtöne
  (`STREAM_ALARM`) plus Statushinweis; Wiederholung max. 1×/Minute. Ab
  8 Stunden „vergessen“, ohne endlose Alarmierung.
- Terminal-Status im Vordergrund alle 60 Sekunden abfragen; Pausendauer
  servergestempelt. Terminal 1.2.3.

## Neu
- Persönliche Zeiterfassungs-Auswertung je Mitarbeiter (Kommen/Gehen, Pausen, geleistete und geplante Stunden, Saldo) inklusive druckbarem Stundenzettel.
- Manuelle Nachbuchung durch Objektleitung und Verwaltung mit Pflicht-Grund und Objektauswahl; Grund und Akteur bleiben im System, nicht auf dem Stundenzettel.
- NFC-Ausweise lassen sich in der Verwaltung sperren, entsperren und löschen.
- Automatische Aktualisierung der Weboberfläche (ohne manuelles Neuladen).
- Objektleitung/Verwaltung: Kunden und Objekte löschen.

## Sicherheit
- Serverseitige Key-Attestation mit korrekter ASN.1-Auswertung (mehrbyteige Tags, ENUMERATED/BOOLEAN), Kettenprüfung bis zu den gepinnten Google-Roots – an einer echten Samsung-Kette verifiziert.
- Doppelbuchungen durch wiederholte NFC-Scans werden serverseitig verhindert.
- Offline-Warteschlange: Reihenfolge per Sequenznummer, Ablehnungen bleiben nachvollziehbar, Widerruf wird nicht als Offline-Buchung akzeptiert.
- Terminalbuchungen nur nach ausdrücklicher Auswahl (Kommen/Gehen/Pause).

## Behoben
- Stammdaten ließen sich nicht speichern, sobald Terminal- oder Ausweis-Daten existierten.
- Formulare im Verwaltungsdialog wurden per GET abgeschickt und nicht gespeichert.
- Kunden ohne Objekt verschwanden aus der Kundenliste.
- PDF-Export der Zeiterfassung (Objektname) und Druck-Layout des Dienstplans (A4 quer, kompakt).

## Qualitätsnachweis
- Backend-Tests: 169 von 169 bestanden (Node 22 und Node 26).
- CI: alle vier Jobs grün (Backend, Dokumentation, Android-Tests/Debug-Build, Android-Release-Build).

## Hinweise
- Die angehängte APK ist der Debug-Build (installierbar, mit Debug-Schlüssel signiert) für Tests. Für eine Verteilung im Store muss der Release-Build mit dem Produktionssignaturschlüssel signiert werden.
- Vollständige Änderungen: `docs/CHANGELOG.md`.
