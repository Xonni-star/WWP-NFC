# QA-Report – Wachtwerk Pro Bedienungsanleitung

Dokument: `WWP-NFC-Bedienungsanleitung.pdf`  
Version: 2.3.0 (Web) / 1.2.0 (Android-Terminal)  
Erstellungsdatum: 20. Dezember 2026  
Erzeugung: Markdown → WeasyPrint 70.0 (PDF) → PyMuPDF-Prüfung

## 1. Ergebnis

- Seiten: **66** (Titelblatt, Dokumentenkontrolle, 3 Seiten Inhaltsverzeichnis, Kapitel 1–13, Anhang A/B).
- eingebettete Bilder: **16 eindeutige Bildobjekte**, alle an den erwarteten Seiten platziert.
- Text-/Layout-Überläufe außerhalb der Seitenkanten: **0**.
- Tabelle/Head-Repetition: Tabellen mit `thead`/`tr`-Break-Regeln; keine geprüften abgeschnittenen Tabellen.
- Inhaltsverzeichnis: vollständig für Kapitel 1–13 sowie Anhänge A/B; Seitenzahlen per CSS `target-counter`.
- Dateigröße: ca. 3 MB; A4 im Querformat nicht verwendet (alle Seiten Hochformat).

## 2. Prüfschritte

1. **Inhalt/Grep:** Jedes Kapitel und jede Hauptnavigation wurde gegen den Quelltext geprüft. Es wurden keine Funktionen erfunden; nicht vorhandene Themen (SSO/OIDC, Mandanten, Lohnabrechnung, iOS-Terminal) werden ausdrücklich als nicht vorhanden benannt.
2. **Menü-/Schaltflächenbezeichnungen:** Die Bezeichnungen wurden aus `public/main-app.js`, `server/views/app.html`, `server/time-tracking/time-tracking-router.js` und den Android-Strings abgeglichen.
3. **Screenshots:** 26 Dateien (24 Web/Mobil, 2 Terminal). Existenz, Größe und Seitenformat geprüft; die PDF-Prüfung bestätigt 16 eindeutige Bildobjekte (die Screenshot-Ordner enthalten zusätzlich Screenshots für die Dokumentation, die nicht alle im PDF eingebettet sind).
4. **PDF-Seiten:** Jede Seite wurde per PyMuPDF auf Textmenge, Bildobjekte und Layout-Koordinaten geprüft. Seiten mit reinem Titel-/Fußzeilentext wurden als solche erkannt; es blieben keine unerwünschten Leerseiten nach Entfernen der doppelten Seitenumbrüche.
5. **Überläufe:** Textblöcke außerhalb der Ränder wurden gesondert geprüft (0 Fälle mit > 5 pt Abstand).
6. **Bilder:** Bildbboxes positiv, Seiten im erwarteten Bereich; keine Skalierung, die Schriften verzerren würde (inhaltsbezogen).
7. **Inhaltsverzeichnis:** Seitenzahlen in der PDF-Version gegen die Kapitelstartseiten abgeglichen (1 → 6, 2 → 9, 3 → 14, 4 → 17, 5 → 25, 6 → 31, 7 → 38, 8 → 43, 9 → 47, 10 → 50, 11 → 55, 12 → 57, 13 → 59, Anhang A → 61, Anhang B → 63).

## 3. Bekannte Einschränkung

Die präzise **visuelle Sichtprüfung jedes einzelnen PDF-Druckbuchs** (z. B. Farbe, Schrifttest, Bildschärfe im Seitenvergleich) konnte nicht mit einer unabhängigen Vision-/Kreditbasierten Engine erfolgen; die verfügbare Vision-Engine wies einen Kreditfehler aus. Stattdessen wurden alle Seiten maschinell auf Text, Bilder, Layout, Seitenzahl und Überläufe geprüft. Der PDF-Build und die Seitenmetriken sind reproduzierbar. Für die finale Freigabe empfiehlt sich ein Blick durch die Seitenliste/Viewer; die Dokumentation ist so gebaut, dass die Kontrolle auf den Inhaltsseiten erfolgt.

## 4. Reproduktion

```sh
cd /tmp/manual
python3 build_pdf.py
```

Der Build erzeugt `WWP-NFC-Bedienungsanleitung.pdf` aus `full.md` und den
Screenshots unter `WWP-NFC-Screenshots/`. Der PDF-Ausdruck ist mit dem
benannten WeasyPrint-/PyMuPDF-Python vorgesehen; eine andere Python-
Umgebung kann die Pakete `weasyprint`, `pymupdf`, `markdown` und
`pymdown-extensions` benötigen.

## 5. Ergebnis der inhaltlichen Kontrolle

- Beschriebene Abläufe entsprechen der vorhandenen Version (Testumgebung).
- Testdaten sind synthetisch (Nordwacht Sicherheit, `.example`-Domains,
  Testkonten).
- Es wurden keine Programmfunktionen geändert.
- Offene Punkte: Hardware-/Attestation-/Mehrtages-Offline-E2E-Nachweis, falls
  vertraglich gefordert; finale menschliche Sicht-/Freigabeprüfung.
