# Phase 1 – Bestandsaufnahme Wachtwerk Pro / WWP-NFC

**Stand:** 25.12.2026  
**Projekt:** Wachtwerk Pro – Online-Wachbuch & Objektmanagement  
**Bezug:** MASTER-IMPLEMENTIERUNGSAUFTRAG, Phase 1  
**Status:** Bestandsaufnahme und Architekturkonzept erstellt. **Keine Implementierung, keine Migration, kein Deployment, keine Datenänderung.**

---

## 0. Ergebnis in Kürze

Wachtwerk Pro ist am Stand des Repos `/home/xonni/WWP-NFC` (Version 2.6.0, Commit `0618e0c`, Branch `main`, sauberes Arbeitsverzeichnis) eine reife Anwendung für **Dienstplanung, Zeiterfassung, NFC-Terminals, Offline-Synchronisation und Dokumentenmanagement (DMS)**. Die Grundlagen – Session/TOTP, CSRF/Origin-Schutz, objektbezogene Rechte, verschlüsselte Passwörter, Android-Key-Attestation, gerätegebundene NFC-Buchungen, idempotente Offline-Synchronisation, Backup/Restore inkl. DMS-Dateien und ein DMS mit eigenen Berechtigungen – sind vorhanden und entsprechend dokumentiert.

Die im Auftrag geforderten **Online-Wachbuch-Module sind bisher nicht vorhanden**. Eine Suche im gesamten Code und in den Dokumenten findet für „Wachbuch“, „Schichtübergabe“, „Rundgang“, „Besucher“, „Fremdfirma“, „Mangel“ und „Ticket“ **keine fachliche Umsetzung**. Es existieren lediglich:

- geplante Schichten (`shifts`) und tatsächliche Zeitbuchungen (`time_tracking_events`) – zwei getrennte Konzepte,
- ein DMS für Dokumente, Versionen, Freigaben und Berechtigungen,
- eine Zeitfassung mit Kommen/Gehen/Pause, Korrekturen, Zeitkonten und Reports,
- ein Android-Terminal mit NFC-Lesefeld, Offline-Queue und Geräte-/Ausweisverwaltung.

Daraus folgt: Phase 1 liefert eine belastbare Grundlage für eine **additive Erweiterung** vorhandener Module. Ein neues System oder eine parallele Personen-/Objekt-/Benutzerverwaltung ist weder nötig noch zulässig. Die Umsetzung beginnt erst nach Prüfung dieses Konzepts und nach einem verifizierten Backup.

---

## 1. Ziel, Abgrenzung und Prüfumfang

### 1.1 Ziel von Phase 1

1. Vollständige technische Bestandsaufnahme von Wachtwerk Pro und WWP-NFC.
2. Unterscheidung von vorhandenem, teilweise vorhandenem und fehlendem Funktionsumfang.
3. Analyse von Architektur, Datenmodell, APIs, Sicherheit, Betrieb, Tests und Risiken.
4. Architekturkonzept für das integrierte Online-Wachbuch und die Objektmanagement-Erweiterung.
5. Klare Markierung dessen, was nicht implementiert ist. Es darf keine vortäuschende Funktionalität entstehen.

Phase 1 ist **read-only**. Es wurden keine Quelldateien geändert, keine Datenbank migration oder befüllt, keine Dienste neu gestartet, nichts deployt und keine Produktionsdaten verändert. Die Dokumente wurden in `docs/` angelegt.

### 1.2 Prüfumfang

Geprüft wurden ausschließlich Dateien, Konfigurationen, Schema- und Migrationsdateien, Code, Tests, Dokumentation und Deploymentskonfiguration:

- `/home/xonni/WWP-NFC` (autoritative Repo-Version, Git, Branch `main`, HEAD `0618e0c`),
- `/home/xonni/Wachtwerk-Pro` (nicht gitinitialisierter Snapshot, nicht Laufversion),
- `/home/xonni/WWP-NFC-Benutzerhandbuch` (Dokumentation, kein Code),
- `db/schema.sql`, `db/migrations/*.sql`,
- `server/**`, `public/**`, `android/app/src/**`,
- `docs/**`, `test/**`, `tests/**`, `scripts/**`, `deploy/**`, `docker-compose*.yml`, `Dockerfile`,
- Betriebs-/Backup-Dokumentation und die dort dokumentierten Nachweise.

**Nicht geprüft bzw. nicht ausgeführt:** Live-Datenbankabfragen, echte Browser-/Hardwaretests, Penetrationstests, Lasttests, Docker-Stack-Lauf, Restore-Tests, `.com/apleona`-Produktion, externes Pentest, 72-Stunden-Hardwaretest. Die in `docs/` genannten Testergebnisse wurden in Phase 1 **nicht erneut ausgeführt**; sie werden als dokumentierter Stand übernommen, nicht als eigener Nachweis verbucht.

**Sicherheit:** Werte aus `~/.config/wachtwerk/apleona.env` wurden nicht angezeigt; nur die Variablennamen wurden zur Konfigurationsprüfung eingelesen. Keine Secrets gehören in diese Dokumente.

### 1.3 Abgrenzung

- **Nicht Teil von Phase 1:** Implementierung der Module, Datenbankmigrationen, UI-Erstellung, NFC-Erweiterung, PDF-Reports, Kundenportal, Offline-Synchronisation, Tests, Deployment, Commit/Push von Code.
- **Ausdrücklich ausgeschlossen:** Änderung an `https://alfasecuritysoft.com/apleona` (Produktion auf einem anderen Server), Änderung der `.de`-Produktion, Datenübertragung zwischen `.de` und `.com`, Eingabe von Daten für den Nutzer.
- **Nicht verwendet als Quelle:** `/home/xonni/Wachtwerk-Pro` als Lauf- oder Referenzversion. Es ist ein nicht gitinitialisierter Snapshot ohne Android-, Test- und Script-Assets.

---

## 2. Repository- und Betriebslandschaft

### 2.1 Autoritative Repo-Version: `/home/xonni/WWP-NFC`

| Merkmal | Stand |
|---|---|
| Remote | `git@github.com:Xonni-star/WWP-NFC.git` |
| Branch | `main` |
| HEAD | `0618e0c76563d3c68ddb6071d7874e1aa46d68c5` |
| Commit-Datum | 25.12.2026, 22:01:56 +01:00 |
| Commit-Message | `DMS: Frontend-Version v12 zur Cache-Invalidierung` |
| Version | `package.json`: 2.6.0 (Web), Android 1.4.0 (17) laut Changelog |
| Arbeitsverzeichnis | sauber (keine uncommitted Änderungen) |
| Dateien | rund 3.080 inkl. Build-Artefakte, ohne `node_modules`; Quellcode deutlich weniger |
| Laufzeit | Node 26.15.1 auf dem Host, Docker 29.1.3, Compose 2.40.3 |

