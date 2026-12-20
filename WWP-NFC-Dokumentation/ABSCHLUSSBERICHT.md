# Abschlussbericht – Wachtwerk Pro Bedienungsanleitung

**Produkt:** Wachtwerk Pro (Web 2.3.0 / Android-Terminal 1.2.0)  
**Hersteller:** ALFA Security Soft, Pionierstraße 185, 13589 Berlin  
**Datum:** 20. Dezember 2026  
**Ergebnis:** `Wachtwerk-Pro-Bedienungsanleitung.pdf` (66 Seiten) und
`Wachtwerk-Pro-Bedienungsanleitung.md` (Markdown-Quelle), dazu die vom
Auftrag vorgegebenen Alias-Dateien `WWP-NFC-Bedienungsanleitung.pdf`/`.md`
(identischer Inhalt), Screenshots, Dokumentationsordner und Übersicht.

> Der Name **WWP-NFC** ist der ursprüngliche Platzhalter/Repository-Name und
> wird in dieser Anleitung nicht als Produktname verwendet. Das Produkt ist
> **Wachtwerk Pro**. Alle Nennungen wurden bereinigt.

## 1. Untersuchte Funktionen

Die Untersuchung umfasste das gesamte Web-Repository (Backend, Frontend,
Migrations/Schema, Tests) und die Android-Terminal-Quelle. Geprüft wurden:

- Anmeldung, TOTP-Einrichtung/-verwendung, Sitzung/Abmeldung, Rollen.
- Oberfläche, Navigation, responsive Ansichten, Leitfaden, Rechtstexte,
  Benachrichtigungen.
- Dienstplanung: Monatsmatrix, Schichtmodelle, Stammdienste, einzelne
  Schichten, Konflikte, CSV/PDF, Änderungsprotokoll/Versionen.
- Personal: Stammdaten, Qualifikationen, Objektzuweisungen, zeitliche
  Zuweisungen, NFC-Ausweis.
- Kunden/Objekte: Kunden, Objekte, Adressen, Schichtmodelle, Anforderungen.
- Benutzer/Rollen: Konten, Rollen, Status, Mitarbeiterlink, Objektbereiche,
  Krankheitsvertretung.
- Abwesenheiten: Arten, Zeitraum, Anträge, Kalender/Liste, Freigabe/Ablehnung.
- Zeiterfassung: Geräte (Registrierung/Freigabe/Aktivierung/Sperre/Widerruf/
  Details/Verlauf), NFC-Tags (Registrierung/Zuordnung/Sperre/Löschen),
  Scan-Log, Ereignisse, Korrekturen, Zeitkonten.
- Android-Terminal: Einrichtung/Registrierung, Hauptbildschirm, NFC-Scan,
  Kommen/Gehen/Pause, Rückmeldungen, Offline-Queue/Sync.
- Pausen-Erinnerung: ab 30 Minuten offener Pause akustischer Alarm
  (zwei Töne, max. 1×/Minute) plus Statushinweis; ab 8 Stunden „vergessen"
  ohne endlose Alarmierung; Pausendauer servergestempelt.
- Daten/Sync: PostgreSQL/JSONB, lokale Room-Queue, Sequenz/Idempotenz,
  Fehlerfälle, Backups/Restore, Aufbewahrung.
- Einstellungen: Unternehmensdaten, Logo, Domain/SMTP, Testmail,
  Passwortlöschung, Auswirkungen.
- Sicherheit/Datenschutz: Sitzungen/CSRF/Rate-Limits/scrypt/TOTP/TLS,
  Gerätesignatur/Attestation, Tag-Grenzen, Rollen, Betrieb, Grenzen.
- FAQ/Support/Kontakt, Abschlussbericht und Screenshot-Index.

## 2. Dokumentierte Funktionen

Die Anleitung dokumentiert die oben genannten Funktionen vollständig bzw.
schrittweise, inklusive Ziel, Voraussetzungen, Schritte, Ergebnis, Hinweise
und typische Fehler. Sie enthält:

- Kapitel 1–13 mit 13 Hauptkapiteln und Anhängen A/B.
- 16 Abbildungen (Web/Mobil/Terminal), Bildunterschriften, Hinweis-/Warn-
  und Tabellenbereiche, Schritt-für-Schritt-Checklisten.
- Spezifische Fehlerhilfe mit Problem/Ursache/Lösung/Support-Orientierung.
- Sicherheits- und Datenschutzkapitel mit ehrlichen Grenzen (keine
  unbelegten Versprechen).
- FAQ (ca. 20 Fragen) und Support-/Kontaktkapitel mit geprüften Daten
  (Pionierstraße 185, 13589 Berlin, 0176 24957905,
  info@alfasecuritysoft.de).

## 3. Screenshots

**27 Screenshots** wurden verwendet:

