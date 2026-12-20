# Wachtwerk Pro – Benutzerhandbuch für Mitarbeiter: Prüfbericht

| Merkmal | Angabe |
|---|---|
| Dokument | Wachtwerk Pro – Benutzerhandbuch für Mitarbeiter |
| Version | 2.3.0 (Web) / 1.2.3 (Android-Terminal) |
| Stand | 20. Dezember 2026 |
| Herausgeber | ALFA Security Soft, Pionierstraße 185, 13589 Berlin |
| Zielgruppe | Mitarbeiter und normale Anwender ohne technische Vorkenntnisse |
| Umfang | 10 Kapitel, 33 Unterkapitel, ausschließlich für normale Anwender |
| PDF | `Wachtwerk-Pro-Benutzerhandbuch.pdf` (40 Seiten, A4) |
| Alias-PDF | `WWP-NFC-Benutzerhandbuch.pdf` (identischer Inhalt) |
| Quelldokument | `Wachtwerk-Pro-Benutzerhandbuch.md` / `WWP-NFC-Benutzerhandbuch.md` |
| Screenshots | `Wachtwerk-Pro-Benutzerhandbuch-Screenshots/` / `WWP-NFC-Benutzerhandbuch-Screenshots/` |

## 1 Ziel und Abgrenzung

Dieses Handbuch beschreibt ausschließlich die Funktionen, die ein normaler
Mitarbeiter in der genannten Version nutzen kann. Es ist bewusst **kein**
Administratorhandbuch. Ausdrücklich nicht enthalten sind:

- Benutzerkonten anlegen, ändern oder löschen,
- Mitarbeiter anlegen oder löschen,
- Rollen und Berechtigungen verwalten,
- Geräte registrieren, freigeben, sperren oder widerrufen,
- Systemeinstellungen ändern,
- Server, Datenbanken, Installation und Wartung,
- Entwickler- bzw. technische Konfiguration.

Die Ausdrücke für diese Bereiche kommen nur in der Abgrenzung (Kapitel 1.3 und
Dokumentenkontrolle) vor. Es gibt keine Anleitung, diese Aufgaben auszuführen.

## 2 Prüfumfang und Methode

- **Softwareprüfung:** Repository `Xonni-star/WWP-NFC`, Testinstanz
  `http://127.0.0.1:8099` mit Testdatenbank `wachtwerk_browsertest`.
- **Testkonto:** Mitarbeiter `m.yilmaz@nordwacht.example` (Murat Yilmaz,
  NW-001, Objektschutz). Die Daten sind synthetische Demo-Daten.
- **Screenshots:** Aufnahmen aus der laufenden Web-UI und vom Android-Terminal
  (SM-S901B). Keine erfundenen Oberflächen, keine echten Personaldaten.
- **Automatische Prüfung:** PyMuPDF 2.3 für Seitenzahl, Seitenformat,
  Textüberläufe, Bildplatzierung, Leerseiten und TOC-Seitenzahlen.
- **Renderprüfung:** Alle 40 Seiten wurden bei 60 dpi gerendert; die
  Nicht-Weiß-Fläche wurde ausgewertet. Es wurden keine Leerseiten gefunden.
- **Build:** WeasyPrint 70.0, Python 3.14.9, Markdown 3.11.4.

## 3 Ergebnis PDF

| Prüfpunkt | Ergebnis |
|---|---|
| Seitenzahl | 40 Seiten |
| Format | A4 (595 × 842 pt) |
| Dateigröße | 1.253.644 Bytes |
| Seiten mit Bildern | 14 |
| Bilddateien | 6 (wiederholt für mehrere Abbildungen verwendet) |
| Textüberläufe | 0 |
| Leerseiten | 0 |
| TOC | 1 Seite, Kapitel-Ebene mit Seitenzahlen |
| TOC-Seitenzahlen | stimmen mit den Kapitelstartseiten überein (4, 6, 10, 16, 22, 28, 32, 35, 37, 39) |
| PDF-Metadaten | Titel „Wachtwerk Pro – Benutzerhandbuch für Mitarbeiter“ |
| Alias-PDF | identischer SHA-256 zum offiziellen PDF |