Die Anwendung ist ein **modularer Monolith** ohne eigenes Frontend-Framework: Express 5.1 auf Node, Vanilla-JS-SPA, PostgreSQL 16, PDFKit, Nodemailer, QRCode, Helmet, Rate-Limiting. Es gibt keinen Build-Schritt für das Web; `public/main-app.js` wird direkt ausgeliefert. Die Android-App ist ein separates Kotlin-Projekt.

**Laufende Testinstanz `.de/apleona`:** nginx terminiert TLS, leitet `/apleona/` an den Prefix-Proxy `127.0.0.1:8097`, der den Präfix entfernt und an die Express-App `127.0.0.1:8098` weiterleitet. Die App läuft als systemd-Benutzerdienst `wachtwerk-apleona.service` mit WorkingDirectory `/home/xonni/WWP-NFC` und Env `/home/xonni/.config/wachtwerk/apleona.env`. Die Datenbank ist ein PostgreSQL-16-Docker-Container (historisch `172.18.0.3`, DB `wachtwerk_apleona`); die IP kann bei Docker-Neustart wechseln. DMS-Ablage: `~/.local/share/wachtwerk/dms`. App-Backups: `/home/xonni/WWP-NFC/backups`; tägliche Verifikation per `/home/xonni/apleona-backup.sh` + Timer in `/home/xonni/apleona-backups`. Offsite-Zweitkopie ist nicht konfiguriert (siehe Risiken).

**Docker-Pfad:** `docker-compose.yml` (App/DB/Mailpit/Caddy, Testprofil) und `docker-compose.prod.yml` (read-only, `cap_drop: ALL`, Healthcheck, Logging) sind vorbereitet. Der aktive Betrieb auf diesem Host läuft **nicht** per Docker; der Docker-Stack wurde nicht gestartet. Der CI-Lauf für den Docker-Job war laut Doku fehlgeschlagen (Healthcheck/Exit 1); ein grüner Docker-Lauf wird nicht behauptet.

**`.com/apleona`:** Produktion auf einem separaten Server (`46.225.16.203`), eigene Dateien, von hier nicht einsehbar. Nach der verbindlichen Regel wird dort nichts verändert, ohne ausdrückliche Freigabe; Datenbanken werden bei einem Code-Update nicht angefasst. Phase 1 hat nichts mit dieser Instanz zu tun.

### 2.2 Snapshot `/home/xonni/Wachtwerk-Pro`

- Kein `.git`, keine `android/`, keine `tests/`, kein `test/`, keine `scripts/`-Testsuite im vollen Umfang.
- Gleiche `package.json`-Version 2.6.0, aber andere `server/index.js`, `public/main-app.js`, `public/styles.css`, Compose-Dateien etc.
- Nur 158 Dateien (ohne `node_modules`), d. h. deutlich älter/kürzer als die autoritative Repo-Version.
- **Bewertung:** nicht als Referenz, nicht als Laufversion und nicht als Quelle für Migrationen verwenden. Falls ein Backup/Archiv, dann nur historisch einordnen.

### 2.3 Dokumentation und Tests

Das Repo enthält eine umfangreiche Doku: `ARCHITECTURE.md`, `DATABASE.md`, `DMS-ARCHITECTURE.md`, `DMS-DATABASE.md`, `DMS-PERMISSIONS.md`, `DMS-SECURITY.md`, `TIME_TRACKING_ARCHITECTURE_BASELINE.md`, `OFFLINE_SYNC.md`, `DEVICE_IDENTITY_SECURITY.md`, `KEY_ATTESTATION*.md`, `ROLES_PERMISSIONS.md`, `PRODUCTION.md`, `OPEN_ISSUES_AND_RISKS.md`, `WWP-QUALITY-AND-SECURITY-Report.md`, `FINAL_PRODUCTION_READINESS_REPORT.md` und weitere.

**Wichtiger Hinweis:** Viele Doku-Daten stehen auf Commit `33c07b`, der aktuelle HEAD ist `0618e0c`. Die Doku ist also teilweise einen Commit zurück. Das ist ein Dokumentationshygiene-Thema, kein Funktionsnachweis. Für Phase 1 gilt der Code und die Migrationen als maßgeblich, die Doku als Nachweis des dann geltenden Standes.

### 2.4 Benutzerhandbücher

`WWP-NFC-Bedienungsanleitung.md`, `WWP-NFC-Benutzerhandbuch.md`, `Wachtwerk-Pro-Bedienungsanleitung.md`, `Wachtwerk-Pro-Benutzerhandbuch.md` und Prüfberichte liegen im Repo. Sie beschreiben das bestehende System (Zeiterfassung/Terminal/DMS) und enthalten **keine** Anleitung für die noch nicht implementierten Wachbuch-Module.

---

## 3. Architektur im Bestand

### 3.1 Überblick

```text
Browser (Vanilla-JS-SPA)                 Android-Terminal (Kotlin, NFC)
public/index.html, app.html              MainActivity, NFC Reader/Secure Tag
public/main-app.js, app.css              Keystore/Key Attestation, Room-Offline
        │                                       │
        │ HTTPS /apleona-Prefix                 │ HTTPS, signierte Requests
        ▼                                       ▼
   nginx (TLS) ── prefix-proxy (8097) ── Express-App (8098)
                                             │
                     ┌───────────────────────┼────────────────────────┐
                     │                       │                        │
              server/index.js        time-tracking-router       dms-router
              Auth/Session/TOTP      Geräte, Tags, Buchungen    Dokumente/Versionen
              State/Scope            Offline-Sync, Reports       Berechtigungen/Audit
                     │                       │                        │
                     └─────────────── PostgreSQL 16 ───────────────────┘
                                             │
                              DMS-Dateien (außerhalb Webroot)
                              Backups (DB + DMS)
```

**Komponenten:**