- 25 Web-/Mobil-Screenshots in `WWP-NFC-Screenshots/` (22 Desktop-1920×1080
  sowie 3 Mobil/Tablet: 2 Smartphone-390×844 und 1 Tablet-768×1024; darunter Dialogaufnahmen für Dienst, Mitarbeiter,
  Objekt, Benutzer, Abwesenheit, Gerätedetails, Gerätefreigabe, NFC-Tag,
  Nachbuchung, Zeitkonto und persönliche Ansichten).
- 2 Android-Terminal-Aufnahmen in `WWP-NFC-Screenshots/terminal/`
  (Einrichtung/Registrierung und Betrieb/Device-Status).

Im PDF sind **16 eindeutige Bildobjekte** eingebettet; die verbleibenden
Screenshots liegen im Ordner für die Dokumentation/Weiterverwendung. Die
Screenshots sind echte Aufnahmen der Testinstanz/Testgeräte mit
synthetischen Daten. Ein TOTP-Einrichtungsbild mit geheimnisrelevanten Daten
wurde bewusst nicht verwendet.

## 4. Kapitel

1. Einführung
2. Systemvoraussetzungen und Installation
3. Erster Start und Anmeldung
4. Benutzeroberfläche
5. Geräteverwaltung
6. NFC-Funktionen
7. Benutzer und Rollen
8. Daten und Synchronisierung
9. Einstellungen
10. Fehlersuche und Problemlösungen
11. Sicherheit und Datenschutz
12. Häufig gestellte Fragen (FAQ)
13. Support und Kontakt
Anhang A – Abschlussbericht
Anhang B – Screenshot-Index

## 5. Nicht dokumentierte/nicht nachgewiesene Punkte

- Funktionen, die in der Version nicht vorhanden sind: SSO/OIDC,
  Mandantenbetrieb, Lohnabrechnung, automatische Qualifikations-/Nachweis-
  prüfung, iOS-Terminal, separate Beschäftigten-App.
- Positiver Hardware-Nachweis für Attestation mit echter Google-Kette und ein
  mehr-tägiger Offline-E2E-Test auf echter Hardware können offen sein; die
  Implementierung/Unit-Tests sind vorhanden, der Hardware-/E2E-Nachweis nicht
  zwingend.
- Geräteprovisionierung/Kiosk-Lock-Task ist hersteller-/geräteabhängig und
  nicht vollständig durch die Software garantiert.
- Verhalten externer SMTP-Provider/Spamfilter ist nicht garantiert; Testmail
  ist der Prüfpfad.
- Der Abschlussbericht ersetzt keine formelle Produktfreigabe/Prüfung durch
  eine unabhängige Stelle.

## 6. Prüfung

Die Anleitung wurde gegen die Implementierung und die vorhandene Dokumentation
geprüft: Menü-/Schaltflächenbezeichnungen, Abläufe, Rollen, Fehlermeldungen
und Screenshot-Textpassung. Das PDF wurde mit WeasyPrint erzeugt und mit
PyMuPDF seitenweise geprüft: 66 Seiten, 16 eingebettete Bilder, 0 Text-
Überläufe, vollständiges Inhaltsverzeichnis, keine unerwünschten Leerseiten.
Jede Seite wurde auf Textmenge, Bilder, Layout-Koordinaten und Seitenzahl
kontrolliert.

**Visuelle Kontrolle:** Die verfügbare Vision-Engine wies einen Kreditfehler
aus; eine unabhängige Sichtprüfung jedes Druckbuchs war daher nicht möglich.
Die Dokumentation ist so gebaut, dass die Seitenmaschinencontrollen und die
Screenshot-/Layoutprüfung die wichtigsten Fehler finden. Für die finale
Freigabe empfiehlt sich ein Blick durch die Seiten im Viewer/PDF-Reader.

## 7. Offene Punkte

- Freigabe durch Betreiber/Security-Review für den produktiven Einsatz.
- Positiver Attestation-/Offline-Hardware-Nachweis, falls vertraglich gefordert.
- Test der Dokumentation mit einer frischen Produktionsinstallation ohne
  Testdaten.
- Anpassung, wenn sich Version/Menü/Screenshot-Inhalte ändern.
- Finale menschliche Sicht-/Freigabeprüfung des PDFs.

## 8. Liefer-/Veröffentlichungspflicht

Die Dateien liegen im Projekt-Root bzw. in `WWP-NFC-Dokumentation/`:
`WWP-NFC-Bedienungsanleitung.pdf`, `WWP-NFC-Bedienungsanleitung.md`,
`WWP-NFC-Screenshots/`, `WWP-NFC-Dokumentation/`,
`README-Dokumentation.md`. Der Commit/Push erfolgt auf `main` (siehe Repo-
Historie/Release). Die Dokumentation beschreibt die Testinstanz
(`wachtwerk_browsertest`, synthetische Daten) und die Testgeräte; keine
Produktionsdaten wurden verändert.
