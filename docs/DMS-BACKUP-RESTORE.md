# DMS – Backup und Wiederherstellung

Stand: 23.12.2026 · Branch `main` · Grund: Ein Datenbankbackup allein reicht nicht, weil die Dokumentdateien separat in der Ablage liegen.

## Was gesichert wird

`server/backup.js` sichert in **einer** Backup-Datei (Format `wwp-db-backup-v1`):

1. alle Tabellen der Datenbank (typgerecht: Zeitstempel, `date` und `jsonb` als Text, damit nichts verloren geht),
2. **alle Dateien der DMS-Ablage** mit Base64-Inhalt und SHA-256-Prüfsumme,
3. die deklarierte Anzahl dieser Dateien (`dmsFileCount`).

Beim Erstellen wird gemeldet: Tabellen, Zeilen, Dokumentdateien und die Prüfsumme des gesamten Backups.

**Wichtig (neuer Fix):** Wird beim Erstellen eine in der Datenbank referenzierte Datei nicht in der Ablage gefunden, wird **kein** Backup erzeugt – die Anwendung bricht mit einem klaren Fehler ab, statt ein unvollständiges Backup zu hinterlegen. Zusätzlich wird die Anzahl der gelesenen Ablagedateien gegen die tatsächlich gelesenen Einträge geprüft.

## Wiederherstellung – Vorprüfung und temporäre Ablage

Der Restore ist bewusst mehrstufig. Erst wenn alle Prüfungen bestanden sind, wird irgendetwas geändert:

1. **Format/Tabellen:** Backup-Format, Tabellennamen, Zeilenarrays, Pflichtspalten der Installation.
2. **Dokumentdateien (je Datei):**
   - Name muss ein gültiger interner Speichername sein (UUID, optionale Extension) – keine Pfadmanipulation,
   - Inhalt muss **strikt gültiges Base64** sein (Alphabet, Länge/Padding, Roundtrip; Zeilenumbrüche und andere Zeichen werden abgewiesen),
   - SHA-256 des dekodierten Inhalts muss zur gespeicherten Prüfsumme passen,
   - leere Dateien werden abgewiesen.
3. **Vollständigkeit:** `dmsFileCount` muss der Anzahl der tatsächlich vorhandenen Dateien entsprechen. Jede in `dms_document_versions` referenzierte `storage_name` muss im Backup enthalten sein – auch Versionen gelöschter Dokumente. Fehlt eine Datei, wird abgebrochen, auch wenn die Anzahl korrekt wäre.
4. **Sicherheitsbackup:** automatisches Backup des aktuellen Stands (optional abschaltbar für Tests).
5. **Temporäre Ablage:** alle Dateien werden in einem Temp-Verzeichnis neben der Ablage (gleiches Dateisystem, außerhalb der Ablage) vollständig geschrieben und dort erneut per SHA-256 geprüft. Erst danach wird die Datenbanktransaktion geöffnet.
6. **Datenbank:** alle Tabellen in einer Transaktion leeren (RESTART IDENTITY, CASCADE) und nach Fremdschlüssel-Reihenfolge einfügen, Sequenzen nachziehen.
7. **Dateien einspielen:** die geprüften Dateien werden atomar in die Ablage verschoben. Vorher werden die Zieldateien, die überschrieben werden, in einen Snapshot kopiert.
8. **Commit und Nachprüfung:** Transaktion committen, danach jede Datei noch einmal auf der Platte prüfen (Existenz + SHA-256).
9. **Fehlerfall:** Transaktion rollback, überschriebene Dateien aus dem Snapshot zurückholen (nicht vorhandene Zieldateien löschen), Temp-Restore aufräumen. Ergebnis: `ok:false`, die Datenbank ist unverändert, das Sicherheitsbackup liegt vor. Es gibt keinen Zustand „Datenbank neu, Dateien fehlt“.

Ein vollständiger Restore ersetzt auch die Benutzer-Tabelle; Sitzungen werden dadurch ungültig (sicherste Variante) – nach dem Restore muss neu angemeldet werden.

## Nachweise

`test/backup-module.test.js` – **16/16 bestanden** (echte Testdatenbank, echte Ablage):

| Test | Prüfung |
|---|---|
| Backup erstellen | Datei, Rechte 600, Metadaten, Anzahl Tabellen/Zeilen |
| Restore | Daten identisch, Sicherheitsbackup angelegt |
| Alte Sicherung | früherer Stand wird wiederhergestellt |
| Beschädigtes/unknown Backup | klarer Fehler, Datenbank unverändert |
| Pfad-Manipulation | Backup-/Dateinamen außerhalb des Ordners werden abgewiesen |
| Hochgeladenes Backup | geprüft, gespeichert, einspielbar |
| Hochgeladenes Backup kaputt/fremd | abgewiesen |
| Unvollständiges Backup (fehlende Tabelle) | abgewiesen, BEVOR geleert wird |
| Fehlende Pflichtspalten | abgewiesen |
| Upload einer halben Datei | abgewiesen |
| DMS-Dateien mitgesichert/wiederhergestellt | Dateiinhalt exakt, beschädigte Datei bricht vor der DB-Änderung ab |
| **Anzahl der DMS-Dateien** | 3 Dateien → 3 in der Ablage und im Backup; nach Restore alle 3 identisch |
| **Abweichende `dmsFileCount`** | abgewiesen, DB unverändert |
| **Fehlende referenzierte Datei** (Anzahl korrigiert) | abgewiesen, DB unverändert, Datei auf der Platte bleibt |
| **Backup bei fehlender Datei** | wird nicht erstellt; Restore der gültigen Sicherung stellt sie wieder her |
| **Ungültiges Base64 / falsche Prüfsumme** | Upload und direkter Restore abgelehnt, DB unverändert |

Zusätzlich integriert: `tests/browser/dms-backup-restore.test.js` (**7/7**) – denselben
Ablauf über die echten API-Endpunkte (Upload, Backup-Erstellen, manipuliertes Backup,
Restore, Zugriffskontrolle).

## Vorgehen im Betrieb

1. Einstellungen → Datenbank-Backup → **Backup erstellen** (oder regelmäßig per cron).
2. Datei **herunterladen** und außerhalb des Servers aufbewahren.
3. Bei einer neuen Installation: Datei **hochladen** → **Einspielen** (Bestätigung `WIEDERHERSTELLEN`) → neu anmelden.
4. Bei einem Fehler: Sicherheitsbackup (Name wird in der Antwort/meldet) prüfen; die Datenbank bleibt in dem Fall unverändert.

## Grenzen und ehrliche Restrisiken

- Das `pg_dump`-Binary ist auf dem Prüfrechner nicht verfügbar; der Restore über das eigene Format und die Transaktion ist geprüft, nicht ein externer `pg_dump`-Restore.
- Datei- und Datenbankänderung laufen in einer Transaktion, aber das Dateisystem selbst ist nicht transaktional. Bei einem harten Absturz **zwischen** Datei-Verschiebung und Commit könnten Ablagedateien des neuen Standes bei alter Datenbank liegen. Der automatische Sicherheitsbackup enthält den alten Stand inklusive seiner Dateien und ermöglicht einen sauberen Rückfall; ein Absturz in diesem winzigen Fenster wird im Log nicht stillschweigend als Erfolg gemeldet (die Nachprüfung nach dem Commit schlägt fehl).
- Die Aufbewahrung beträgt 7 Tage (`BACKUP_RETENTION_DAYS`); Backups müssen rechtzeitig heruntergeladen werden.
- Verschlüsselung der Backup-Datei/der Ablage ist nicht eingerichtet (Datenträger-/Serveraufgabe).