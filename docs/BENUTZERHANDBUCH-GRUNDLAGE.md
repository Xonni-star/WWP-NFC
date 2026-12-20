# Grundlage für das Benutzerhandbuch

Diese Anleitung ist für Anwender geschrieben und beschreibt nur Funktionen, die
in der Anwendung tatsächlich vorhanden sind. Screenshots: siehe
`docs/screenshots/SCREENSHOT-INDEX.md`.

## 1. Anmeldung

**Zweck:** Zugang zur Verwaltungsoberfläche.

**Wo:** Startseite `https://alfasecuritysoft.com/apleona/`.

**Voraussetzungen:** Benutzerkonto und Authenticator-App (TOTP ist Pflicht).

**Schritte:**
1. E-Mail-Adresse und Passwort eingeben.
2. Auf **Anmelden** tippen.
3. Beim ersten Mal: den QR-Code bzw. den otpauth-Link in der Authenticator-App
   hinterlegen, den 6-stelligen Code eintragen und **Aktivieren**.
4. Bei späteren Anmeldungen: den aktuellen 6-stelligen Code eingeben.

**Erwartetes Ergebnis:** Die Übersicht **Überblick** erscheint.

**Häufige Meldungen:** „E-Mail oder Passwort falsch“, „Zu viele Login-Versuche“,
„Code ungültig“, „Dieser TOTP-Code wurde bereits verwendet“.

**Screenshot:** `01-login-desktop.png`

## 2. Überblick (Dashboard)

**Zweck:** Kennzahlen des Tages auf einen Blick: Mitarbeiter, Kunden & Objekte,
heutige Einsätze, offene Schichten, Besetzung und Objektstatus.

**Wo:** Menü **Überblick**.

**Schritte:** Ansicht öffnen; Kacheln zeigen Werte, „Heutige Einsätze“ listet die
Schichten des Tages, „Objektstatus“ zeigt je Objekt, ob die Besetzung erfüllt ist.

**Hinweis:** Unterbesetzte Objekte werden orange markiert.

**Screenshot:** `02-dashboard-desktop.png`

## 3. Dienstplanung

**Zweck:** Monatsplan je Objekt als Matrix (Mitarbeiter × Tage) mit Besetzungszeilen.

**Wo:** Menü **Dienstplanung**.

**Schritte:**
1. Objekte (max. 3) auswählen und Monat über ‹ › wählen.
2. Zelle eines Mitarbeiters/Tages anklicken, um einen Dienst zu setzen oder zu ändern.
3. Über **＋ Stammdienste übernehmen** die in den Objektdaten hinterlegten Dienste
   für den Monat erzeugen.
4. **PDF exportieren / drucken** gibt den kompakten A4-Plan aus.

**Erwartetes Ergebnis:** Änderungen erscheinen sofort in der Matrix; offene Zellen
sind rot markiert.

**Häufige Meldungen:** Konfliktprüfung beim Speichern (Doppelbelegung, Abwesenheit).

**Screenshot:** `03-schedule-desktop.png`

## 4. Mitarbeiter

**Zweck:** Stammdaten, Qualifikationen, Objektzuweisungen und NFC-Ausweis.

**Wo:** Menü **Mitarbeiter**.

**Schritte:**
1. **＋ Mitarbeiter anlegen** oder Zeile öffnen.
2. Pflichtfelder Vorname/Nachname ausfüllen; Objekte und Qualifikationen wählen.
3. **NFC-Ausweis-UID** eintragen, um einen Ausweis zuzuordnen (leeres Feld entfernt ihn).
4. Speichern.

**Erwartetes Ergebnis:** Der Mitarbeiter erscheint in der Liste, der Ausweis in der
Spalte **NFC-AUSWEIS**.

**Schaltflächen in der Zeile:** **Zeiten** (persönliche Auswertung, Stundenzettel-PDF),
**Matrix** (Monatsmatrix), **···** (bearbeiten).

**Screenshot:** `04-employees-desktop.png`

## 5. Kunden & Objekte

**Zweck:** Kunden und Einsatzorte verwalten.

**Wo:** Menü **Kunden & Objekte**.