Die Kapitel starten auf den Seiten 4 (1), 6 (2), 10 (3), 16 (4), 22 (5),
28 (6), 32 (7), 35 (8), 37 (9) und 39 (10). Das TOC nennt dieselben Seiten.

## 4 Screenshots und Abbildungen

| Datei | Inhalt | Verwendung |
|---|---|---|
| `00-anmeldung.png` (1920 × 1080) | Anmeldeseite | Abbild 1, Seite 7 |
| `01-mein-dienstplan.png` (1920 × 1888, mit Nummern 1–8) | Mein Dienstplan im Vollbild | Abbild 2, Seite 8; Abbild 8, Seite 23; Abbild 10, Seite 26; Abbild 13, Seite 31 |
| `02-antrag-modal.png` (1920 × 1080, mit Nummern 1–4) | Antragsformular Urlaub/Wunschfrei | Abbild 3, Seite 11; Abbild 9, Seite 25 |
| `03-mobil-menue.png` (390 × 844) | Menü auf dem Smartphone | Abbild 4, Seite 13 |
| `04-mobil-mein-dienstplan.png` (390 × 2380) | Mein Dienstplan auf dem Smartphone | Abbild 5, Seite 14; Abbild 12, Seite 29 |
| `05-terminal.png` (1080 × 2340, mit Nummern 1–5) | Android-Terminal mit Kommen/Gehen/Pause | Abbild 6, Seite 17; Abbild 7, Seite 19; Abbild 11, Seite 27; Abbild 14, Seite 34 |

Alle Screenshots stammen aus der Testinstanz. Die Namen, Personalnummern und
Objekte sind Demo-Daten. Die nummerierten Marker wurden ergänzt, ohne die
Originaloberfläche zu verändern.

## 5 Mitarbeiter-only-Prüfung

| Begriff | Treffer | Bewertung |
|---|---:|---|
| `Benutzer & Rechte` | 0 | keine Admin-Navigation im Handbuch |
| `Dienstplanung` | 0 | keine Admin-Navigation im Handbuch |
| `Kunden & Objekte` | 0 | keine Admin-Navigation im Handbuch |
| `Geräte registrieren` | 2 | nur in der Abgrenzung/1.3, keine Anleitung |
| `Systemeinstellungen` | 2 | nur in der Abgrenzung/1.3, keine Anleitung |
| `Datenbanken` | 2 | nur in der Abgrenzung/1.3, keine Anleitung |
| `Administratorhandbuch` | 1 | ausdrückliche Abgrenzung |

Die Screenshots zeigen ausschließlich den Mitarbeiterbereich `Mein Dienstplan`,
das Antragsmodal, das Smartphone-Menü und das Android-Terminal. Es sind keine
Administration-, Geräte- oder Systemscreenshots enthalten.

## 6 Inhaltsprüfung

- 10 Kapitel und 33 Unterkapitel; Kapitel 8/9 enthalten eine tabellarische
  Fehlerhilfe bzw. eine FAQ-Liste ohne Unterkapitel.
- Die Pausen-Erinnerung ist mit 30 Minuten und der „vergessen“-Schwelle nach
  acht Stunden beschrieben; die akustische Signalierung wird erklärt, ohne
  technische Konfiguration.
- Der Sync-Status `0 wartend` und die Offline-Unterscheidung Browser/Terminal
  sind dokumentiert.
- Der Antrag wird als „Offen bis Freigabe“ erklärt; eine eigene Korrektur/
  Exporzfunktion für Mitarbeiter wird nicht behauptet.
- Der Hinweis „Meine Zeiterfassung“ führt in der aktuellen Version zu
  „Mein Dienstplan“; die Zeiten sind dort als Abschnitt sichtbar.
- Ein privates Smartphone wird nicht als Terminal behandelt; die Anleitung
  verweist auf das vom Betrieb bereitgestellte Gerät.
- Keine erfundenen Menüpunkte, Schaltflächen oder Abläufe. Die Beschreibungen
  stammen aus der tatsächlichen UI und dem Code.

