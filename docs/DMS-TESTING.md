# DMS – Tests

Stand: 23.12.2026 · Jede Zeile ist ein tatsächlich ausgeführter Test.

## Automatisierte Browser-/API-Tests (`tests/browser/`)
| Gruppe | Ergebnis | Was geprüft wird |
|---|---|---|
| `dms-api.test.js` | **11/11** | Upload (PDF am Inhalt erkannt), falscher Dateityp (415), Liste/Suche, Details mit Versionen, Download mit Prüfsumme, neue Version + alte herunterladen, Version wiederherstellen, Bearbeiten (leeres Update 400), Archivieren/Löschen/Wiederherstellen, unbekannte ID (404), Audit enthält Aktionen und keine Dateiinhalte |
| `dms-ui.test.js` | **6/6** | Ansicht lädt, alle Tabs, Kunden, Archiv, Upload-Knopf öffnet echte Dateiauswahl, keine JS-Fehler |
| `dms-approvals.test.js` | **6/6** | Einreichen, Eigengenehmigung abgewiesen, Ablehnung ohne Begründung abgewiesen, Genehmigung durch zweite Person, Freigabenliste, Tab |
| `dms-permissions.test.js` | **5/5** | Administrator ohne Freigabe: Personalakte 403; mit Freigabe: 201; Mitarbeiter sieht fremdes Personalakten-Dokument nicht (Download, Details, Liste); Disposition 404; manipulierte ID gleiche Antwort; verweigerte Zugriffe im Audit |

## Backend-Tests (`test/`)
| Test | Ergebnis |
|---|---|
| `backup-module.test.js` (inkl. DMS-Dateien im Backup) | **11/11** |
| gesamte Suite (`npm test`) | **293/293** |

## Bestehende Wachtwerk-Pro-Tests
Die gesamte bisherige Suite läuft weiterhin grün – das DMS hat keine bestehende Funktion verändert (`server/views/app.html` nur um einen Navigationspunkt erweitert, `main-app.js` nur ergänzt).

## Auch geprüft (manuell bzw. mit anderem Test)
- Einspielen eines Backups auf einer leeren Datenbank (`deploy-repro-test.js`).
- Fehlerfälle beim Einspielen (unvollständig, beschädigt) – siehe `docs/DMS-BACKUP-RESTORE.md`.

## Nicht geprüft (ehrlich)
- Vorschau echter Office-Dateien im Browser (nur PDF/Bild als Inline-Ausgabe).
- Volltextsuche in PDF- und Office-Inhalten (bewusst nicht umgesetzt – nur Metadatensuche).
- Mobile Ansicht mit echtem Gerät (nur die vorhandenen Browser-Größen).
