# Wachtwerk Pro 2.5.0 – Web / Android-Terminal 1.3.0

## Zeiterfassung
- Einbuchen an einem neuen Schichttag wieder möglich: Nach einem abgeschlossenen Dienst war jede weitere Buchung dauerhaft gesperrt. Die Regel gilt jetzt einheitlich am Terminal, beim Nachbuchen und in der Web-Buchung.
- Automatisches Ausbuchen nach zu langer Pause, einstellbar in der Zeiterfassung (Standard 30 Minuten, 0 = aus).
- Buchungen erscheinen mit der gebuchten Zeit statt der Aufnahmezeit.
- NFC-Ausweis: Bezeichnung lässt sich im Zuweisungsdialog pflegen.

## Mitarbeiter
- Ausscheiden eintragen (Status und Austrittsdatum); ausgeschiedene Mitarbeiter verschwinden aus Dienst-Auswahl, Stammdiensten und Monatsmatrix.
- Austrittsdatum wirkt ab dem Folgemonat, auch bei Status „Aktiv".
- Krankheitstage je Jahr direkt in der Kartei (z. B. 2026 = 10 Tage).
- Qualifikationskatalog pflegbar: anlegen in Kartei und Einstellungen, entfernen in den Einstellungen.
- Kartei breiter und übersichtlicher.

## Dienstplanung
- Frei-, Wunschfrei- und Krankheitstage werden unterschieden (F/W/K/U).
- Datumsspalten breiter für Druck und PDF.
- Januar-Dienstplan 2027 vollständig importiert (253 Schichten, 19 Personen, RD bei der Feuerwehr).

## Behoben
- Nachtschichten wurden einen Tag zu früh zugeordnet – Buchungen ab 18:00 wurden abgelehnt.
- Monatsmatrix brach bei unvollständigen Schichtdaten ab.
- Abwesenheits-Einträge ohne vollständiges Datenfeld blockierten das Speichern der Kartei.

## Qualitätsnachweis
- Backend-Tests: 239 von 239 bestanden.
- CI-Prüfskript (Migrationen, Dokumentation): erfolgreich.
- Android: Unit-Tests, Debug- und Release-Build erfolgreich; Release-APK signiert und mit `apksigner` geprüft.

## Hinweise
- Die angehängte APK ist der Debug-Build (installierbar, mit Debug-Schlüssel signiert).
- Terminal installieren, ohne die App vorher zu deinstallieren – sonst geht die Geräteidentität verloren.
- Vollständige Änderungen: `docs/CHANGELOG.md`.
