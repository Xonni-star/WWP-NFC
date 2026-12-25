# Architektur

Stand: 25.12.2026 · Commit `33c07b` (Docker-Integration/CI-Job, Parent-Commit;
davor `ee1e80a`, Code `82786c3`). Docker-Lauf ist nicht ausgeführt; die
Darstellung beschreibt den Code und die Konfiguration, keine Produktionsfreigabe.

## Überblick

Wachtwerk-Pro ist eine Zeiterfassungs- und Dienstplanungsanwendung
für Sicherheitsdienste. Sie besteht aus einem Node.js-Backend mit PostgreSQL,
einer Webverwaltung und einer Android-Terminal-App für NFC-Ausweise.

```
 Android-Terminal (Kotlin)          Webverwaltung (Vanilla JS)
 ─ NFC Reader Mode                   ─ main-app.js / app.css
 ─ Android Keystore (ECDSA P-256)     ─ Login + TOTP
 ─ Offline-Queue (Room)              ─ Dienstplan, Personal, Geräte
 ─ signierte Requests               ─ Zeiterfassung, Auswertungen
        │                                   │
        └────────── HTTPS ──────────────────┘
                     │
              nginx (TLS, /apleona)
                     │
           Prefix-Proxy (127.0.0.1:8097)
                     │
        Express-Server (127.0.0.1:8098)
        ─ server/index.js (Sessions, TOTP, Stammdaten)
        ─ server/time-tracking/* (Terminal, Buchungen, Geräte)
                     │
                PostgreSQL
```

## Backend

- `server/index.js` – HTTP-Server, Session-/CSRF-Schutz, TOTP, Benutzer,
  Einstellungen, statische Auslieferung.
- `server/time-tracking/time-tracking-router.js` – Terminal-API, Buchungen,
  Geräteverwaltung, NFC-Ausweise, Auswertungen/Exporte, Nachbuchung.
- `server/time-tracking/device-security.js` – Schlüssel-/Signaturprüfung,
  Metadaten-Normalisierung, Proof-Nachrichten, Statusübergänge.
- `server/time-tracking/attestation.js` – Prüfung der Android Key Attestation.
- `server/time-tracking/break-reminder.js` – reine Regel für die 30-Minuten-
  Pausen-Erinnerung (und 8-Stunden-Grenze), getrennt testbar.
- `server/state.js` – Lesen/Speichern des Geschäftszustands (Mitarbeiter, Objekte,
  Schichten …) in relationalen Tabellen.
- `server/settings.js`, `server/mail.js`, `server/totp.js` – Einstellungen,
  E-Mail-Versand, TOTP.
- `server/backup.js` – logisches Backup/Restore inkl. DMS-Dateien, Prüfsummen/
  Dateianzahl/referenzierte Dateien, Journal/Snapshot, Advisory Lock,
  Recovery nach abgebrochenem Restore.
- `server/dms/dms-router.js` – DMS-API (Dokumente, Versionen, Freigaben,
  Ordner, Berechtigungen, Backup/Restore).
- `server/dms/dms-audit.js`, `dms-roles.js`, `dms-permissions.js`,
  `dms-storage.js` – Audit-Schreibvorgänge, Rollen-/Rechteketten,
  Least-Privilege-Prüfung und DMS-Speicher.

## DMS/Backup

- DMS-Dokumente leben in `dms_documents`/`dms_document_versions` mit
  `storage_name` in der persistenten Ablage (`DMS_STORAGE_DIR`, im Docker
  `/data/dms`); Ordner (`dms_folders`), Freigaben (`dms_approvals`) und
  Berechtigungen (`dms_permissions`) sind eigene Tabellen. Die Liste zeigt den
  aktuellen Ordner; die Oberfläche unterstützt Zuweisen/Verschieben/Entfernen
  (API `PUT /api/dms/documents/:id/folder`).
- Berechtigungen sind getrennt: `can_view`, `can_edit`, `can_approve`;
  Freigabe erfordert `can_approve`, Bearbeiten `can_edit`. Fehlende Rechte
  werden als 403/404 bedient (Existenzverrat vermieden).
- Audit-Logging: kritische Änderungen schreiben `dms_audit` atomar in derselben
  Transaktion (`writeAudit(tx)`); verweigerte/nicht kritische Aktionen nutzen
  `writeAuditSafe` mit sichtbarem Fehler. Die Laufzeitrolle ist nicht
  Eigentümerin/Superuser, hat auf `dms_audit` nur INSERT/SELECT und auf der
  Sequenz USAGE; Migrationen laufen separat. Dual-Modus ist fail-closed,
  Ein-Rollen-Installationen bleiben kompatibel und melden die fehlende Trennung.
- Backup/Restore: `createBackup` erfasst DB und DMS-Dateien (Prüfsummen,
  Dateianzahl, referenzierte `storage_name`); `restoreBackup` prüft vor dem
  Commit, arbeitet mit Temp/Snapshot/Journal und Advisory Lock und rollt bei
  Fehlern zurück. Ein Abbruch während des Restore wird beim nächsten Start
  über `recoverInterruptedRestore()` repariert (fail closed). Die App-Routen
  `/api/admin/backup` und `/api/admin/backup/:name/restore` bauen darauf auf;
  `scripts/backup.sh` ist nur der DB-Dump, nicht das DMS-Vollbackup.

## Datenhaltung

- PostgreSQL mit additiven Migrationen unter `db/migrations`.
- Zeiterfassung in `time_tracking_*`-Tabellen (Geräte, Ausweise, Ereignisse,
  Sync-Receipts, Challenges, Scan-Log).
- Der Geschäftszustand (Personal, Objekte, Dienste, Abwesenheiten) liegt in den
  Basistabellen (`employees`, `sites`, `shifts`, …).
- DMS in `dms_documents`, `dms_document_versions`, `dms_folders`,
  `dms_approvals`, `dms_permissions` sowie `dms_audit` (Audit); DMS-Dateien
  liegen als Storage-Namen in der persistenten Ablage, nicht als Zeilen im
  DB-Dump.

## Android-Terminal

- Eine `MainActivity` mit XML-Layout; NFC über Reader Mode, keine
  Mitarbeiteranmeldung – die Identifikation erfolgt über den NFC-Ausweis.
- Geräteidentität: UUID + nicht exportierbarer Keystore-Schlüssel; Registrierung
  über Challenge-Response, danach Freigabe und Aktivierung durch die Verwaltung.
- Offline-Buchungen in Room (`pending_operations`), synchronisiert per
  WorkManager; der Server bleibt bei jeder Buchung autoritativ.

## Sicherheitsprinzipien

- Serverautoritative Buchungslogik; das Terminal kann keine Zustände setzen.
- Keine Secrets im Klartext; private Schlüssel verlassen das Gerät nie.
- Attestation-Ergebnisse werden nur als `verified` gespeichert, wenn die Kette
  bis zu den gepinnten Google-Roots gültig ist.
- Rechteprüfung und Audit-Log für alle Verwaltungsaktionen.
