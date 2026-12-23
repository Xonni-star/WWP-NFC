# DMS-Architektur

Stand: 23.12.2026 · Branch `main` · Dokumentenmanagement als fester Bestandteil von Wachtwerk Pro.

## 1. Grundsätze
- **Eigenentwicklung:** keine externen DMS-Produkte (kein SharePoint, Nextcloud, Alfresco).
- **Ein einziges System:** dieselbe Anmeldung, Benutzerverwaltung, Session, CSRF- und Origin-Schutz wie Wachtwerk Pro. Keine zweite Anwendung, keine zweite Anmeldung.
- **Erweiterung, kein Neubau:** Die bestehende Webverwaltung bleibt erhalten; das DMS wird über eine additive Migration, einen eigenen Router und einen eigenen Navigationspunkt eingebunden.

## 2. Ist-Zustand (Phase 0, geprüft am 23.12.2026)
| Baustein | Vorhanden | Verwendung im DMS |
|---|---|---|
| Express 5, Node 26, PostgreSQL 16 | ja | gleiche Laufzeit |
| Benutzer, Rollen (`management`, `admin`, `dispatcher`, `site_lead`, `employee`) | ja (`users`-Tabelle) | wiederverwendet, keine neuen Konten |
| TOTP-Zweifaktor und Session (`sessions`) | ja | wiederverwendet |
| CSRF (`X-CSRF-Token`) und Same-Origin | ja (`requireCsrf`, `requireSameOrigin`) | an allen schreibenden Routen |
| Objektbereich (`sites`, `site_ids`, `coverages`) | ja (`scopeFor` in `server/state.js`) | Objektakten folgen dem bestehenden Bereich |
| Mitarbeiter (`employees`) | ja | Personalakten verweisen auf `employees.id` |
| Änderungsprotokoll (`change_log`) | ja | allgemeine Änderungen; DMS hat einen eigenen, strengeren Audit |
| Backup-/Restore-Funktion (`server/backup.js`) | ja | wird um die Dokumentenablage erweitert |
| Migrationsmechanismus | `db/schema.sql` + `db/migrations/*.sql` beim Start | neue Migration `013_dms.sql` |

**Abweichung zum Auftragstext:** Der Auftrag nennt Node.js 22; installiert ist Node 26. Das ist der bestehende Betriebszustand (alle Tests laufen damit) – ich ändere daran nichts, sondern dokumentiere es.

## 3. Aufbau
```
server/dms/
  dms-router.js      - HTTP-Routen (Upload, Download, Suche, Personal-/Objektakten, Freigaben, Versionen)
  dms-storage.js     - sichere Ablage der Dateien (Inhalt prüfen, SHA-256, atomar schreiben)
  dms-permissions.js - serverseitiges Berechtigungskonzept (Rollen + Akte + Zuordnung)
  dms-audit.js       - Zugriffs-/Änderungsprotokoll (append-only)
public/main-app.js   - DMS-Ansicht und Aktionen (im bestehenden Frontend ergänzt)
db/migrations/013_dms.sql - alle Tabellen, additiv
```

Einbindung in `server/index.js` analog zur Zeiterfassung:
```js
app.use('/api/dms', createDmsRouter({ pool, requireSession, requireCsrf, requireSameOrigin, settingsSecret }));
```

## 4. Datenmodell (Überblick)
| Tabelle | Zweck |
|---|---|
| `dms_documents` | Dokumentkopf: Titel, Kategorie, Status, Vertraulichkeit, Zuordnung (Mitarbeiter/Objekt/Kunde), Vertrags- und Gültigkeitsdaten, aktuell gültige Version |
| `dms_document_versions` | Jede Version: Nummer, Originaldateiname, interner Speicherbezeichner, Größe, SHA-256, Ersteller, Zeitpunkt, Änderungsbeschreibung |
| `dms_categories` | Kategorien (Personal, Objekt, Vertrag, Dienstanweisung, Vorlage ...) |
| `dms_folders` | Ordnerstruktur |
| `dms_tags` / `dms_document_tags` | Schlagworte |
| `dms_approvals` | Freigabevorgänge (Status, Entscheider, Begründung, Zeitpunkte) |
| `dms_audit` | Append-only-Protokoll (Benutzer, Aktion, Dokument, Zeitpunkt, Ergebnis) |
| `dms_settings` | DMS-spezifische Einstellungen (max. Dateigröße, erlaubte Typen, Aufbewahrung) |

**Keine bestehende Tabelle wird geändert.** Alle Verknüpfungen (Mitarbeiter, Objekt, Kunde) sind Spalten mit Verweis auf die vorhandenen Tabellen; `ON DELETE RESTRICT`, damit kein Dokument stillschweigend verschwindet, wenn ein Mitarbeiter gelöscht wird.

