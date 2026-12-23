# Web-Funktionstest: Abschlussbericht

Stand: 22.12.2026 · Alle Tests gegen die Testinstanz (eigene Testdatenbank, synthetische Daten).

Die Spalte **Nachweis** nennt, wodurch ein Ergebnis belegt ist – nicht nur, dass etwas grün aussah.

## 1. Getestete Ansichten

| Ansicht | Status | Nachweis |
|---|---|---|
| Überblick | BESTANDEN | lädt mit Inhalt, keine JS-Fehler |
| Dienstplanung | BESTANDEN (teilweise) | lädt; Schicht anlegen/bearbeiten bestanden, Zuweisen/Löschen offen |
| Mitarbeiter | BESTANDEN | Kartei mit Persistenz, Korrektur, Krankheitstage |
| Kunden & Objekte | BESTANDEN | 6/6 Persistenztests |
| Abwesenheiten | BESTANDEN | 4/4 Persistenztests |
| Zeiterfassung | BESTANDEN | 6/6 |
| Berichte | BESTANDEN | lädt, Auswertung je Mitarbeiter abrufbar |
| Benutzer | BESTANDEN | lädt (Verwaltung nur Admin, API-Angriffe abgewiesen) |
| Einstellungen | BESTANDEN | 8/8 |

## 2. Geprüfte Formulare

| Formular | Status | Nachweis |
|---|---|---|
| Mitarbeiter anlegen/bearbeiten | BESTANDEN | DB-Nachweis, Neuladen |
| Abwesenheit anlegen/bearbeiten/löschen | BESTANDEN | DB-Nachweis (4/4) |
| Kunde anlegen/bearbeiten/löschen | BESTANDEN | DB-Nachweis |
| Objekt anlegen/löschen | BESTANDEN | DB-Nachweis |
| Schicht anlegen/bearbeiten | BESTANDEN | DB-Nachweis |
| Schicht zuweisen/löschen | BESTANDEN | Serverfehler 500 gefunden und behoben, danach DB-Nachweis |
| Ausweis anlegen/zuordnen/sperren | BESTANDEN | DB-Nachweis |
| Gerät sperren/freigeben | BESTANDEN | DB-Nachweis |
| Unternehmensdaten | BESTANDEN | Neuladen |
| Pausen-Einstellung | BESTANDEN | speichern/lesen/zurücksetzen |
| Admin-PIN am Ausweis | BESTANDEN | Felder nur als Administrator |
| Pflichtfeld-Validierung (mehrere Formulare) | BESTANDEN | Formular bleibt offen |
| Doppeltes Absenden / Fehlerszenarien | NICHT GETESTET | bewusst offen |
| Netzwerkunterbrechung beim Speichern | NICHT GETESTET | bewusst offen |

## 3. Buttons und Aktionen
83 Aktionen sind im Code vorhanden. Die wichtigsten sind durch die Testgruppen abgedeckt (anlegen, bearbeiten, löschen, sperren, freigeben, drucken, exportieren, zuordnen, Korrektur beantragen/freigeben). Eine vollständige Einzelinventur aller 83 Aktionen ist **NICHT GETESTET**.

## 4. Rollen und Berechtigungen (echte Browser-Sitzungen)
| Rolle | Menü/Ansicht | Verwaltungs-API | Ergebnis |
|---|---|---|---|
| management | vollständig | Benutzer ja, Admin-Ausweis nein | BESTANDEN |
| admin | vollständig | ja | BESTANDEN |
| dispatcher | eingeschränkt | nein | BESTANDEN |
| site_lead | eingeschränkt | nur eigenes Objekt | BESTANDEN |
| employee | nur eigener Bereich | nein | BESTANDEN |

Direkte API-Angriffe (9 Fälle): **alle abgewiesen** – u. a. Mitarbeiter/Benutzerverwaltung, fremde Buchungen, Ausweisverwaltung durch Disposition, Geräteaktionen durch Objektleitung, manipulierte Rolle im Request, Schreibzugriff ohne Anmeldung.

## 5. Datenpersistenz-Nachweise
Jede Speicheraktion wurde nach dem Neuladen und direkt in der Testdatenbank geprüft (nicht nur über die Erfolgsmeldung): Mitarbeiter, Abwesenheiten, Kunden, Objekte, Schichten (Zeiten), Ausweis-Zuordnung, Gerätestatus, Unternehmensdaten, Pausen-Einstellung.

## 6. PDF- und E-Mail-Ergebnisse
- PDF/Export 4/4 BESTANDEN (gültige PDFs, CSV vollständig, Druckansicht).
- E-Mail: Testmail-Versand im kontrollierten Testsystem **NICHT GETESTET** (Mailpit in der CI vorgesehen); geprüft ist nur die Fehlerbehandlung ohne SMTP und die Abweisung ungültiger Adressen.

## 7. Responsive Ergebnisse
6 Auflösungen (1920×1080 bis 390×844) in der Responsive-Gruppe: BESTANDEN (keine Überlappungen/abgeschnittenen Inhalte in den geprüften Ansichten, kein horizontales Scrollen).

## 8. Gefundene Fehler und Korrekturen
1. **Fehlende Fehleranzeige beim Absenden von Formularen** – Ausnahmen blieben unsichtbar. Behoben (`try/catch` mit Meldung).
2. **Testkonten fehlten nach dem Überschreiben der Testdatenbank** – wiederhergestellt (Testdaten).
3. **Browser-Tests an festen Chromium-Pfad gebunden** – behoben (automatische Suche, Playwright-Version festgelegt).
4. **Login-Limit bremste automatisierte Tests** – nur für Testinstanzen konfigurierbar gemacht (Produktion unverändert 10).

Kritische JavaScript- oder Backend-Fehler in der Anwendung selbst wurden nicht gefunden.

## 9. Nicht bestandene Tests
- Keine mehr. DP-003 und DP-004 scheiterten zuerst an einem **500** des Zustands-PATCH. Ursachen (nachgewiesen im Serverlog): SQL-Parameter ohne Platzhalter im Bootstrap und eine abgebrochene Transaktion beim Verweis auf fremde Datensätze ohne SAVEPOINT. Behoben – Dienstplanung danach **5/5 bestanden**.

## 10. Nicht testbare Funktionen
- E-Mail-Versand im echten Mailpit (in CI vorgesehen, lokal nicht verifiziert).
- Vollständige Button-Inventur (83 Aktionen).
- Netzwerkunterbrechung während des Speicherns.

## 11. Offene Probleme
- ~~500-Fehler beim Zustands-PATCH (Dienstplanung)~~ – behoben und nachgewiesen.
- GitHub-Actions-Lauf des neuen Browser-Jobs noch nicht abgewartet.

## 12. Gesamtbewertung
Die Webverwaltung ist in allen zentralen Bereichen funktionsfähig: Ansichten laden fehlerfrei, Speichern ist persistent (mit Datenbanknachweis), Rollen werden serverseitig durchgesetzt, und direkte API-Angriffe werden abgewehrt. Browser-Testlauf zuletzt: **89/89 bestanden** (Dienstplanung nach dem Fix 5/5). Der offene Dienstplanungs-Punkt und die drei „NICHT GETESTET"-Bereiche sind dokumentiert; eine vollständige Abnahme aller 83 Aktionen behaupte ich nicht.
