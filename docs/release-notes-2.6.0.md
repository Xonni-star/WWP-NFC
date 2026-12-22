# Wachtwerk Pro 2.6.0 – Web / Android-Terminal 1.4.0

## Terminal
- **Verwaltung direkt am Terminal** nach Admin-Ausweis + PIN: eigene Ansicht mit Geräten und Ausweisen als Karten, Status in Klartext, Mitarbeiternamen statt IDs, Sperren/Freigeben und Mitarbeiter-Zuordnung.
- **Admin-Ausweis**: im System als Admin markierbar, mit eigener PIN (als Hash gespeichert, Karte nach 5 Fehlversuchen gesperrt). Nur ein Administrator darf Admin-Ausweise vergeben.
- **Pause in zwei Knöpfen**: „Pause gehen" und „Aus Pause kommen" – mehrzeilig beschriftet, nichts mehr abgeschnitten.
- **Klare Rückmeldung** statt verwirrender Ablehnung, wenn eine Buchungsart nicht zum Zustand passt (z. B. „Sie sind bereits eingebucht – möglich ist: Pause beginnen oder Gehen.").
- Der Admin-Ausweis bucht weiterhin normal; die PIN-Abfrage erscheint nur, wenn keine Buchungsart gewählt ist.

## Webverwaltung
- Ausweise am Terminal einem Mitarbeiter zuordnen; Admin-Ausweis, PIN und Admin-Konto in der Webansicht pflegen.
- Qualifikationskatalog pflegbar: anlegen in Kartei und Einstellungen, entfernen in den Einstellungen.
- Krankheitstage je Jahr in der Mitarbeiterkartei.

## Qualitätsnachweis
- Backend-Tests: 250 von 250 bestanden.
- CI-Prüfskript (Migrationen, Dokumentation): erfolgreich.
- Android: Unit-Tests, Debug- und Release-Build erfolgreich; Release-APK signiert und mit `apksigner` geprüft.

## Hinweise
- Die angehängte Debug-APK ist installierbar und für Tests gedacht; die signierte Release-APK liegt daneben.
- Terminal installieren, ohne die App vorher zu deinstallieren – sonst geht die Geräteidentität verloren.
- Vollständige Änderungen: `docs/CHANGELOG.md`.