- `server/index.js` (756 Zeilen): HTTP-Server, Helmet/CSP, JSON-Limit, Login/Logout, TOTP-Setup/-Verifikation, Session-Loading, CSRF, Same-Origin/Origin-Prüfung, Bootstrap/State, Backup-Routinen, DMS-/Time-Tracking-Router-Registration, Migration/Seed, Absturz-Recovery.
- `server/state.js` (363 Zeilen): Laden/Speichern des Geschäftszustands (Mitarbeiter, Kunden, Objekte, Schichten, Abwesenheiten, Anträge, Vertretungen, Änderungsprotokoll, Benutzer, Einstellungen), `scopeFor`/`filterStateForUser`, transaktionale `applyStatePatch`, Versionskonflikt, Sichtbarkeit für `employee`/`site_lead`.
- `server/time-tracking/time-tracking-router.js` (3.517 Zeilen): Terminal-/Web-API für Geräte, Ausweise, NFC-Challenges, Terminal-Auth/Admin, Auflösung, Buchungen, Sync-Batch, Ereignisse, Korrekturen, Zeitkonten, Reports/CSV/PDF, Offline-Abrechnung.
- `server/dms/dms-router.js` (733 Zeilen): DMS-API für Dokumente, Versionen, Ordner, Tags, Kategorien, Freigaben, Personal-/Objektakten, Fristen, Kunden/Verträge, Audit.
- `server/dms/dms-permissions.js`, `dms-roles.js`, `dms-audit.js`, `dms-storage.js`: DMS-Berechtigungen, Rollen-/Least-Privilege-Trennung, append-only-Audit, sichere Dateiablage.
- `server/backup.js` (870 Zeilen): logisches Backup/Restore inkl. DMS-Dateien, Prüfsummen, Dateianzahl, referenzierte Dateien, Journal/Snapshot, Advisory Lock, Recovery nach abgebrochenem Restore.
- `server/settings.js`, `server/mail.js`, `server/totp.js`, `server/origin-policy.js`: Einstellungen, SMTP (SMTP-Passwort per AES-256-GCM), TOTP, Origin-/Host-Prüfung.
- `server/time-tracking/device-security.js`, `attestation.js`, `admin-access.js`, `break-reminder.js`, `shift-window.js`, `production-config.js`: Gerätesignaturen, Key Attestation, Admin-PIN, Pause-Regeln, Früh-/Spät-Buchung, Produktkonfiguration.
- `public/main-app.js` (1.809 Zeilen): SPA-Logik, Views, Formulare, Tabellen, Filter, Exporte, DMS-/Zeiterfassungsansichten, Client-Logik. Kein Framework, kein Build.
- `android/app/src/main/java/...`: Kotlin-App mit `MainActivity`, `NfcReader`, `SecureTagReader`, `TagIdentity`, `DeviceIdentity`, `TimeTrackingApi`, `OfflineDatabase`, `SyncBatchProcessor`, `SyncWorker`, `UpdateChecker`, `TerminalKeepAliveService`.

### 3.2 Datenhaltung

**Basistabellen (`db/schema.sql`):**

| Tabelle | Zweck |
|---|---|
| `users` | Konten, Rolle (`management`, `admin`, `dispatcher`, `site_lead`, `employee`), Passwort-Hash (scrypt), TOTP, Status, `employee_id`, `site_ids` |
| `sessions` | Sessions mit `sid_hash`, CSRF-Token, `totp_ok`, Ablauf |
| `audit_log` | Allgemeines Audit (Akteur, Aktion, Details JSONB) – **kein Hash-Chain, keine durch Rechte gesperrte Append-Only-Garantie** |
| `employees` | Personal als JSONB in `data`, `number` als Ableitung |
| `customers` | Kunden als JSONB |
| `sites` | Objekte als JSONB, `customer_id` |
| `shifts` | **geplante** Schichten: Objekt, Datum, Start/Ende, Mitarbeiter, JSONB `data` (z. B. Label, Modelle) |
| `absences` | Abwesenheiten je Mitarbeiter/Datum, JSONB |
| `requests` | Urlaub/Wunschfrei-Anträge, Status, JSONB |
| `coverages` | Vertretungen/Zeitliche Objektzuweisungen für Benutzer |
| `change_log` | UI-/Stammdatenänderungen mit Akteur, Grund |
| `change_seen` | „Als gesehen“-Markierungen |
| `settings` | Firmen-/UI-Einstellungen (JSONB, Secrets gestrippt) |
| `meta` | Globaler Versionszähler, Dispatch-/Highlight-Zeitpunkte |
| `schedule_versions` | Archivierte Monatspläne mit Snapshot |
| `server_settings` | Public URL, SMTP-Metadaten, verschlüsseltes SMTP-Passwort |

**Zeiterfassungs-Migrationen (`003`–`011`):**

- `time_tracking_devices`: Terminals mit Objekt, Status, Public Key, Attestation, Sicherheitsstatus, Registrierung/Freigabe/Revocation.
- `time_tracking_tags`: NFC-Ausweise (standard/secure), Objekt/Mitarbeiter, Status.
- `time_tracking_tag_challenges`: Challenge/Proof für sichere Tags.
- `time_tracking_events`: tatsächliche Buchungen (`check_in`, `break_start`, `break_end`, `check_out`) mit Mitarbeiter, Objekt, optionaler Schicht, Gerät, Ausweis, Client-/Server-/effektiver Zeit, Zustand, Status, Quelle; eindeutige `operation_id`.
- `time_tracking_event_corrections`: Korrekturen mit Antrag, Entscheidung, Grund.
- `time_tracking_sync_receipts`: idempotente Antworten je Operation-ID.
- `time_tracking_time_accounts` / `time_tracking_time_account_entries`: Zeitkonten/Überstunden/Urlaub.
- `time_tracking_device_events`, `time_tracking_device_auth_challenges`, `time_tracking_tag_discoveries`: Geräte-/Scan-/Challenge-Logik.
- `009_terminal_geofence` führte eine Radius-Spalte ein; die Standortprüfung wurde zurückgenommen, die Spalte bleibt harmlos.

**DMS-Migration (`013_dms.sql`):** `dms_categories`, `dms_folders`, `dms_documents`, `dms_document_versions` (SHA-256, Originalname, interner Storage-Name), `dms_tags`/`dms_document_tags`, `dms_approvals`, `dms_permissions`, `dms_audit` (append-only per Rechte), `dms_settings`. Dateien liegen außerhalb der Datenbank, nicht im Webroot; DMS-Backup umfasst sie.

**Wichtige Datenmodell-Lücke:**

- `shifts` ist ein **Planungsdatensatz** (Soll/Besetzung), kein operativer Schichtlauf mit Start/Ende/Status/Übergabe.
- `time_tracking_events` sind **tatsächliche Buchungen** an einem Mitarbeiter/Objekt/optionaler Schicht. Sie sind keine Schichtverwaltung und keine Übergabe.
- Es gibt keine einheitliche Entität „Dienstlauf“ mit Schicht-ID, Dienstbeginn/-ende, Status, offenen Vorgängen und Übergabestatus.
- Es gibt keine Entität für Ereignisse/Vorfälle, Rundgänge, Checklisten, Schlüssel, Besucher, Post, Eskalationen oder Tickets.
- `audit_log` und `change_log` sind allgemeine Logs; `dms_audit` ist append-only per DB-Rechte, aber nicht hash-gekettet und nicht für die neue Domäne vorbereitet.