## 5. Dateispeicherung
- Die Ablage liegt **außerhalb des Webroots** (Standard `~/.local/share/wachtwerk/dms`, über `DMS_STORAGE_DIR` konfigurierbar).
- Der Dateiname ist ein **nicht erratbarer interner Bezeichner** (UUID v4), Originalname steht nur in der Datenbank.
- Aufbau: `dms/<erste-2 Zeichen>/<uuid>` (keine Endung, der Typ steht in der Datenbank) – verhindert zu viele Dateien in einem Ordner.
- Jede Datei wird mit Rechten 600 geschrieben, der Ordner mit 700.
- Zugriff **nur** über authentifizierte und autorisierte Endpunkte – es gibt keinen statischen Pfad.
- Prüfsumme (SHA-256) wird beim Schreiben berechnet und bei jedem Download verglichen.

## 6. Backup-Integration
Die Datenbank allein reicht nicht, weil die Dateien separat liegen. Erweiterung:
- `createBackup` sichert zusätzlich die Dokumentenablage (Base64-Inhalte, SHA-256, `dmsFileCount`) und verweigert das Backup, wenn eine in der Datenbank referenzierte Datei fehlt.
- Restore: Vorprüfung jedes Eintrags (striktes Base64, SHA-256, Name, Anzahl), Vollständigkeitsprüfung gegen `dms_document_versions`, Kopie in einen Temp-Bereich, Snapshot überschriebener Dateien, eine Datenbanktransaktion, atomares Verschieben der Dateien, Commit, Nachprüfung. Bei Fehlern Rollback inklusive Dateien – kein Teil-Erfolg.
- Vor jedem Restore entsteht automatisch ein Sicherheitsbackup; ein Restore ersetzt auch die Benutzer-Tabelle (Sitzungen ungültig, Neuanmeldung nötig).

## 7. Sicherheitsentscheidungen
- **Rechteprüfung nur serverseitig** – ausgeblendete Menüpunkte sind nur Komfort.
- **Jeder Zugriff auf eine Datei** (Anzeigen, Vorschau, Download, Version) prüft die Berechtigung für genau dieses Dokument – auch bei direkter URL und manipulierter Dokument-ID.
- **Dateitypen** werden am Inhalt erkannt (Magic Bytes), nicht an der Endung; ausführbare Typen werden abgelehnt.
- **Keine Dateiinhalte in Logs** – nur Metadaten und Prüfsummen.
- **Audit ist append-only:** Normale Benutzerkonten haben kein `DELETE`-Recht auf `dms_audit`.
- Vertrauliche Personalakten: zusätzliche, ausdrücklich erteilte Berechtigung nötig – auch für Administratoren.

## 8. Bewusste Entscheidungen / Risiken
| Entscheidung | Begründung | Risiko |
|---|---|---|
| Dateien auf dem Dateisystem, Metadaten in PostgreSQL | wie im Auftrag vorgegeben; große Dateien sprengen keine Datenbank | Ablage muss mitgesichert werden (Abschnitt 6) |
| Keine Inhalts-Volltextsuche in PDF/Office in Phase 1 | ehrlich: benötigt Textextraktion; Architektur lässt sie später zu | Suche findet nur Metadaten |
| Verschlüsselung im Ruhezustand nicht selbst gebaut | „keine eigene Kryptografie erfinden" – Anforderung dokumentiert, Datenträgerverschlüsselung bleibt Serveraufgabe | Dateien liegen unverschlüsselt auf der Platte |
| Objektakten folgen dem bestehenden Objektbereich | keine zweite Berechtigungswelt | Objektleitung sieht nur zugewiesene Objekte |

## 9. Phasen
- **Phase 0 (jetzt):** Bestandsaufnahme, Architektur, Datenmodell, Berechtigungsmatrix – dieses Dokument.
- **Phase 1:** Grundsystem (Navigation, Liste, Upload/Download, Ablage, Tabellen).
- **Phase 2:** Versionen, Vorschau, Suche, Archiv, Kunden/Verträge.
- **Phase 3:** Personal- und Objektakten, Fristen.
- **Phase 4:** Freigaben, Erinnerungen.
- **Phase 5:** Sicherheit, Backup, Tests, Dokumentation.

Jede Phase endet in einem funktionierenden, getesteten Zustand. Nicht fertig Gestelltes wird in der Oberfläche als „noch nicht verfügbar" gekennzeichnet – es gibt keine Platzhalter-Schaltflächen.
