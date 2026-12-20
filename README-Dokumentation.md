# Dokumentations-Übersicht – Wachtwerk Pro

Diese Ordner-/Dateistruktur dokumentiert die erstellte Bedienungsanleitung
für **Wachtwerk Pro** (nicht WWP-NFC; WWP-NFC ist nur der ursprüngliche
Projekt-/Testplatzhalter).

## Hauptdokumente

| Datei | Inhalt |
|---|---|
| `Wachtwerk-Pro-Bedienungsanleitung.pdf` | Offizielles Produkt-Dokument (66 Seiten) – identischer Inhalt |
| `Wachtwerk-Pro-Bedienungsanleitung.md` | Offizielle Markdown-Quelle (identischer Inhalt) |
| `WWP-NFC-Bedienungsanleitung.pdf` | Vom Auftrag vorgegebene Alias-Datei (66 Seiten), identischer Inhalt |
| `WWP-NFC-Bedienungsanleitung.md` | Vom Auftrag vorgegebene Alias-Quelle (identischer Inhalt) |
| `WWP-NFC-Screenshots/` | Original-Screenshots: 25 Web-/Mobil-Dateien (22 Desktop, 2 Smartphone, 1 Tablet), 2 Android-Terminal-Aufnahmen, Ordner `terminal/` |
| `WWP-NFC-Dokumentation/` | Ergänzende Dokumentation: `SCREENSHOT-INDEX.md`, `QA-REPORT.md`, `ABSCHLUSSBERICHT.md`, diese Übersicht |
| `README-Dokumentation.md` | Diese Übersicht |

## Aufbau des PDFs

- Titelblatt mit ALFA Security Soft und Wachtwerk Pro.
- Dokumentenkontrolle (Versionen, Scope, Testdaten).
- Inhaltsverzeichnis mit Seitenzahlen.
- Kapitel 1–13: Einführung, Voraussetzungen/Installation, Anmeldung/TOTP,
  Benutzeroberfläche, Geräteverwaltung, NFC, Benutzer/Rollen, Daten/Synchronisierung,
  Einstellungen, Fehlersuche, Sicherheit/Datenschutz, FAQ, Support/Kontakt.
- Anhang A: Abschlussbericht; Anhang B: Screenshot-Index.

## Regeneration der PDF

Die PDF-Quelle liegt in `WWP-NFC-Bedienungsanleitung.md`. Der Build nutzt
WeasyPrint (Print-CSS: A4, Titelblatt, Kopf-/Fußzeile, Seitenzahlen,
`target-counter` für das Inhaltsverzeichnis, Bilder mit `figure/caption`).
Die Pakete `weasyprint`, `pymupdf`, `markdown` und `pymdown-extensions`
sind erforderlich. Die Screenshots werden relativ zum Repository-Root
aufgelöst.

## Testdaten und Datenschutz

Alle Abbildungen sind mit synthetischen Demo-Daten entstanden
(Nordwacht Sicherheit, `.example`-Domains, Testkonten). Es wurden keine echten
Personaldaten oder Geheimnisse verwendet. Die Anleitung beschreibt die
tatsächlich vorhandene Version; nicht implementierte Funktionen (SSO/OIDC,
Mandanten, Lohnabrechnung, iOS-Terminal) werden nicht als verfügbar dargestellt.

## Status

Die Anleitung ist für interne Freigabe und Kundenveröffentlichung erstellt.
Die finale menschliche Sicht-/Freigabeprüfung sowie ggf. Hardware-/Attestation-
und Mehrtages-Offline-E2E-Nachweise (falls vertraglich gefordert) bleiben
offene Punkte. Siehe `WWP-NFC-Dokumentation/QA-REPORT.md` und
`ABSCHLUSSBERICHT.md`.