**Migrationskonvention:** `schema.sql` + sortierte `db/migrations/*.sql` beim Start; additive `IF NOT EXISTS`-Migrationen; keine destruktiven Änderungen ohne separaten Plan. `002` (Lizenz) wurde durch `006_remove_license` entfernt. Neue Migrationen müssen versioniert, nachvollziehbar und möglichst rückrollbar sein; für das Wachbuch ist eine additive Reihe ab `014` vorgesehen.

---

## 4. Bestandsaufnahme nach Modulen

Legende: **JA** = vorhanden, **TEIL** = teilweise/anders, **NEIN** = nicht vorhanden.

| Modul / Anforderung | Status | Was vorhanden ist | Was fehlt / Anforderung |
|---|---|---|---|
| Digitales Wachbuch (Einträge, Kategorien, Freitext, Fotos, Anhänge, Suche, Filter, Nachträge, Stornierungen, Historie) | **NEIN** | Keine Wachbuch-Entität. `change_log`/`audit_log` sind nur allgemeine Protokolle; DMS hält Dokumente, aber keine Einträge mit diesen Regeln. | Vollständige Domäne mit serverseitiger Objektzuordnung, Eintrags-ID, Kategorien, Text, Fotos/Anhänge, Nachträgen, Stornierungen mit Begründung, Suche/Filter, Eintragshistorie, Append-only-Korrekturen. |
| Schichtverwaltung (Dienstbeginn/-ende, Status, Schicht-ID, Mitarbeiter, Objekt, Bemerkungen, offene Vorgänge, Übergabestatus, Übersicht; Doppelstarts/-enden, Überschneidungen) | **TEIL** | `shifts` für geplante Dienste; Monatsmatrix, Besetzung, Abwesenheiten, Vertretungen. `time_tracking_events` für tatsächliches Kommen/Gehen/Pause mit Zustandsfolge. | Operativer Schichtlauf mit ID, Beginn/Ende, Status, offenen Vorgängen, Übergabestatus, Übersicht; Plausibilität/Doppelstarts/-enden/Überschneidungen; Verknüpfung Plan ↔ Ist. |
| Digitale Schichtübergabe (offene Ereignisse, Vorkommnisse, Maßnahmen, Störungen, Objektinfo, Dienstanweisungen, Hinweise; Empfänger liest/bestätigt; beide Benutzer, Serverzeiten; keine automatische Gegenzeichnung) | **NEIN** | `change_log`, Zeitkorrekturen, DMS-Freigaben/Notizen; keine Übergabe-Entität. | Übergabe mit Absender/Empfänger, Zeitraum, Status (Entwurf/gesendet/bestätigt/abgelehnt), Items nach Kategorie, Lesen/Bestätigen, Serverzeiten, weder automatische Gegenzeichnung noch automatische Schließung. |
| Ereignis-/Vorfallmanagement (Kategorien, Vorgangsnummer, Objekt, Bereich, Melder, Ereignis-/Erfassungszeit, Beschreibung, Fotos, Maßnahmen, Informierte, Verantwortlicher, Status, Abschluss, Statushistorie) | **NEIN** | `time_tracking_events` sind reine Buchungen; DMS ist Dokumenten-/Freigabemanagement. `audit_log`/`change_log` sind allgemein. | Vollständiges Ereignismodell mit Nummer, Kategorie, Objekt/Bereich, Melder, Zeiten, Beschreibung, Fotos, Maßnahmen, informierte Personen, Verantwortlicher, Status, Abschluss, append-only-Statushistorie, Verknüpfung zu Wachbuch/Tickets. |
| NFC-Wächterkontrolle (objektbezogene Kontrollpunkte, Rundgänge, Soll/Ist, Beginn/Ende, fehlende Punkte, Verspätung, Abweichungen, Historie, Benachrichtigungen, Verknüpfung mit Wachbuch) | **TEIL** | WWP-NFC: Geräte, Tags, Challenge/Proof, Key Attestation, Offline-Queue, Server-autoritative Buchungen, Scan-Log, Doppelscan-Schutz. | Rundgang-/Kontrollpunktdefinitionen, Soll/Ist, Beginn/Ende, fehlende/verspätete Punkte, Abweichungen, Historie, Benachrichtigungen, Verknüpfung mit Ereignis/Wachbuch. **Keine vorhandenen NFC-Patrol-Schnittstellen.** Bestehende Geräte-/Ausweisverwaltung wiederverwenden, keine Parallelnutzung. |
| Dynamische Checklisten (Editor, Fragen, Antworttypen, Pflicht, Kontrollpunkte, Objektvorlagen, Fotopflicht, kritische Antworten → Ereignis, unveränderte Ausfüllungen) | **NEIN** | Nur Begriffe in Doku/QA; keine Checklisten-Tabellen/Logik. | Template-/Versionsmodell, Fragetypen, Pflicht/Foto, Objektzuordnung, Ausführung/Antworten, kritische Antworten → Ereignis, historische Unveränderbarkeit nach Absendung. |
| Digitales Schlüsselbuch (Verzeichnis, Nummer, Objekt, Ausgabe/Rücknahme, Empfänger, Zeitstempel, Bestätigung, Überfälligkeit, Verlust, Historie) | **NEIN** | Nur Key-Management/Keystore/Key Attestation im Android-Kontext; kein Schlüsselverzeichnis. | Schlüsselverzeichnis, Bewegungen (Ausgabe/Rücknahme/Verlust/Übergabe), Empfänger, Bestätigung, Überfälligkeit, Verlustmeldung, append-only-Historie, keine unbemerkte Löschung/Änderung. |
| Besucher-/Fremdfirmenverwaltung (Voranmeldung, Registrierung, Firma, Ansprechpartner, Check-in/out, Ausweise, Sicherheitsunterweisung/Bestätigung, Fremdfirmen, Historie, Datenminimierung/Löschfristen) | **NEIN** | `customers`, `employees`, `sites`, `requests`/`absences` für Personal; keine Besucher-/Ausweislogik. | Besucher-/Fremdfirmenmodell, Voranmeldung, Check-in/out, Ausweise, Unterweisung/Bestätigung, Fremdfirma, Historie, datenminimierte Felder, konfigurierbare Löschfristen. |
| Post-/Paketbuch (Eingang, Empfänger, Absender, Beschreibung, Zeit, Status, Abholung, digitale Bestätigung, Historie) | **NEIN** | „Paket“ nur im Android-Paketnamen-Kontext; keine Postentität. | Sendungsverzeichnis, Status, Abholung/Bestätigung, Historie, Anhänge, Verknüpfung zu Ereignis/Mangel optional. |
| Arbeitsschutz und Alarmierung (kritische Ereignisse, objektbezogene Alarmpläne, Maßnahmenpläne, Verantwortliche, Eskalationsstufen, Zeitabhängige Eskalation, Benachrichtigungen, Dokumentation; Totmannschaltung separat, keine simulierte Notruffunktion) | **TEIL** | Pausen-Erinnerung/auto-Checkout, „stale“-Hinweis nach 8 h, DMS-Freigaben. Keine Alarm-/Eskalationsdomäne. | Konfigurierbare Alarmpläne, Maßnahmenpläne, Verantwortliche, Eskalationsstufen/Timeouts, Benachrichtigungen, Dokumentation; Totmannschaltung nur als separates Projekt, keine simulierte Hardware-/Notruf-Funktion. |
| Eskalationsmanagement (erkennen, Stufen, Zeitabhängigkeit, Benachrichtigungen, Dokumentation) | **NEIN** | Nur Pausen-/Stale-Hinweis und Support-Eskalation in der Anleitung. | Eskalationsrichtlinien, Läufe, Schritte, Zustellungen/Erhalten, Dokumentation, Verknüpfung mit Ereignis/Alarm. |
| Technische Schnittstellen (BMA, EMA, NSL, Facility Management, Wartung, WWP-NFC; konfigurierbar, Auth/Logik/Fehlbehandlung/Ausfallsicherheit; nicht verfügbare nicht als fertig darstellen) | **TEIL** | WWP-NFC native (Terminal/Geräte/Ausweise/Buchungen/Sync), DMS, Mail. Keine BMA/EMA/NSL/FM/Wartungsadapters. | Integrationsschicht/Registry, Adapter/Outbox, Konfiguration je Schnittstelle, Auth/Log/Fehler/Retry/Idempotenz. WWP-NFC vorhanden; die übrigen sind **nicht implementiert** und dürfen nicht als fertig dargestellt werden. |
| Mängel-/Ticketmanagement (Mangel, Fotos, Priorität, Zuständigkeit, Fristen, Status, Weiterleitung, Rückmeldung, Abschluss, Historie, Verknüpfung Ereignis/Wachbuch) | **NEIN** | Nur Support-Ticket-Hinweise in der Anleitung; kein Ticketmodell. | Mangel-/Ticketmodell mit Priorität, Zuständigkeit, Frist, Status, Kommentaren/Weiterleitung, Fotos, Historie, Verknüpfung zu Ereignis/Wachbuch/Schlüssel. |
| Kundenportal (Live-Übersicht, freigegebene Einträge/Ereignisse/Rundgänge, Mängelstatus, Tagesberichte, PDF, Objektauswertungen; serverseitige Prüfung jeder Anfrage; kein IDOR; Freigaben/Widerruf protokolliert) | **NEIN** | DMS hat Personal-/Objektakten und explizite Berechtigungen; kein Kundenrollenkonto/kein Kundenportal. | Kundenkonto/rolle, Freigaben pro Objekt/Datenkategorie, read-only Portal, serverseitige Scope-Prüfung bei jedem Request, PDF-Scope, Audit von Freigabe/Widerruf, Schutz vor IDOR/manipulierten IDs/Links. |
| Berichtswesen/PDF (12 Berichtstypen, Firmeninfo, Objekt, Zeitraum, Erstellungszeit, Berichts-ID, Chronologie, Fotos, Status, Seitenzahlen, Integritätsnachweis, Berichtskopie, Verifikation) | **TEIL** | Zeit-Report/CSV/PDF, Monatsplan-Druck/PDF, DMS; PDFKit vorhanden. | Die 12 geforderten Berichtstypen mit konsistenten Metadaten, Fotos, Seitenzahlen, Berichts-ID, Integritätshash, „Berichtskopie“, Verifikationsendpunkt; noch nicht umgesetzt. |
| Offline-Erfassung/Synchronisation (IndexedDB, lokaler Queue, eindeutige IDs, offline-Kennzeichnung, lokale Gerätezeit, Server-Eingangszeit, Auto-Sync, Konflikte, Fehler, Wiederholung, sichtbarer Status; keine stillschweigende Überschreibung; kritische Freigaben serverseitig) | **TEIL** | Android: Room-Queue, WorkManager, sequenzielle Batch-Sync, Idempotenz, Konflikt-/Fehlerzustände, Gerätewiderruf. Kein Web-Offline. | Browser/IndexedDB-Queue für Wachbuch, eindeutige Client-IDs, lokale vs. Serverzeit, offline-Kennzeichnung, Auto-Sync/Backoff, Konflikterkennung, Retry, sichtbarer Status, serverseitige Bestätigung kritischer Freigaben. |
| Audit-Trail/Integrität (append-only, kryptografische Hashes, Kette, regelmäßige Prüfungen, Schutz vor privilegierten Manipulationen, Korrekturen als Nachträge, Stornierungen mit Grund, Freigaben/Berechtigungen/Admin protokolliert, getrennte Sicherung der Integritätsnachweise) | **TEIL** | `audit_log`, `change_log`, `dms_audit` (per Rechte append-only), Backup/Restore. Keine Hash-Kette/Verifikation für allgemeine oder Wachbuch-Daten. | Neues Append-only-Audit mit Hash-Kette/Prüfsummen, regelmäßige Integritätsprüfung, Schutz durch Rechte/Trigger/separate Rolle, Korrekturen/Stornierungen als Nachträge, Protokollierung von Freigaben/Berechtigungen/Admin-Eingriffen, getrennte Sicherung der Integritätsnachweise. |
| Rollen und Rechte (Wachmann, Schichtführer, Objektleitung, Einsatzleitung, Administrator, Auftraggeber; Lesen/Erstellen/Nachtragen/Prüfen/Freigeben/Exportieren/Verwalten; serverseitig) | **TEIL** | 5 vorhandene Rollen (`management`, `admin`, `dispatcher`, `site_lead`, `employee`), objektbezogene Scopes, DMS-Berechtigungen. | Abbildung der geforderten Gruppen auf vorhandene Rollen (ggf. neue `customer`-Rolle), feinere Module-Rechte, objektbezogene Prüfungen, Kundenfreigaben, keine freie Objektauswahl für normale Wachmänner. |
| Datenschutz und Sicherheit (HTTPS, Verschlüsselung, Dateien, Auth, Sessions, Objektberechtigungen, IDOR/CSRF/XSS/SQLi, sichere PDFs, Sicherheitslog, Löschung/Aufbewahrung, Backup/Restore, EU) | **TEIL** | HTTPS/TLS, scrypt, TOTP, Sessions/CSRF/Origin, Helmet/CSP, Rate-Limit, parametrisierte SQL, XSS-Escaping, DMS-Speicher außerhalb Webroot, Backup/Restore, EU-Server. | Umfassendes Datenschutzkonzept für neue Datenkategorien, konfigurierbare Aufbewahrung/Löschung, Feld-/Datenträgerverschlüsselung wo nötig, DPIA/VVT/AVV, Sicherheitslogging, Penetrationstest/Fieldtest, Schutz vor IDOR in neuen Modulen, Integritätsprüfung. |
| Benutzeroberfläche / Integration (professionell, modern, konsistent, lesbar, Status, intuitive Formulare, schnelle Erfassung, Fehlermeldungen, responsive; rollenspezifisch; Wachpersonal mit wenigen Schritten) | **TEIL** | Bestehende SPA/Design, DMS-/Zeiterfassungsansichten, responsive Layouts, TOTP/Login. | Neue Modulnavigation und -ansichten, schnelle Erfassung, Rollenansichten, Dashboard/Offene-Punkte, Kundenportal, Offline-Status, Barrierefreiheit; keine separate App. |
| DMS-Vorbereitung (spätere DMS-Integration, keine zweite Dokumentenverwaltung, Schnittstellen) | **JA** | DMS ist als fester Modul vorhanden: Dokumente, Versionen, Ordner, Tags, Kategorien, Freigaben, Berechtigungen, Personal-/Objektakten, Fristen, Audit, Backup/Restore. | Abgrenzung Wachbuch-Operationalbelege vs. DMS-Dokumente/Reports; Integration von Reports/Archivierung; keine zweite Ablage; DMS-Berechtigungen/Scope beibehalten. |
| Tests/Browser/Dokumentation (alle Funktionen, Sicherheit, Integration, Browser, Screenshots, Testbericht, 10 Dokumente) | **TEIL** | Umfangreiche bestehende Tests/Doku (siehe §7). Neue Module existieren nicht, daher gibt es keine neuen Tests. | Phase 24/25: Funktionstests, Sicherheitstests, Integrationstests, Browser-/Offline-/NFC-Tests, Screenshots, Test-/Sicherheitsbericht, Architektur-/DB-/API-/Install-/Berechtigungs-/Benutzerhandbücher. |

