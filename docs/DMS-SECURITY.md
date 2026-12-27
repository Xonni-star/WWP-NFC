# DMS – Sicherheit

Stand: 25.12.2026 · Grundlage: `docs/DMS-PERMISSIONS.md`, `docs/DMS-ARCHITECTURE.md`.

## 1. Dateispeicherung
| Anforderung | Umsetzung | Nachweis |
|---|---|---|
| Nicht im Webroot | `DMS_STORAGE_DIR` unter `~/.local/share/wachtwerk/dms` | kein statischer Pfad existiert |
| Nicht erratbarer Bezeichner | UUID v4 als Dateiname, Originalname nur in der DB | `dms-storage.js` |
| Originalname getrennt | Spalte `original_name` vs. `storage_name` | Migration 013 |
| Zugriff nur über Backend | jeder Endpunkt prüft Sitzung + Berechtigung | `dms-api.test.js` |
| Dateityp am Inhalt | Magic Bytes (PDF, PNG, JPEG, ZIP-Formate); Text nur wenn UTF-8 ohne Steuerzeichen | DMS-002 (falscher Inhalt wird abgelehnt) |
| Ausführbare Typen | nie in der Erlaubnisliste | `ALLOWED` enthält kein exe/sh/js/apk |
| Größenbegrenzung | `dms_settings.max_upload_bytes` (Standard 50 MB), zusätzlich Express-Limit | Upload-Route |
| Pfadmanipulation | `safeOriginalName` entfernt Pfadtrenner und `..`; Ablagepfad nur aus UUID | `dms-storage.js` |
| Temporäre Uploads | erst `.tmp-…`, dann atomar umbenannt | `saveFile` |
| SHA-256 | beim Schreiben, bei **jedem** Lesen erneut verglichen | DMS-005 (Download-Prüfsumme) |
| Dateirechte | 600 (Datei), 700 (Ordner) | `backup-module.test.js` (Backup 600) |
| Keine Inhalte in Logs | Audit speichert nur Metadaten | DMS-011 (kein `%PDF-` im Audit) |

## 2. Authentifizierung und Sitzung
- Dieselbe Anmeldung wie Wachtwerk Pro: Sitzungscookie (`HttpOnly`, `SameSite=Lax`), TOTP-Zweifaktor verlangt (`requireSession(true)`).
- Keine zweite Anmeldung, keine eigenen Konten im DMS.

## 3. CSRF und Origin
Alle schreibenden DMS-Routen verlangen `X-CSRF-Token` und prüfen den Origin (`requireCsrf`, `requireSameOrigin`) – wie im Hauptsystem.

## 4. Berechtigungen
- Serverseitig in jeder Route; Liste, Suche, Details, Download, Vorschau, Version, Freigabe und Audit nutzen dieselbe Prüffunktion `canAccessDocument`.
- Abweichende oder fremde IDs ergeben **immer 404** – die Existenz eines Dokuments wird nicht verraten.
- Suche filtert bereits in SQL nach dem Bereich und prüft danach jedes Ergebnis erneut.
- Vertrauliche Dokumente: zusätzliche Freigabe in `dms_permissions` – für alle Rollen inklusive Administrator und Geschäftsführung (keine Rollenausnahme).
- Eigengenehmigung ausgeschlossen (`submitted_by <> decided_by`) – **Ausnahme:** die Geschäftsführung (`management`) darf eigene Dokumente selbst freigeben (Eigenfreigabe); dies wird vollständig protokolliert (Rolle, Art `self`/`foreign`, Zeitpunkt, Version, Status).

## 5. Protokollierung
`dms_audit` (append-only) speichert jede Aktion mit Benutzer, Aktion, Dokument, Zeitpunkt und Ergebnis – auch **verweigerte** Zugriffe. Normale Konten haben kein Änderungs-/Löschrecht; die Rechte werden beim Start eingeschränkt.

### 5.1 Rollen trennen (Least-Privilege) – ab diesem Stand
Die Anwendung läuft mit einer **Laufzeitrolle** (`DATABASE_URL`). Migrationen und
Eigentum an `dms_audit`/der Sequenz werden möglichst mit einer separaten
**Migrationsrolle** (`MIGRATION_DATABASE_URL`) ausgeführt:

- Die Laufzeitrolle ist **nicht** Eigentümerin von `dms_audit`/der Sequenz und
  **kein** Superuser (auch nicht Mitglied einer Superuser-Rolle).
- Sie darf `dms_audit` nur **INSERT/SELECT** und die Sequenz nur **USAGE**
  (`nextval`) nutzen. `UPDATE`, `DELETE`, `TRUNCATE` und `setval` sind entzogen.
- Sie behält DML auf den Fachtabellen (Bearbeitung/Restore) und USAGE/SELECT
  auf den übrigen Sequenzen. `PUBLIC` hat **keine** Rechte mehr auf
  `dms_audit`/der Sequenz – damit bleibt kein alternativer Schreibweg.
- `hardenAuditTable()` läuft **nach** den Migrationen (frische Datenbank),
  `separateAuditRoles()` vergibt die Laufzeitrechte erneut und prüft sie.
- Dual-Modus: startet der Server nur, wenn die Trennung erfolgreich war
  (fail-closed). Ein-Rollen-Modus (kein `MIGRATION_DATABASE_URL`) bleibt
  rückwärtskompatibel, meldet sich aber im Log als *nicht getrennt* und ist
  nicht Least-Privilege.
- Sichere Einrichtung: eigene Rollen ohne `SUPERUSER`/`CREATEDB`, Datenbank
  mit der Migrationsrolle als Eigentümer/in, `GRANT USAGE ON SCHEMA public`
  für die Laufzeitrolle, `MIGRATION_DATABASE_URL` gesetzt. Konkrete
  Passwörter gehören nicht in diese Dokumentation bzw. in den Commit.
- Nachweis: CI-Job `dms-audit` (isolierter PostgreSQL, beide Rollen, frische
  Datenbank, alle drei Harness-Tests ohne Skip) und
  `test/dms-audit-hardening.test.js` / `test/dms-audit-errors.test.js`.

## 6. Verschlüsselung
- Übertragung: HTTPS (HSTS) in Produktion.
- **Ruhezustand:** Dateien liegen auf dem Datenträger des Servers; die Verschlüsselung des Datenträgers ist Aufgabe der Serverkonfiguration. Es wurde **keine eigene Kryptografie** erfunden. Anforderung: verschlüsselte Datenplatte bzw. verschlüsseltes Backup-Ziel.
- Passwörter und SMTP-Zugang: wie im Hauptsystem (scrypt bzw. AES-256-GCM mit `SETTINGS_SECRET`).

## 7. Was nicht geprüft wurde (ehrlich)
- Kein externer Schwachstellen-Scanner gegen das DMS.
- Kein Penetrationstest der Dateiupload-Verarbeitung mit echten Schad-Dateien (nur Typ- und Größenprüfung).
- Verschlüsselung im Ruhezustand nicht eingerichtet (Serveraufgabe).