## 7 Text- und Formfehler

- `Pansen` und `Blaß`: 0 Treffer (korrigiert).
- Der Satz „sagen Sie bei Ihren Vorgesetzten bzw. der Verwaltung“ ist enthalten.
- Listen-Marker sind nicht mehr am Seitenende verschoben; nach dem CSS-Update
  sind die Seitenenden sauber.
- Die TOC-Seite enthält nur Kapitel; die detaillierte Unterkapitel-Liste steht
  in der MD-Quelle. Das ist gewollt, damit das PDF-TOC eine Seite bleibt.

## 8 Dateien und Prüfsummen (SHA-256)

| Datei | SHA-256 |
|---|---|
| `Wachtwerk-Pro-Benutzerhandbuch.pdf` | `d3e561f2295f4050a38fee6f613ac3f95f706dc038ec62fbf956c30d06d0f8a6` |
| `WWP-NFC-Benutzerhandbuch.pdf` | `d3e561f2295f4050a38fee6f613ac3f95f706dc038ec62fbf956c30d06d0f8a6` |
| `Wachtwerk-Pro-Benutzerhandbuch.md` | `d9a7458e2fe472e412c81b37db193d9f2580847efd9d6e4ced3f0fe521a81153` |
| `WWP-NFC-Benutzerhandbuch.md` | `5feed923372fccb4f05a4c7e47180d0e8f3c0db72d8f6bb2d2cbf6f4255b0c64` |
| `00-anmeldung.png` | `48cd5308b3eb388d5188c4fa458f9e904ef4bd15436733360ecea5fcd06b1705` |
| `01-mein-dienstplan.png` | `03bb147b73f41562d68d75322524e827e029857f3cf3a7ce2c2389c300c2a857` |
| `02-antrag-modal.png` | `2ca6eec09a77bec8f5f4a23a24dadf581f5e7656710dd659d2c31b96060bc564` |
| `03-mobil-menue.png` | `467245d1787148b6db0a2d79321d25d6e48c669b3af196ace9eeb752f28071ca` |
| `04-mobil-mein-dienstplan.png` | `80410a9ba3285916c6909cff460eb980258f6de7bff46585e01460cce944b689` |
| `05-terminal.png` | `6718e95d531593db8225261183e74576967b1872ac291ad7c9e9e534e5446107` |

Die beiden Screenshot-Ordner sind identisch (`diff -r` ohne Unterschiede).

## 9 Grenzen und Hinweise

- Die Screenshots zeigen synthetische Testdaten; in der Produktion stehen
  echte Daten. Die Aufnahmen stammen aus der Testinstanz, nicht aus einem
  Kundenbetrieb.
- Das Android-Terminal wurde für dieses Handbuch als SM-S901B mit der
  Debug-Version 1.2.3 aufgenommen. Die Release-APK 1.2.0 ist nicht die
  beschriebene Version; sie enthält die Pausen-Erinnerung nicht.
- Ein echter 30-Minuten-Lauf mit akustischer Signalisierung auf dem Handy
  wurde für dieses Dokument nicht durchgeführt. Die Verhaltensbeschreibung
  stützt sich auf Code, Unit-Tests (7/7) und die Terminal-UI. Die akustische
  Ausgabe sollte vor Produktivgang einmal hörbar geprüft werden.
- Das Handbuch ersetzt keine individuelle Arbeitsanweisung, keine
  Sicherheitsunterweisung und keine Notfallvorgaben.

## 10 Gesamtbewertung

**Bestanden.** Das Benutzerhandbuch ist vollständig für normale Mitarbeiter,
enthält 10 Kapitel und echte Screenshots, ist auf 40 Seiten geblieben, ohne
Textüberläufe oder Leerseiten und ohne Administratoranleitung. Die Aliase
`WWP-NFC-…` enthalten denselben Inhalt; nur die Dateinamen bzw. die Bildpfade
in der MD-Quelle unterscheiden sich. Die verbleibende Einschränkung ist die
fehlende hörbare Hardware-Prüfung der Pausen-Erinnerung – diese ist dokumentiert,
aber nicht am Gerät gehört worden.