---

## 5. API- und Schnittstellenbestand

### 5.1 Vorhandene Oberflächen

**Auth/Session:** `POST /api/auth/login`, `GET /api/auth/me`, TOTP-Setup/Verify, `POST /api/auth/logout`. Sessions in `sessions`, Passwort per scrypt, TOTP mit Replay-Schutz/Lockout.

**Stammdaten/Planung:** `GET /api/bootstrap` (berechtigter, gefilterter Zustand), `PATCH /api/state` (transaktional, Versionskonflikt, CSFR/Origin), `POST /api/requests/:id/decision`, `GET /api/archives`, `POST /api/mail/matrices`. Zustand enthält Mitarbeiter, Kunden, Objekte, Schichten, Abwesenheiten, Anträge, Vertretungen, Änderungsprotokoll, Benutzer, Einstellungen, Archivversionen.

**Zeiterfassung:** `/api/time-tracking/bootstrap`, `/devices`, `/tags`, `/nfc/challenge`, `/terminal/*` (Auth, Admin, resolve, book, sync/batch), `/events`, `/corrections`, `/time-accounts`, `/reports/daily|monthly|dashboard`, `/reports/export.csv|pdf`, `/sync/pending/:clientId`. Serverautoritativ: Gerätesperre, Zustandsübergang, Schichtzuordnung, Doppelscan, Idempotenz, Geräte-Attestation, Offline-Receipts.