**Schritte:**
1. **＋ Kunde** anlegen (Firmenname ist Pflicht).
2. **＋ Objekt** anlegen: Objektname, Kunde, Adresse, Stammdienste.
3. Über **···** bearbeiten; im Formular gibt es **Kunde löschen** bzw. **Objekt löschen**.

**Hinweis:** Ein Kunde mit zugeordneten Objekten kann erst gelöscht werden, wenn
die Objekte gelöscht wurden.

**Screenshot:** `05-sites-desktop.png`

## 6. Benutzer & Rechte

**Zweck:** Konten und Rollen (Geschäftsführung, Administrator, Disposition,
Objektleitung, Mitarbeiter).

**Wo:** Menü **Benutzer & Rechte** (nur Geschäftsführung/Admin).

**Schritte:** **＋ Benutzer** anlegen, Rolle wählen, Objektbereiche zuweisen.

**Screenshot:** `06-users-desktop.png`

## 7. Abwesenheiten

**Zweck:** Urlaub, Krankheit und Wunschfrei erfassen.

**Wo:** Menü **Abwesenheiten**.

**Schritte:** Abwesenheit eintragen (Mitarbeiter, Art, Von/Bis, Notiz) oder über **···**
bearbeiten und löschen. Pro Kalendertag entsteht ein Eintrag.

**Screenshot:** `07-absences-desktop.png`

## 8. Berichte

**Zweck:** Auswertungen je Objekt/Monat.

**Wo:** Menü **Berichte**.

**Screenshot:** `08-reports-desktop.png`

## 9. Zeiterfassung

**Zweck:** Terminals (Geräte), NFC-Ausweise, Buchungen und Korrekturen.

**Wo:** Menü **Zeiterfassung**.

**Buttons oben:** **NFC-Tag**, **Zeitkonto**, **Nachbuchung**, **Drucken**, **CSV**, **PDF**.

**Geräte:**
- Neue Terminals registrieren sich selbst am Terminal und erscheinen als **pending**.
- **Freigeben & Objekt** weist das Objekt zu; **Aktivieren** schaltet frei.
- **Sperren** ist reversibel, **Widerrufen** endgültig.
- **Details**/**Verlauf** zeigen Metadaten und Änderungen.

**NFC-Ausweise:** UID eintragen, Mitarbeiter zuweisen, **Sperren/Entsperren** oder
**Löschen** (nur wenn nicht mehr verwendet – sonst sperren).

**Nachbuchung:** Mitarbeiter, Buchungsart, Objekt, Zeitpunkt und **Grund** angeben.
Der Grund erscheint nur im System, nicht auf dem Stundenzettel.

**Drucken:** öffnet den Druckdialog der Zeiterfassung; **PDF** erzeugt je Mitarbeiter
einen Stundenzettel mit Unterschriftszeilen.

**Häufige Meldungen:** „Gerät ist noch nicht freigeschaltet“, „Keine gültige
Dienstplanzuordnung“, „Gehen ist höchstens 30 Minuten vor Schichtende möglich“.

**Screenshot:** `09-time-tracking-desktop.png`

## 10. Einstellungen

**Zweck:** Unternehmensdaten, Domain und E-Mail-Versand.

**Wo:** Menü **Einstellungen** (nur Geschäftsführung/Admin).

**Schritte:** Unternehmensdaten pflegen, öffentliche Adresse und SMTP-Zugang
eintragen, **Testmail senden**.

**Screenshot:** `10-settings-desktop.png`

## 11. Mobile Nutzung

Auf Smartphones und Tablets klappt die Navigation in ein **Hamburger-Menü** (☰) oben
links. Die Inhalte werden einspaltig dargestellt.

**Screenshots:** `mobile/responsive-smartphone-390x844.png`,
`mobile/responsive-tablet-portrait-768x1024.png`

## Hinweis zur Zeiterfassung am Terminal

Kommen/Gehen/Pause werden am Android-Terminal gebucht, nicht in der Weboberfläche.
Das Terminal verlangt vor dem Scan eine Auswahl (Kommen, Gehen oder Pause); die
Weboberfläche zeigt die resultierenden Buchungen an.
