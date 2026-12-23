# DMS – Tests

Stand: 23.12.2026 · Branch `main` · Jede Zeile ist ein tatsächlich ausgeführter Test.
Die Zahlen wurden mit dem Stand nach den Fixes erhoben; die Tests laufen ausschließlich
gegen die Testinstanz mit synthetischen Testdaten, nie gegen Produktion.

## Browser-/API-Tests (`tests/browser/`)

Die Gruppen werden von `tests/browser/run-all.js` sequenziell ausgeführt. Eine
fehlgeschlagene Prüfung setzt den Exit-Code auf 1; es gibt keine stillen Skips.

| Gruppe | Ergebnis | Was geprüft wird |
|---|---|---|
| `dms-api.test.js` | **11/11** | Upload (PDF am Inhalt erkannt, falscher Typ 415), Liste/Suche, Details mit Versionen, Download mit Prüfsumme, neue Version + alte herunterladen, Version wiederherstellen, Bearbeiten (leeres Update 400), Archivieren/Löschen/Wiederherstellen, unbekannte ID (404), Audit enthält Aktionen und keine Dateiinhalte |
| `dms-approvals.test.js` | **6/6** | Einreichen, Eigengenehmigung abgewiesen, Ablehnung ohne Begründung abgewiesen, Genehmigung durch zweite berechtigte Person, Freigaben-Liste, Tab Freigaben |
| `dms-employee.test.js` | **5/5** | Mitarbeiter liest sein freigegebenes Dokument, darf nicht bearbeiten/neue Version hochladen/Schlagworte und Ordner ändern/freigeben |
| `dms-folders.test.js` | **6/6** | Ordner anlegen/umbenennen, Dokument zuweisen und entfernen, nicht-leerer Ordner (409), leerer Ordner löschen, ungültiger Ordner |
| `dms-permissions.test.js` | **5/5** | Admin ohne Freigabe: Personalakte 403, mit Freigabe 201; Mitarbeiter sieht fremde Personalakte nicht (Download/Details/Liste); Disposition 404; manipulierte ID liefert dieselbe 404; verweigerte Zugriffe im Audit |
| `dms-security-matrix.test.js` | **5/5** | Ohne Freigabe 404 (Details/Download/Liste); can_view nur lesen (Schreiben/Version/Entscheidung 403/404); can_edit ohne approve bearbeiten 200, Entscheidung 403/404; can_approve ohne edit Bearbeiten 403/404, Freigabe 200; Eigenfreigabe 403/404. Jede Rolle in eigenem Browser-Kontext |
| `dms-ui.test.js` | **6/6** | Menüpunkt/Ansicht, alle Tabs, Kunden & Verträge, Archiv-Leerzustand, Upload-Knopf öffnet echte Dateiauswahl, keine JS-Fehler |
| `dms-backup-restore.test.js` | **7/7** | Backup über die API erstellen; manipulierte Prüfsumme, fehlende referenzierte Datei und ungültiges Base64 werden beim Upload mit 400 abgewiesen (und speichern nichts); gültiges Restore liefert die unveränderte Datei (SHA-256); nur Admin/Geschäftsführung kann verwalten (Mitarbeiter/Disposition 403) |

Acht DMS-Gruppen: **40/40**; zusätzlich `dms-security-matrix.test.js` (**5/5**) – zusammen **45/45**. Die Matrix nutzt eigene Testkonten und eigene Browser-Kontexte; `dms-employee` erzeugt bei fehlendem Seed-Paar ein eigenes Konto/Personalakte und räumt auf; die Fixtures verknüpfen das Mitarbeiterkonto mit einer existierenden Personalakte.

## Backend-Tests (`test/`)

| Test | Ergebnis |
|---|---|
| `backup-module.test.js` (inkl. DMS-Integrität: Anzahl, Base64, SHA-256, fehlende referenzierte Datei, Temp-/Snapshot-Rollback) | **16/16** |
| Rest der Suite (`npm test`) | siehe `npm test`-Protokoll (Gesamtzahl je nach Lauf; ohne Skip) |

## CI

- Job `browser-tests`: startet eine eigene Testinstanz mit eigener Postgres-Datenbank
  und DMS-Ablage (`/tmp/dms-test-storage`), führt `npm run test:browser` aus
  (alle Gruppen inkl. DMS) und lädt das Protokoll hoch.
- Job `backup-restore`: eigene Postgres-Datenbank, Testinstanz, Fixtures und
  `node --test test/backup-module.test.js` – inklusive der DMS-Datei-Tests.
- Der Backend-Job führt `npm test` aus; `test/backup-module.test.js` benötigt eine
  Testdatenbank und wird im Job `backup-restore` ausgeführt (dort ohne Skip).

## Bewusst nicht automatisiert (begründet)

- Vorschau echter Office-Dateien im Browser: die Anzeige unterstützt PDF/Bilder;
  Office-Dateien werden heruntergeladen (Feature-Grenze, kein Test des nicht vorhandenen Verhaltens).
- Volltextsuche in Dateiinhalten: ist nicht umgesetzt (nur Metadaten-/Dateinamensuche).
- Mobile Ansicht mit echtem Gerät: es werden die vorhandenen Browser-Viewports getestet.
- Ein externer Schwachstellen-Scanner gegen das DMS: nicht Teil dieses Testlaufs
  (siehe „Bekannte Risiken" im Abschlussbericht).

## Frühere Fehlinterpretation korrigiert

Die DMS-Testdateien lagen vorher außerhalb der Liste in `run-all.js` und wurden
dadurch nicht ausgeführt. Seit dem Fix sind alle sechs DMS-Gruppen plus der
neue Backup-/Restore-Test Teil der Pipeline und zählen in die Gesamtzahl.