**DMS:** `/api/dms/overview`, `/documents`, `/documents/:id` (GET/PATCH/POST Version/Restore/Archive/Delete), `/documents/:id/download|preview`, `/folders`, `/tags`, `/categories`, `/approvals`, `/personal-files`, `/site-files`, `/deadlines`, `/customers`, `/contracts`, `/audit`. Jede Datei-/Dokumentanfrage prüft Berechtigung genau für dieses Dokument; vertrauliche Dokumente brauchen eine ausdrückliche Freigabe; Mitarbeiter sehen nur eigene freigegebene Akten.

**Android:** nutzt dieselben `/api/time-tracking`-Endpunkte plus Geräte-/NFC-/Sync-Logik. Keine eigene Benutzerverwaltung; Identifikation über Ausweis/Gerät.

### 5.2 Was für WWP-NFC vorhanden ist – und was fehlt

Vorhandene NFC-/Terminal-Schnittstellen:

- Geräteregistrierung mit Attestation/Challenge, Freigabe/Sperre/Widerruf, Objektzuweisung, Key Rotation.
- Ausweis-Tags (standard/secure), Tag-Challenges, Scan-Log/Entdeckungen.
- Terminal-Authentifizierung (Geräte-Challenge, Methode/Pfad/Body-Hash, 45 s, einmalig), Admin-Ausweis/PIN.
- Auflösung/Buchung (`resolve`, `events/book`) mit Zustandsübergang, Schichtzuordnung, Doppelscan, Objekt-/Mitarbeiterprüfung.
- Offline-Batch (`terminal/sync/batch`) mit Receipts, Konflikten, Gerätewiderruf, Idempotenz.
- Reports/CSV/PDF für Zeitbuchungen, Zeitkonten, Korrekturen.

**Fehlen für Wächterkontrolle:**

- Rundgang-/Kontrollpunktdefinitionen (Objekt, Reihenfolge, Sollzeit, Pflicht, Fotopflicht).
- Rundgangsbeginn/-ende, Ausführung, Checkpoints mit Soll/Ist, fehlende/verspätete Punkte, Abweichungen.
- Rundganghistorie, Benachrichtigungen, Verknüpfung mit Ereignis/Wachbuch.
- Web-/Terminal-UI für Patrols (die App ist eine Kommen/Gehen-/Pause-Kiosk-App).

Diese Schnittstellen sind **nicht vorhanden** und dürfen nicht als fertig dargestellt werden. Für eine Erweiterung ist eine additive API-Ebene vorgesehen (siehe Architekturkonzept), die bestehende Geräte-/Ausweis-/Sync-Infrastruktur wiederverwendet. Keine parallele Geräteverwaltung.

### 5.3 Keine erfundenen APIs in Phase 1

Die im Architekturkonzept genannten Endpunkte sind **Entwurf/Planung**, nicht implementiert. Phase 1 hat keine neuen Routen, Handler, Tabellen oder UI-Funktionen angelegt. Bestehende APIs bleiben unverändert.

