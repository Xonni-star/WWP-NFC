# DMS – Backup und Wiederherstellung

Stand: 23.12.2026 · Grund: Ein Datenbankbackup allein reicht nicht, weil die Dokumentdateien separat in der Ablage liegen.

## Was gesichert wird
`server/backup.js` sichert in **einer** Backup-Datei:
1. alle Tabellen der Datenbank (typricht: Zeitstempel, `date` und `jsonb` als Text, damit nichts verloren geht),
2. **alle Dateien der DMS-Ablage** mit Inhalt (base64) und SHA-256-Prüfsumme.

Beim Erstellen wird gemeldet: Tabellen, Zeilen, Dokumentdateien und die Prüfsumme des gesamten Backups.

## Wiederherstellung
1. Vorher wird automatisch ein **Sicherheitsbackup** des aktuellen Stands angelegt.
2. Alle Tabellen werden in einer Transaktion geleert und aus dem Backup gefüllt (Reihenfolge nach Fremdschlüsseln).
3. Danach werden die **Dokumentdateien** wiederhergestellt – jede Datei wird gegen ihre Prüfsumme geprüft. Beschädigte oder fehlende Dateien werden **gemeldet**, nie still übergangen.
4. Scheitert etwas, bleibt die Datenbank unverändert (Transaktion).

## Nachweise
| Test | Ergebnis |
|---|---|
| `test/backup-module.test.js` – Backup/Restore der Datenbank | 10/10 |
| … Dokumentdateien werden mitgesichert, wiederhergestellt und geprüft | 1/1 (beschädigte Datei wird gemeldet) |
| Unvollständiges Backup wird abgewiesen, BEVOR etwas geleert wird | 1/1 |

## Vorgehen im Betrieb
1. Einstellungen → Datenbank-Backup → **Backup erstellen** (oder regelmäßig per cron).
2. Datei **herunterladen** und außerhalb des Servers aufbewahren.
3. Bei einer neuen Installation: Datei **hochladen** → **Einspielen** (Bestätigung `WIEDERHERSTELLEN`) → neu anmelden.

## Grenzen
- Das `pg_dump`-Binary ist auf dem Prüfrechner nicht verfügbar; der Restore wurde mit dem SQL-Dump-Verfahren und dem eigenen Backup-Format geprüft.
- Die Aufbewahrung beträgt 7 Tage (`BACKUP_RETENTION_DAYS`); Backups müssen rechtzeitig heruntergeladen werden.