---

## 6. Sicherheits- und Betriebsbestand

### 6.1 Vorhandene Sicherheitsmaßnahmen

- HTTPS/TLS via nginx/Caddy; Cookie `Secure` in Produktion, `HttpOnly`, `SameSite=Lax`; Session-Hash statt Roh-SID.
- scrypt-Passwörter, TOTP-Pflicht, Replay-Schutz über TOTP-Counter, Lockout nach 5 Fehlversuchen, Rate-Limit auf Login.
- CSRF (`X-CSRF-Token`) und Same-Origin/Origin-Prüfung für Schreibzugriffe; Helmet/CSP, `X-Powered-By` aus, JSON-Limit, statischer Cache `no-store` für HTML/JS/CSS.
- Parametrisierte SQL; serverseitige Objekt-/Mitarbeiter-Scopes (`scopeFor`, `filterStateForUser`, `scopedSiteIds`); DMS-Dokumentberechtigungen pro Dokument; Zeitstempel/Serverzeit.
- Geräte-Authentifizierung mit Challenge (Methode/Pfad/Body-Hash, 45 s, einmalig), Key Attestation bis zu gepinnten Google-Roots, signierte Tags, Doppelscan-Schutz, Offline-Idempotenz, Gerätewiderruf.
- Backup/Restore inkl. DMS-Dateien, Prüfsummen/Anzahl, Journal/Snapshot, Advisory Lock, Recovery; Audit-Logging; DMS append-only per DB-Rechte.
- Keine Secrets im Frontend; SMTP-Passwort verschlüsselt; Secrets nicht in Logs/Screenshots (Doku).

### 6.2 Lücken/Risiken in der Sicherheits- und Betriebsbasis

- **Allgemeines Audit:** `audit_log`/`change_log` sind nicht hash-gekettet; keine durch DB-Rechte erzwungene Append-Only-Garantie; keine regelmäßige Integritätsprüfung. `dms_audit` ist append-only per Rechte, aber nicht hash-gekettet.
- **Verschlüsselung:** SMTP-Passwort ist verschlüsselt; DMS-Dateien liegen unverschlüsselt auf dem Datenträger (Doku benennt das ausdrücklich); keine flächendeckende Feldverschlüsselung für neue sensible Daten. Datenträgerverschlüsselung/Backup-Verschlüsselung ist Betriebsaufgabe.
- **Rollen:** kein Kundenrollenkonto/kein Kundenportal; feinere Modulrechte nicht modelliert; `site_lead`/`dispatcher`-Semantik ist planungsorientiert. Die neue Domäne braucht eine klare Rollen-/Berechtigungsmatrix.
- **Least Privilege:** DMS-Audit-Trennung ist vorgesehen; in Single-Role-Mode gibt es eine Warnung, keine echte Trennung. Die Produktionsumgebung muss prüfen, ob `MIGRATION_DATABASE_URL`/separare Runtime-Rolle gesetzt ist.
- **Backups:** tägliche verifizierte Backups/Restore-Tests dokumentiert; Offsite-Zweitkopie fehlt; Wiederherstellung nur mit vollständigem Backup (DB+DMS), DB-only-Restore reicht nicht.
- **CI/Tests:** Docker-Job fehlgeschlagen (Healthcheck/Exit 1); lokaler Browserlauf 218/224 mit 6 Zustandsfehlern; 72-h-Hardwaretest nicht ausgeführt; externes Pentest/Feldtest nicht durchgeführt; Samsung per ADB offline. Keine aktuelle Produktionsfreigabe.
- **Doku:** Commit-Referenzen `33c07b` vs. aktuelles `0618e0c`; `Wachtwerk-Pro` als nicht gitinitialisierter Snapshot; teils widersprüchliche/ältere Aussagen. Doku vor nächstem Schritt aktualisieren.
- **Produktion:** `.com/apleona` separat und nicht veränderbar ohne Freigabe; `.de`-Testversion ist die Entwicklungsumgebung. Offsite-Backup und Notfallkonzept sind Betriebsmaßnahmen.

---

## 7. Test- und Qualitätsstand (dokumentiert, nicht erneut ausgeführt)

| Ebene | Dokumentierter Stand | Hinweis |
|---|---|---|
| Backend-Unit/Regression (`npm test`) | 331 bestanden / 329 gesamt / 0 fehlgeschlagen / 2 übersprungen | Laut `docs/TESTING.md`; nicht erneut ausgeführt |
| CI-Backend | 326/326 grün (Lauf `51789700609`, Code `82786c3`) | Docker-Job in späterem Lauf fehlgeschlagen |
| Browser-CI | 224/224 grün (frische Test-DB) | CI-Nachweis, kein Feldtest |
| Browser lokal | 218/224 mit 6 Zustandsfehlern (AB-001–004, DP-003, NG-006) | Doku nennt instabile Selektoren/Klickpfade; CI grün |
| Android-Unit/Build | 42/42 JVM grün; assembleDebug/Release/Lint grün | 16 neue Regressionstests für Offline-Sync |
| Android-Instrumentierung (Emulator) | `SyncOfflineIntegrationTest` 8/8, `OfflineQueueStressTest` 4/4 | Emulator/API 35, nicht Samsung-Hardware |
| Samsung-Hardware | Installation/Start/NFC/Offline früher geprüft; 25.12 keine Hardwaretests; Gerät per ADB/Tailscale offline | 72-h-Test offen |
| Docker/Container | CI-Docker-Job fehlgeschlagen (Healthcheck/Exit 1); Stack nicht lokal gestartet | Aktiver Betrieb per systemd |
| Sicherheit | Gezielte Stichprobe 24/24, XSS-Tests, Auth/CSRF/Origin/Rollen-/Gerätetests; kein ZAP/OWASP-Pentest | Kein externer Pentest/Feldtest |
| Neue Module | keine Tests, weil keine Implementierung | Phase 24 erforderlich |

**Bewertung:** Das bestehende System ist technisch ausgereift und gut dokumentiert, aber der Nachweis für die neuen Anforderungen ist leer. Vor jeder Produktionsfreigabe müssen die neuen Module durch Funktion-, Sicherheits-, Integrations-, Browser- und (wo möglich) Hardware-Tests laufen; bestehende Tests dürfen nicht entfernt oder manipuliert werden.

---

## 8. Risiken, Abhängigkeiten und offene Punkte

### 8.1 Abhängigkeiten zwischen Modulen

- **Stammdaten** `employees`, `sites`, `customers`, `shifts` bilden die Basis für Wachbuch, Schichten, Ereignisse, Rundgänge, Checklisten, Schlüssel, Besucher, Post, Tickets und Reports. Duplikate sind zu vermeiden.
- **Benutzer/Rechte/Sessions** sind Grundlage für alle Schreib-/Freigabe- und Kundenfunktionen.
- **Zeiterfassung/NFC** ist Grundlage für Wächterkontrolle, Offline-Sync und Geräte-/Ausweislogik; neue Patrol-Funktionen müssen sich auf bestehende Geräte/Tags stützen.
- **DMS** ist der zentrale Dokumenten-/Freigabebaustein; Reports und langfristige Belege sollen dorthin geführt werden, nicht in eine zweite Ablage.
- **Backup/Restore und Audit** müssen alle neuen Tabellen/Dateien umfassen; sonst ist ein Restore unvollständig.
- **PDF/Reports** hängen von Stammdaten, Ereignissen, Rundgängen, Checklists, Schlüsseln, Besuchern, Post und Tickets ab.
- **Kundenportal** hängt von Freigaben/Scope und serverseitiger Autorisierung ab; es darf keine separate Datenbank oder Benutzerverwaltung werden.

### 8.2 Risikoübersicht

| Priorität | Risiko | Auswirkung | Maßnahme |
|---|---|---|---|
| P0 | Großer Umfang / zu schnelle Umsetzung | Unvollständige oder gefährliche Änderungen, Regression bestehender Module | Phasen mit abnehmbarem Funktionsumfang, Backup vor Änderung, Tests, keine Fertigbehauptung |
| P0 | Datenmodell: Planung vs. Ist, doppelte Objekt-/Personalzuordnungen | Fehlzuordnungen, Doppelerfassung, historische Verluste | Additive neue Domäne, klare Invarianten, serverseitige Objektzuordnung, Migrations-/Datenaudit, abgeleitete vs. neue Felder trennen |
| P0 | Kundenportal/IDOR | Fremde Daten/PDF-/Dateizugriffe | Jede Anfrage scope-basiert, keine rohen IDs/Secrets, Freigaben/Widerruf auditiert, Tests für fremde IDs/Links |
| P0 | Audit/Integrität nicht durchsetzt | Manipulation nachträglich nicht nachweisbar | Append-only-Rechte/Trigger, Hash-Kette, Verifikation, getrennte Sicherung, Prüfung auch gegen privilegierte Rollen |
| P1 | NFC-Patrol-Erweiterung | Hardware/App-Änderungen, falsche Rundgänge | Bestehende Geräte/Ausweise/Sync nutzen, Patrol-API/UI additiv, Hardware-/Emulatortests, keine simulierte NFC-Funktion |
| P1 | Browser-Offline | Konflikte, doppelte Einträge, verlorene Daten | IndexedDB-Queue, Client-IDs, Idempotenz, Konflikterkennung, Retry, sichtbarer Status, serverseitige Bestätigung |
| P1 | DMS-/Wachbuch-Überlappung | Zweite Dokumentenverwaltung, doppelte Belege | Klare Abgrenzung: DMS für Dokumente/Reports/Freigaben, Wachbuch für Operationaleviden; Verknüpfung/Archivierung, keine zweite Ablage |
| P1 | Integrationen BMA/EMA/NSL/FM | Falsche „fertig“-Darstellung, Fehler im Betrieb | Zuerst vorhandene Schnittstellen prüfen; Adapter/Outbox/Contract-First; nicht verfügbare als offen kennzeichnen |
| P1 | Rollen-/Berechtigungskonzept | Falsche Freigaben, zu viele/wenige Rechte | Mappung auf bestehende Rollen, Module-Rechte, Server-Prüfung, Tests, ggf. neue `customer`-Rolle |
| P2 | PDF-Integrität/Berichtskopie | Nicht nachvollziehbare Reports | Berichts-ID, Zeitstempel, Hash, Seitenzahlen, Verifikationsendpunkt, keine manipulierbaren Metadaten |
| P2 | Testlücken | Fehler bleiben unentdeckt | Phase 24/25 mit Regression, Sicherheit, Integration, Browser, Offline, NFC; bestehende Tests nicht entfernen |
| P2 | Betrieb/Backup/Offsite | Restore-Unfähigkeit, Datenverlust | Verifiziertes Backup vor Änderung, Offsite-Zweitkopie, Restore-Test, Monitoring, Notfallkonzept |
| P3 | Doku/Commit-Konsistenz, alter Snapshot | Fehlinterpretationen | Doku auf aktuellen HEAD aktualisieren, `Wachtwerk-Pro` als historisch markieren |

---

## 9. Fazit Phase 1

Das vorhandene Wachtwerk Pro ist eine solide, große Anwendung für Dienstplanung, Zeiterfassung, NFC-Terminals und DMS. Die technischen Grundlagen für ein integriertes Online-Wachbuch sind teilweise vorhanden (Authentifizierung, Objekt-/Rollenscope, Zeitbuchungen, Geräte/Ausweise, Offline-Sync, DMS, Backup, PDF). Die eigentlichen Wachbuch-Module – insbesondere Schichtübergabe, Ereignis-/Vorfallmanagement, Wächterkontrolle, Checklisten, Schlüsselbuch, Besucher, Post, Eskalation, Tickets, Kundenportal und die vollständige Berichts-/Integritätsschicht – sind **nicht vorhanden**.

Phase 1 ist damit inhaltlich abgeschlossen, sobald die beiden Dokumente geprüft sind. Die Umsetzung darf erst nach Freigabe und nach einem verifizierten Backup beginnen. Es wurde nichts umgesetzt, nichts deployt und keine Daten geändert.

**Offene Entscheidungen für Phase 2** (siehe auch Architekturkonzept, §11):

1. Rollenabbildung: Schichtführer/Einsatzleitung auf `dispatcher`/`management`/`admin` oder zusätzliche Rolle?
2. Kundenportal: neue `customer`-Rolle in `users` oder separates Kundenmodell (ohne doppelte Benutzerverwaltung)?
3. DMS-Grenze: Operationale Fotos/Anhänge im Wachbuch vs. Reports/Belege im DMS; wo archivieren?
4. Umfang der Browser-Offline-Erfassung (nur Einträge oder auch Schichten/Übergaben?).
5. Integrationen: welche BMA/EMA/NSL/FM-Schnittstellen existieren tatsächlich, und welche sind rein zukunftsorientiert?
6. Migrationsstrategie: neue Tabellen ab `014` vs. Erweiterung bestehender JSONB-Strukturen (Empfehlung: neue, klar getrennte Tabellen).
7. Freigabe für den ersten Umsetzungsschritt inkl. Backup-Ziel und Testumgebung.