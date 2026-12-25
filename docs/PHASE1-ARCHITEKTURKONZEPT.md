# Phase 1 – Architekturkonzept Online-Wachbuch & Objektmanagement

**Stand:** 25.12.2026  
**Projekt:** Wachtwerk Pro – Online-Wachbuch & Objektmanagement  
**Bezug:** Bestandsbericht Phase 1, MASTER-IMPLEMENTIERUNGSAUFTRAG Phase 1–24  
**Status:** **Konzept, nicht implementiert.** Es liegen keine Code-, Datenbank-, API- oder UI-Änderungen vor. Alle hier genannten Endpunkte, Tabellen und Flows sind Entwurf/Planung.

---

## 0. Ergebnis in Kürze

Das bestehende Wachtwerk Pro ist ein modularer Monolith (Express + PostgreSQL + Vanilla-JS-SPA + Android-Terminal). Für das Online-Wachbuch empfiehlt sich eine **additive Erweiterung des bestehenden Systems**: ein neues Domänenmodul `server/wachbuch/`, neue additive Migrationen ab `014`, eine eigene SPA-Ansicht/navigation und – wo nötig – eine Erweiterung des Android-Terminals für Rundgänge. Bestehende Module, Stammdaten, Auth, Scopes, DMS, Backup und Zeitfassung werden wiederverwendet, nicht neu gebaut.

Die zentralen Designentscheidungen:

1. **Ein System, keine Parallellösung:** kein separates Wachbuch-Tool, keine zweite Benutzer-, Personen-, Objekt- oder Rechteverwaltung.
2. **Serverseitige Objektzuordnung:** normale Wachmänner wählen kein freies Objekt; die Zuordnung kommt aus Dienst-/Schicht-/Vertretungslogik und wird serverseitig geprüft.
3. **Append-only Korrekturen:** abgeschlossene Einträge werden nicht still verändert; Nachträge, Korrekturen und Stornierungen sind neue Revisionen/Nachweise mit Grund, Akteur und Zeit.
4. **Bestehende Infrastruktur nutzen:** Session/TOTP/CSRF/Origin, Objekt-Scopes, DMS-Berechtigungen, Backup/Restore, PDFKit, Android-Geräte-/Ausweis-/Sync-Logik.
5. **Keine erfundenen Schnittstellen:** WWP-NFC liefert Geräte-/Ausweis-/Buchungs-/Sync-Interfaces; Patrol-/Rundgangs-Interfaces fehlen und sind als Erweiterung zu specifizieren/umsetzen. BMA/EMA/NSL/FM/Wartung sind nicht implementiert und dürfen nicht als fertig gelten.
6. **Datenschutz und Integrität von Anfang an:** Minimierung, konfigurierbare Aufbewahrung/Löschung, Append-only-Audit mit Hash-Kette, serverseitige Autorisierung, sichere PDFs, Offline-Konflikte ohne stillschweigende Überschreibung.

---

## 1. Zielprinzipien

| Prinzip | Bedeutung für die Umsetzung |
|---|---|
| Ein integriertes System | Wachbuch ist fester Bestandteil von Wachtwerk Pro; gleiche Anmeldung, Session, Rollen, Objektbezug, Backup. Keine separate Anwendung. |
| Bestehender Funktionsumfang bleibt | Keine unnötigen Refactorings, keine Änderung bestehender Geschäftslogik ohne technische Notwendigkeit, keine doppelten Verwaltungen. |
| Additiv und reversibel | Neue Tabellen/Routen/UI ergänzen; Migrationen versioniert, idempotent, möglichst rückrollbar; vor Änderungen vollständiges Backup; Expand/Contract. |
| Serverautoritativ | Client kann Zustände/Objekte/Rechte nicht erfinden; alle Prüfungen serverseitig; UI blendet nur aus. |
| Objektzuordnung | Jeder Wachbucheintrag und jede operationale Aktion gehört zu einem autorisierten Objekt; normale Wachmänner keine freie Objektauswahl; Mehrfach-/Fehlan-/Abgelaufenzuordnungen erkannt und dokumentiert. |
| Nachvollziehbarkeit | Einträge, Änderungen, Freigaben, Berechtigungen, Admin-Eingriffe, Übergaben, Eskalationen und Offline-Synchronisation werden mit Akteur, Zeit, Grund und Ergebnis protokolliert. |
| Keine stillschweigenden Verluste | Korrekturen sind Nachträge; Stornierungen mit Begründung; gelöschte/ersetzte Daten bleiben historisch erhalten; keine unbemerkte Löschung von Schlüsselbewegungen/Checklisten. |
| Datenschutz/Minimierung | Nur benötigte Daten; Besucher-/Ausweisdaten sparsam; konfigurierbare Aufbewahrung; Lösch-/Anonymisierungsprozesse; keine Gesundheitsdiagnosen. |
| Offline-sicher | Browser/Android können offline erfassen, aber Server bleibt autoritativ; eindeutige IDs, Idempotenz, Konflikte, Retry, sichtbarer Status; kritische Freigaben serverseitig. |
| Integration ohne Fantasie | Vorhandene Schnittstellen nutzen; fehlende werden dokumentiert und als Erweiterung specifiziert; nicht verfügbare externe Systeme werden nicht als fertig dargestellt. |
| Qualität | Funktion, Sicherheit, Integration, Browser, Offline, NFC-Hardware (sofern verfügbar), Regression; bestehende Tests bleiben grün; keine Testmanipulation. |

**Nicht-Ziele:** keine neue Hauptverwaltung, kein Ersatz für Dienstplanung/Zeiterfassung/DMS, keine simulierte Notruf-/Totmannschaltung, keine erfundenen externen Integrationen, keine reinen Demo-/Platzhalterfunktionen.

---

## 2. Zielarchitektur

### 2.1 Gesamtbild

```text
Browser-SPA (Wachbuch-Ansicht)                 Android-Terminal (Kiosk + ggf. Patrol-Modus)
public/main-app.js / wachbuch.js               MainActivity, NFC, Offline-Queue
        │                                                 │
        │ HTTPS /apleona/api/wachbuch/...                  │ signierte Requests
        ▼                                                 ▼
   nginx TLS ── prefix-proxy ── Express-App (8098)
                                  │
        ┌─────────────────────────┼──────────────────────────┐
        │                         │                          │
 server/index.js            server/wachbuch/*           server/time-tracking/*
 Auth/Session/TOTP/CSRF      Domänenmodul                Geräte/Tags/Buchungen/Sync
 State/Scope/Backup          Services/Repository          + neue Patrol-Schnittstellen
        │                         │                          │
        └──────────── PostgreSQL 16 (additive Tabellen 014+) ┘
                                  │
                 DMS-Dateien, Wachbuch-Attachments, Backups (DB + Dateien)
```

**Modularer Monolith, keine Microservices:** Die neue Domäne bleibt in derselben Express-App/PostgreSQL-Datenbank, um Session, Rechte, Backup und Betrieb nicht zu spalten. Ein separates Service-/Datenbank-System ist erst bei konkretem Bedarf (Last, Isolation, Typische Größe) zu prüfen – nicht voreilig.

### 2.2 Schichten und Verantwortung

| Schicht | Inhalt | Regeln |
|---|---|---|
| Präsentation | SPA-Views, Formulare, Tabellen, PDF-Viewer/Export, Kundenportal, Offline-Banner | Deutsche Labels, bestehendes Design, responsive/accessible, Rollenspalten, keine fachlichen Prüfungen allein im Client |
| API | `/api/wachbuch/...`, ggf. `/api/customer/...`; JSON, Authentifizierung, CSRF, Origin, Rate-Limit, Validierung, Idempotenz, Fehlercodes | Jede schreibende Anfrage: Session + CSRF + Same-Origin/Origin; jede Leseschreibkombination: Scope/Berechtigung; Datei-Endpunkte: authentifiziert + autorisiert + `no-store` |
| Domäne/Services | Objektzuordnung, Schichtlauf, Übergabe, Ereignis, Rundgang, Checkliste, Schlüssel, Besucher, Post, Eskalation, Ticket, Report, Offline, Audit | Use-case-Logik, Transaktionen, Zustandsmaschinen, Idempotenz, Konflikte, Audit im selben Commit wo erforderlich |
| Persistenz | PostgreSQL, neue Tabellen/Indizes/Constraints, ggf. JSONB für flexible Attribute | additive Migrationen, klare FK/Restrict, kein stilles Löschen, Append-only-Tabellen, Zeitstempel `timestamptz` |
| Dateien | Wachbuch-Attachments, PDF-Berichte, ggf. DMS-Integration | außerhalb Webroot, interne Namen, SHA-256, MIME/Größenlimits, autorisiert herunterladen, Backup inklusive |
| Integrationen | WWP-NFC, optional externe Systeme | Adapter/Outbox, konfigurierbar, Auth/Log/Fehler/Retry/Idempotenz; keine erfundenen Endpunkte |
| Betrieb | Backup/Restore, Migration, Monitoring, Audit-Verifikation | vor Änderungen Backup, Restore-Test, Log ohne Secrets, Offsite-Zweitkopie |

### 2.3 Wiederverwendung vs. Neuanlage

**Wiederverwendet:**

- Express 5, Helmet/CSP, Rate-Limit, JSON-Parsing, Fehlerhandling aus `server/index.js`.
- Session/TOTP/CSRF/Origin-Prüfung (`requireSession`, `requireCsrf`, `requireSameOrigin`, `origin-policy`).
- `scopeFor`/`filterStateForUser`-Denkweise; für die neue Domäne ein eigener, expliziter Scope-Resolver mit Objekt-/Mitarbeiter-/Kunden-Scope.
- Bestehende Stammdaten `employees`, `sites`, `customers`, `shifts`, `coverages`, `users`; keine neuen Personen-/Objektkonten.
- Zeitbuchungen/`time_tracking_events` für Ist-Zeit/Status; neue Schichtlauf- und Übergabe-Entitäten verknüpfen, statt Planung und Ist zu duplizieren.
- Android-Geräte-/Ausweis-/Attestation-/Offline-Sync-Logik; neue Patrol-Funktionen nutzen bestehende Geräte, Tags und Sync-Receipts.
- DMS für Dokumente, Versionen, Freigaben, Berechtigungen, Personal-/Objektakten, Audit und Backup; Reports/Belege sollen dorthin archiviert werden, wo langfristige Ablage/Versionierung gewünscht ist.
- `server/backup.js` für DB+DMS; Wachbuch-Attachments/PDF müssen in dieselbe Backup-Ablage und Restore-Prüfung eingebunden werden.
- PDFKit für Berichte; vorhandene PDF-/Exportmuster.
- Bestehende Tests/CI-Struktur; neue Tests in `test/`, `tests/browser/`, Android-Tests.

**Neu:**

- Domänenmodul `server/wachbuch/` (Router, Services, Repository/Queries, Validierung, Datei-/PDF-/Audit-Untermodul).
- Datenbanktabellen/Indizes/Constraints ab Migration `014` (siehe §4).
- SPA-Ansicht/navigation ggf. `public/wachbuch.js`/CSS; bestehendes Design weiternutzen.
- Rollen-/Berechtigungserweiterung: mindestens Kundenrolle/Scope, ggf. feinere Modulrechte.
- Web-Offline-Modul (IndexedDB, Sync-Status, Konfliktlogik) und ggf. Service Worker für App-Shell.
- NFC-Patrol-Erweiterung: Backend-Endpunkte/Service, Terminal-UI/Ablauf, ggf. Android-Tests; bestehende Geräte-/Ausweisverwaltung bleibt.
- Integrations-/Outbox-Modul für zukünftige Schnittstellen; WWP-NFC ist native, die übrigen sind nicht implementiert.
- Kundenportal-Ansicht/Scope-Logik; keine separate Anmeldung, sondern bestehende Auth mit neuer Rolle/Scope.

### 2.4 Wichtige Architekturentscheidungen

1. **Neue Tabellen statt einer riesigen JSONB-Erweiterung.** Die bestehende `state`-JSONB-Logik ist gut für Stammdaten/Planung, aber die Wachbuch-Domäne braucht zusammenhängende, filterbare, nachvollziehbare Daten (Ereignisse, Statushistorien, Checkpoints, Antworten, Bewegungen). Neue Tabellen erlauben Constraints, Indizes, Audit und klare Berechtigungen.
2. **Planung und Ist trennen, aber verknüpfen.** `shifts` bleibt Planung; `wachbuch_shifts` ist der operativ durchgeführte Dienstlauf (optional mit `plan_shift_id`). `time_tracking_events` bleibt die tatsächliche Zeitbuchung. Der Schichtlauf kann mehrere Buchungen/Übergaben enthalten; keine doppelte Stundenerfassung.
3. **Append-only für relevante Historie.** Einträge: Original bleibt; Korrektur = neue Revision/Nachträg mit `supersedes_id`; Storno = eigener Zustand mit Grund, nicht Löschung. Ereignisstatus: Historie-Tabelle. Checkliste-Ausführung nach Absendung unveränderlich; Templatewechsel erzeugt neue Version. Schlüsselbewegungen: append-only.
4. **Objektzuordnung als eigene effekt-datierte Domäne.** `wachbuch_object_assignments` aus Dienst-/Schicht-/Vertretungs-/Temporärzuweisungen ableiten; serverseitig gültig von `valid_from` bis `valid_to`; Mehrfachzuweisungen, Lücken und Abgelaufene werden erkannt und gemeldet. Der Client sendet kein freies `siteId` für normale Wachmänner; der Server leitet es aus der Autorisierung ab (oder lehnt eine abweichende Angabe ab).
5. **Audit als eigenes, append-only-Modul.** `wachbuch_audit` (bzw. ein gemeinsames Append-only-Audit für neue Domänen) mit `prev_hash`, `hash`, Aktor, Aktion, Entität, Ergebnis, Grund, Request-ID, vorherige/nachfolgende Hashes. Runtime-Rolle nur INSERT/SELECT; Migrations-/Owner-Rolle verwaltet Struktur; periodic verification; Schutz vor UPDATE/DELETE/TRUNCATE; Backup der Hashes. Bestehende `audit_log`/`change_log` bleiben für bestehende Module; die neue Domäne nutzt das neue Muster, damit keine bestehende Logik gebrochen wird.
6. **DMS-Grenze.** DMS = Dokumente, Versionen, Freigaben, langfristige Akten/Reports. Wachbuch = operative Einträge/Ereignisse/Rundgänge/Checklisten/Übergaben; Fotos/Anhänge sind operationale Belege. Für Berichte/Archivierung gibt es eine klare Route nach DMS; keine zweite Dateiablage. Falls ein Wachbuch-Beleg langfristig verwahrt werden soll, wird er als DMS-Dokument/Version angelegt (oder verknüpft), nicht stillschweigend dupliziert.
7. **Kundenportal als Scope, nicht als zweite DB.** Neue Kundenkonten/Rolle in `users` (oder ein explizites Kundenmodell, das bestehende Auth/Session nutzt), mit `customer_id`/`site_ids` und Freigabestellen. Jede Abfrage, jedes PDF, jede Datei und jede Suche wird scope-geprüft; IDOR-/Manipulationstests sind Pflicht. Freigaben/Widerrufe werden auditiert.
8. **Integrationen als Adapter/Outbox.** WWP-NFC ist native. Für BMA/EMA/NSL/FM/Wartung: Konfigurations-/Registry-Modul, Adapter, idempotente Nachrichten, Outbox/Retry, Auth/Logging/Fehlerstatus. Nicht verfügbare Schnittstellen bleiben „offen/geplant“; keine fertigen Endpunkte/Status behaupten.
9. **Offline zuerst serverseitig.** Web-IndexedDB-Queue mit Client-Operation-IDs, Payload-Hashes, lokaler Zeit und separater Server-Eingangszeit; Sync-Batch mit Receipts; Konflikte (z. B. parallele Korrekturen, gerätegebundene Aktionen) werden nicht stillschweigend überschrieben. Kritische Freigaben/Admin-Aktionen erfordern serverseitige Bestätigung; Offline-Kennzeichnung bleibt sichtbar.
10. **Keine fertigen Funktionen ohne Nachweis.** UI zeigt unimplementierte Module nicht als aktive Schaltflächen; falls eine Phase noch nicht steht, wird sie explizit als „noch nicht verfügbar“ ausgewiesen (nach Auftrag: keine Platzhalter-Schaltflächen, keine vortäuschende Funktionalität).

---

## 3. Module und Grenzen

| Modul | Verantwortung | Kern-Daten (Entwurf) | Schnittstellen/Integration | Rollen (Grundprinzip) |
|---|---|---|---|---|
| Objektzuordnung | Automatische, serverseitige Zuordnung von Wachpersonal zu gültigen Objekten; Mehrfach-/Lücken-/Abgelaufen; Änderungshistorie | `wachbuch_object_assignments`, `wachbuch_assignment_changes` | `employees`, `sites`, `shifts`, `coverages`, Zeitbuchungen; alle Module | Wachmann: nur zugewiesene Objekte; Schichtführer/Objektleitung/Einsatzleitung: weiterreichend |
| Digitales Wachbuch | Einträge, Kategorien, Freitext, Fotos/Anhänge, Suche/Filter, Nachträge, Stornierungen, Historie | `wachbuch_entries`, `wachbuch_entry_revisions`, `wachbuch_attachments`, `wachbuch_categories` | Stammdaten, Schichtlauf, Ereignisse, Tickets, DMS-Archivierung; Reports | Wachmann: eigene/zugewiesene Einträge anlegen/nachtragen; Prüfer/Freigeber: Prüfen/Freigeben; Admin: Verwalten |
| Schichtverwaltung | Operative Schichtläufe: Beginn/Ende, Status, ID, Mitarbeiter, Objekt, Bemerkungen, offene Vorgänge, Übergabestatus, Übersicht; Doppel-/Überschneidungsprüfung | `wachbuch_shifts`, `wachbuch_shift_status_history` | `shifts` (Planung), `time_tracking_events`, Objektzuordnung, Übergabe, Ereignisse | Schichtführer/Objektleitung/Einsatzleitung: Verwaltung; Wachmann: eigener Dienst/Start/Ende |
| Schichtübergabe | Vollständige Übergabe: offene Ereignisse, Vorkommnisse, Maßnahmen, Störungen, Objektinfo, Dienstanweisungen, Hinweise; Empfänger liest/bestätigt; beide Benutzer, Serverzeiten; keine automatische Gegenzeichnung | `wachbuch_handovers`, `wachbuch_handover_items`, `wachbuch_handover_reads` | Schichtlauf, Ereignisse, Maßnahmen, Tickets, Checklisten; Benachrichtigung | Absender/Empfänger; Prüfer/Freigeber optional; kein automatischer Bestätigungsvorgang |
| Ereignis-/Vorfallmanagement | Kategorien, Vorgangsnummer, Objekt/Bereich, Melder, Zeiten, Beschreibung, Fotos, Maßnahmen, Informierte, Verantwortlicher, Status, Abschluss, Statushistorie | `wachbuch_events`, `wachbuch_event_measures`, `wachbuch_event_persons`, `wachbuch_event_status_history`, `wachbuch_event_attachments` | Wachbuch, Schichtlauf, Rundgang-Abweichungen, Checklisten, Tickets, Reports, Eskalation | Einsatzleitung/Objektleitung/Schichtführer: Erstellen/Verwalten; Wachmann: Melden (je nach Recht); Prüfer: Freigeben |
| NFC-Wächterkontrolle | Objektbezogene Kontrollpunkte, Rundgänge, Soll/Ist, Beginn/Ende, Checkpoints, fehlende/verspätete Punkte, Abweichungen, Historie, Benachrichtigungen, Verknüpfung | `wachbuch_patrols`, `wachbuch_patrol_points`, `wachbuch_patrol_executions`, `wachbuch_patrol_checkpoints`, `wachbuch_patrol_deviations` | WWP-NFC-Geräte/Tags/Attestation/Offline-Sync; Zeitbuchungen; Ereignisse; Reports | Schichtführer/Objektleitung/Einsatzleitung: Definitionen/Review; Wachmann: Rundgang/Checkpoints; Admin: Geräte/Berechtigungen |
| Dynamische Checklisten | Editor, Fragen/Antworttypen, Pflicht/Foto, Objektvorlagen, Kontrollpunkte, kritische Antworten → Ereignis, unveränderte Ausfüllungen | `wachbuch_checklists`, `wachbuch_checklist_questions`, `wachbuch_checklist_runs`, `wachbuch_checklist_answers`, `wachbuch_checklist_events` | Objekt/Kontrollpunkte, Ereignisse, Rundgänge, Reports; DMS-Archivierung | Objektleitung: Editor/Verwaltung; Wachmann: Ausführung; Einsatzleitung: Review/Freigabe |
| Digitales Schlüsselbuch | Verzeichnis, Nummer, Objekt, Ausgabe/Rücknahme/Verlust/Übergabe, Empfänger, Zeitstempel, Bestätigung, Überfälligkeit, Historie | `wachbuch_keys`, `wachbuch_key_movements`, `wachbuch_key_holders` | Objekte, Personal, Ereignisse/Verlust, Reports; DMS-Archivierung | Objektleitung/Admin: Verwalten; Wachmann: Ausgabe/Rücknahme mit Bestätigung; Einsatzleitung: Übersicht |
| Besucher-/Fremdfirmenverwaltung | Voranmeldung, Registrierung, Firma/Ansprechpartner, Check-in/out, Ausweise, Unterweisung/Bestätigung, Fremdfirmen, Historie, Minimierung/Löschung | `wachbuch_visitors`, `wachbuch_visitor_badges`, `wachbuch_visitor_briefings`, `wachbuch_guest_companies` | Personal/Objekte, Ereignisse, Tickets, Reports; Datenschutz/Löschung | Objektleitung/Empfang: Registrierung/Check-in; Wachmann: ggf. Check-in; Admin: Verwaltung/Löschung |
| Post-/Paketbuch | Sendungseingang, Empfänger/Absender, Beschreibung, Zeit, Status, Abholung, digitale Bestätigung, Historie | `wachbuch_post`, `wachbuch_post_events` | Objekte/Personal, Ereignisse/Mängel optional, Reports | Empfang/Objektleitung: Eingang/Abholung; Wachmann: ggf. Eingang; Admin: Übersicht |
| Arbeitsschutz/Alarmierung | Kritische Ereignisse, objektbezogene Alarm-/Maßnahmenpläne, Verantwortliche, Eskalationsstufen, Zeitabhängigkeit, Benachrichtigungen, Dokumentation; Totmannschaltung separat | `wachbuch_alarm_plans`, `wachbuch_escalation_policies`, `wachbuch_escalation_runs`, `wachbuch_escalation_steps`, `wachbuch_alarm_documentation` | Ereignisse, Tickets, Benachrichtigungen/External-Adapter, Reports; keine simulierte Notruffunktion | Einsatzleitung/Admin: Pläne/Eskalation; Objektleitung/Schichtführer: Auslösung/Dokumentation |
| Technische Schnittstellen | BMA/EMA/NSL/FM/Wartung/WWP-NFC: konfigurierbare Adapter, Auth, Logik, Fehler, Ausfallsicherheit, Idempotenz | `wachbuch_integrations`, `wachbuch_integration_messages`, ggf. Outbox | WWP-NFC native; externe Systeme optional; Reports/Logs | Admin: Konfiguration/Status; Einsatzleitung: Fehler/Doku |
| Mängel-/Ticketmanagement | Mangel, Fotos, Priorität, Zuständigkeit, Fristen, Status, Weiterleitung, Rückmeldung, Abschluss, Historie, Verknüpfung | `wachbuch_tickets`, `wachbuch_ticket_comments`, `wachbuch_ticket_history` | Ereignisse, Wachbuch, Schlüssel, Besucher, Reports | Objektleitung/Wartung: Zuständigkeit; Wachmann: Meldung; Einsatzleitung: Priorität/Freigabe |
| Kundenportal | Live-Übersicht, freigegebene Einträge/Ereignisse/Rundgänge, Mängelstatus, Tagesberichte, PDF, Objektauswertungen; Scope bei jeder Anfrage | `wachbuch_customer_shares`, `wachbuch_customer_share_events`, ggf. `wachbuch_reports` | Bestehende Auth/Session, DMS/Reports, PDF; keine separate DB | Auftraggeber: read-only freigegebene Daten; Admin: Freigabe/Widerruf |
| Berichte/PDF | 12 Berichtstypen, Firmeninfo, Objekt, Zeitraum, Erstellungszeit, Berichts-ID, Chronologie, Fotos, Status, Seitenzahlen, Integritätsnachweis, Berichtskopie, Verifikation | `wachbuch_reports`, `wachbuch_report_versions`/`report_files`, `wachbuch_report_verifications` | DMS-Archivierung, alle Domänen, PDFKit, Kundenportal | Rollen je Bericht/Export; Admin: Einstellungen/Integrität |
| Offline/Synchronisation | IndexedDB/Queue, eindeutige IDs, offline-Kennzeichnung, lokale vs. Serverzeit, Auto-Sync, Konflikte, Fehler/Retry, sichtbarer Status | Client: IndexedDB; Server: `wachbuch_offline_operations`/Receipts | Browser/Android, bestehende Sync-Muster, API | Alle Rollen; kritische Freigaben serverseitig |
| Audit/Integrität | Append-only, Hash-Kette, regelmäßige Prüfung, Schutz vor privilegierter Manipulation, Korrekturen/Stornierungen, Freigaben/Berechtigungen/Admin, getrennte Sicherung | `wachbuch_audit`, `wachbuch_audit_verifications` | Alle Module, Backup/Restore, DMS-Audit | Admin/Prüfer: Verifikation; keine normale Löschung |
| DMS-Anbindung | Keine zweite Dokumentenverwaltung; Reports/Belege archivieren/verknüpfen; DMS-Berechtigungen/Scope | DMS-Tabellen/Dateien + Verknüpfungen | DMS-Router/Storage/Backup, PDF, Kundenportal | DMS-Berechtigungen + Rollen |

---

## 4. Datenmodell Ziel

### 4.1 Grundsätze

- **Additive Migrationen** ab `014_wachbuch_core.sql` (und Folgewellen); `IF NOT EXISTS`, versionierte Dateien, keine destruktiven Änderungen an bestehenden Tabellen ohne separaten Plan/Rollback.
- **Serverzeit ist verbindlich** (`timestamptz`, `now()`/Server-API); Clientzeit wird separat gespeichert (`client_time`, `device_time`, `offline_flag`) und nicht als verbindlicher Zeitpunkt behandelt.
- **IDs:** UUID/ULID für Domänenobjekte; lesbare Nummern nur für Vorgänge/Ereignisse/Reports (eindeutig, formatiert, nicht als Geheimnis).
- **Beziehungen:** FK auf bestehende `employees`, `sites`, `customers`, `shifts`, `users` mit `ON DELETE RESTRICT` wo historische Aufbewahrung nötig; keine stillen Löschungen. Für Löschung/Aufbewahrung: Status/`deleted_at`/Anonymisierung je Kategorie.
- **Keine doppelten Stammdaten:** Personen/Objekte/Kunden bleiben in bestehenden Tabellen; Wachbuch referenziert sie.
- **JSONB sparsam:** flexibel nur für optionale Attribute/Ansichten; Kernfaktoren (Zeit, Objekt, Mitarbeiter, Status, Typ) als Spalten für Index/Prüfung.
- **Zeitzone:** `Europe/Berlin` für Anzeige/Business-Datum; UTC/`timestamptz` im Storage; Overnight-Schichten klar behandeln.

### 4.2 Zentrale neue Tabellen (Auswahl, nicht vollständiges DDL)

**Objektzuordnung**

- `wachbuch_object_assignments`: `id`, `employee_id`, `site_id`, `source` (`shift`, `coverage`, `temporary`, `manual_privileged`), `valid_from`, `valid_to`, `status`, `reason`, `created_by`, `created_at`, `supersedes_id`.
- `wachbuch_assignment_changes`: append-only Änderungsgeschichte (Aktor, Zeit, alt/neu, Grund).
- Invarianten: keine überlappenden aktiven Zuordnungen für denselben Mitarbeiter/Objektzeitraum ohne bewusste Ausnahme; Lücken/Mehrfachzuweisungen werden als Anzeige/Alarm erfasst, nicht still gefüllt.

**Wachbuch**

- `wachbuch_entries`: `id`, `entry_no` (optional/formatiert), `site_id`, `employee_id`, `shift_id` (optional), `category_id`, `entry_type`, `title`, `text`, `occurred_at` (Ereigniszeit), `recorded_at` (Server-Erfassung), `created_by`, `status` (`active`, `amended`, `cancelled`), `revision`, `supersedes_id`, `cancelled_reason`, `source` (`web`, `android`, `offline`, `api`), `device_id`/`tag_id` (optional), `client_operation_id` (Idempotenz), `created_at`, `updated_at`, `schema_version`, `integrity_hash`.
- `wachbuch_entry_revisions`: append-only Nachträge/Korrekturen (Revision, Zeit, Akteur, Grund, geänderte Felder/Hash, vorherige Revision).
- `wachbuch_attachments`: `id`, `entry_id`/`event_id`/polymorpher Kontext (besser explizite Tabellen oder `entity_type`/`entity_id`), `storage_name`, `original_name`, `mime_type`, `size_bytes`, `sha256`, `uploaded_by`, `created_at`, `kind` (`photo`, `document`, `signature`).
- `wachbuch_categories`: `id`, `code`, `name`, `scope`, `sort_order`, `active`.
- Regel: abgeschlossene Einträge werden nicht direkt UPDATE/DELETE; Korrektur/Storno erzeugt neuen Nachweis. DB-Rechte/Trigger für Append-only wo möglich.

**Schicht/Übergabe**

- `wachbuch_shifts`: `id`, `plan_shift_id` (optional), `site_id`, `employee_id`, `starts_at`, `ends_at`, `status` (`planned`, `active`, `completed`, `cancelled`, `interrupted`), `shift_code`/`label`, `notes`, `handover_status` (`none`, `requested`, `confirmed`, `declined`), `opened_at`, `closed_at`, `created_by`, `updated_at`, `version`.
- `wachbuch_shift_status_history`: append-only Statuswechsel mit Akteur/Zeit/Grund.
- `wachbuch_handovers`: `id`, `from_shift_id`, `to_shift_id`, `from_employee_id`, `to_employee_id`, `site_id`, `period_start/end`, `status` (`draft`, `submitted`, `confirmed`, `declined`), `submitted_by/at`, `confirmed_by/at`, `declined_by/at/reason`, `notes`, `created_at`, `updated_at`, `hash`.
- `wachbuch_handover_items`: `handover_id`, `category` (`open_events`, `incidents`, `open_measures`, `technical_faults`, `object_info`, `instructions`, `other`), `title`, `description`, `related_event_id`, `related_entry_id`, `status`, `sort_order`.
- `wachbuch_handover_reads`: `handover_id`, `employee_id`, `read_at`, `confirmed_at`, `note`; explizit keine automatische Gegenzeichnung.

**Ereignisse**

- `wachbuch_events`: `id`, `incident_no` (eindeutig), `site_id`, `area`, `reporter_employee_id`, `event_category`, `event_time`, `recorded_at`, `description`, `status`, `priority`, `responsible_user_id`, `closure_note`, `created_by`, `updated_at`, `version`.
- `wachbuch_event_measures`: `id`, `event_id`, `title`, `description`, `responsible_user_id`, `due_at`, `status`, `completed_at`, `created_by`.
- `wachbuch_event_persons`: `event_id`, `person_user_id`/`person_label`, `role` (`informed`, `responsible`, `contact`), `notified_at`.
- `wachbuch_event_status_history`: append-only Statuswechsel mit Grund/Akteur/Zeit.
- `wachbuch_event_attachments` oder gemeinsames Attachment-Modell.

**Rundgänge/NFC**

- `wachbuch_patrols`: `id`, `site_id`, `name`, `status` (`draft`, `active`, `closed`), `assigned_employee_id` (optional), `planned_start/end`, `actual_start/end`, `created_by`, `version`.
- `wachbuch_patrol_points`: `id`, `patrol_id` oder `site_id`+Code, `code`, `name`, `location` (Text/Koordinaten), `required`, `sort_order`, `expected_tolerance_minutes`, `photo_required`, `active`.
- `wachbuch_patrol_executions`: `id`, `patrol_id`, `employee_id`, `device_id`, `started_at`, `completed_at`, `status`, `deviation_count`, `hash`, `created_by`.
- `wachbuch_patrol_checkpoints`: `execution_id`, `patrol_point_id`, `planned_at`, `actual_at`, `result` (`ok`, `missing`, `late`, `deviation`, `photo_required`), `note`, `photo_attachment_id`, `deviation_id`, `created_by`.
- `wachbuch_patrol_deviations`: `id`, `execution_id`, `checkpoint_id`, `type`, `severity`, `description`, `status`, `escalated_event_id`.
- Verknüpfung zu `wachbuch_events` bei kritischen Abweichungen; Benachrichtigungen über Adapter/Outbox.

**Checklisten**

- `wachbuch_checklists`: `id`, `site_id` (null = allgemein), `name`, `version`, `status` (`draft`, `active`, `retired`), `created_by`, `updated_at`.
- `wachbuch_checklist_questions`: `id`, `checklist_id`, `type` (`single`, `multi`, `text`, `number`, `date`, `time`, `photo`, `signature`), `required`, `options` JSONB, `photo_required`, `min/max`, `sort_order`, `active`.
- `wachbuch_checklist_runs`: `id`, `checklist_id/version`, `site_id`, `employee_id`, `shift_id`/`execution_id` (optional), `status` (`draft`, `submitted`, `approved`), `started_at`, `submitted_at`, `approved_by/at`, `source`.
- `wachbuch_checklist_answers`: `run_id`, `question_id`, `value` JSONB, `photo_attachment_id`, `is_deviation`, `critical`, `created_at`.
- `wachbuch_checklist_events`: automatisch erzeugte Ereignis-ID bei kritischen Antworten (mit Bezug).
- Regel: nach `submitted` unveränderlich; Template-Änderungen erzeugen neue `checklist`/Version, alte Runs behalten ihre Version.

**Schlüssel**

- `wachbuch_keys`: `id`, `key_number` (eindeutig), `title`, `site_id`, `location`, `status` (`in_stock`, `issued`, `lost`, `retired`), `current_holder_employee_id`, `notes`.
- `wachbuch_key_movements`: `id`, `key_id`, `movement_type` (`issue`, `return`, `loss`, `report_loss`, `transfer`), `issued_to_employee_id`, `returned_by_employee_id`, `occurred_at`, `recorded_by`, `condition`, `reason`, `signature_attachment_id`, `created_at`. Append-only; Korrekturen als neue Bewegung mit Grund.
- Überfälligkeit: Rückgabe-Frist je Schlüssel/Objekt konfigurierbar; Verlustmeldung setzt Status/Report, nicht Löschung.

**Besucher/Post**

- `wachbuch_visitors`: `id`, `type` (`visitor`, `guest_company`, `contractor`), `first_name`/`last_name` oder `company_name`, `company_id` (optional, verlinkt `customers`), `contact_person`, `email`/`phone` (optional, minimiert), `host_employee_id`, `host_site_id`, `purpose`, `check_in_at`, `check_out_at`, `status`, `guide_employee_id`, `briefing_status`, `badge_id`, `notes`, `deletion_due_at`, `created_by`.
- `wachbuch_visitor_badges`: `id`, `visitor_id`, `badge_number`, `issued_at`, `returned_at`, `status`, `attachment_id`.
- `wachbuch_visitor_briefings`: `visitor_id`, `briefing_type`, `acknowledged_by/at`, `version`, `signature_attachment_id`.
- `wachbuch_guest_companies`: `id`, `customer_id`/`site_id`, `company_name`, `contact`, `valid_from/to`, `notes`.
- `wachbuch_post`: `id`, `tracking_no`, `sender`, `recipient`, `description`, `received_at`, `status` (`received`, `collected`, `cancelled`), `collected_by_employee_id`, `collected_at`, `confirmation_attachment_id`, `notes`; `wachbuch_post_events` für Statushistorie.
- Datenschutz: minimale Felder, keine unnötigen ID-Kopien, konfigurierbare Löschfristen, Anonymisierung/Deletion als Prozess, Audit der Löschung.

**Eskalation/Arbeitsschutz**

- `wachbuch_alarm_plans`: `id`, `site_id`, `name`, `event_categories`/`priority`, `responsible_user_id`, `measures` JSONB, `active`.
- `wachbuch_escalation_policies`: `id`, `site_id`, `name`, `trigger` JSONB, `steps` JSONB (Level, Delay, Empfänger/Rollen, Kanal, Acknowledgement), `active`.
- `wachbuch_escalation_runs`: `id`, `policy_id`, `event_id`, `started_at`, `current_level`, `status`, `created_by`.
- `wachbuch_escalation_steps`: `run_id`, `level`, `scheduled_at`, `attempted_at`, `result` (`sent`, `failed`, `acknowledged`, `expired`), `recipient`/`channel`, `message_id`, `documentation`.
- `wachbuch_alarm_documentation`: Run/Step-Doku, Auslöser, Entscheidung, Zeiten.
- Totmannschaltung: separates Projekt/Hardware; keine simulierte Notruffunktion. Die Architektur kann Notfallkanäle vorbereiten, aber keine Hardware-/Funktionsbehauptung.

**Tickets/Mängel**

- `wachbuch_tickets`: `id`, `ticket_no`, `site_id`, `category`, `priority`, `status`, `reporter_employee_id`, `assignee_user_id`, `created_at`, `due_at`, `description`, `resolution`, `closed_at`, `linked_event_id`, `linked_entry_id`.
- `wachbuch_ticket_comments`, `wachbuch_ticket_history`; Fotos als Attachments; Verknüpfung zu Ereignis/Wachbuch/Schlüssel.

**Kundenportal**

- `wachbuch_customer_shares`: `id`, `customer_id`, `site_id` (null = alle Objekte des Kunden), `scope` JSONB (`entries`, `events`, `patrols`, `reports`, `tickets`, `visitors`? – datenschutzrechtlich prüfen), `user_id` (Kundenkonto, optional), `granted_by/at`, `revoked_by/at`, `reason`, `expires_at`.
- `wachbuch_customer_share_events`: auditierte Freigabe/Widerruf/Änderung.
- Kundenkonto: bestehende `users` mit neuer Rolle `customer` und `customer_id`/`site_ids` (Migration der Check-Constraint) oder explizites Kundenmodell, das bestehende Auth/Session nutzt. Keine separate Benutzerverwaltung.

**Offline/Integrität**

- `wachbuch_offline_operations`: `id`/`client_operation_id` (eindeutig), `entity_type`, `entity_id`, `payload_hash`, `client_time`, `device_id` (optional), `server_received_at`, `status` (`accepted`, `duplicate`, `rejected`, `conflict`), `conflict_reason`, `server_response_hash`, `created_at`.
- `wachbuch_audit`: `id`, `at`, `actor_id`, `action`, `entity_type`, `entity_id`, `result`, `reason`, `request_id`, `ip_hash`/`user_agent_hash` (optional), `before_hash`, `after_hash`, `prev_hash`, `hash`, `schema_version`.
- `wachbuch_audit_verifications`: Prüfungslauf, Zeit, Status, abweichende IDs, Details.
- `wachbuch_reports`: `id`, `report_type`, `site_id`, `period_start/end`, `filters` JSONB, `status` (`generated`, `failed`), `report_no`, `generated_by/at`, `file_storage_name`, `sha256`, `page_count`, `schema_version`, `integrity_hash`.
- `wachbuch_report_verifications`: report_id, verified_by/at, result, method.

### 4.3 Migrations und Rollout der Datenbank

- **Migration 014:** Kerntabellen Objektzuordnung, Wachbuch, Schicht, Übergabe, Ereignis, mit Indizes/Constraints/Initialdaten (Kategorien, ggf. Rollen/Berechtigungen).
- **015:** Rundgänge/NFC, Checklisten, Schlüssel, Besucher, Post.
- **016:** Eskalation, Integrations-/Outbox-, Tickets, Kundenfreigaben, Reports, Offline-Audit.
- Jede Migration: `BEGIN`/`COMMIT` wo sinnvoll, `IF NOT EXISTS`, keine löschenden `ALTER`/`DROP` ohne separaten Plan; Rückweg über Backup oder gezieltes Contra-Update (nicht automatisch "rollback" bei produktiven Daten).
- Vor der Migration: vollständiges Backup (DB + DMS + neue Dateien, falls vorhanden), Restore-Test auf Kopie, Baseline-Commit/Version.
- Expand/Contract: neue Tabellen/Spalten zuerst, Leser/Schreiber parallel, später alte Strukturen entfernen – nur wenn technisch nötig.
- Keine Änderung an bestehenden Tabellen/Logik ohne technische Notwendigkeit; bestehende Tests/Regression bleiben grün.

### 4.4 Aufbewahrung, Löschung, Datenschutz

- Kategoriebezogene, konfigurierbare Aufbewahrungsfristen (z. B. Ereignisse, Besucher, Schlüsselverlust, Tickets, Audit).
- Besucher: nur erforderliche Felder; keine unnötigen Kopien von Ausweisdokumenten; Löschung/Anonymisierung nach Frist; Nachweis der Löschung im Audit.
- Schlüssel/Verlust: Historie unbegrenzt/gesetzlich erforderlich; Bewegungen append-only.
- Ereignisse/Wachbuch: Aufbewahrung nach Betriebsvereinbarung/Recht; Korrekturen/Stornierungen bleiben als Nachweis.
- Audit/Integritätsnachweise: Aufbewahrung getrennt von operationalen Daten, gegebenenfalls länger; getrennte Sicherung.
- Verschlüsselung: Transport TLS, Datenträger/Backup-Verschlüsselung als Betrieb; sensible Felder ggf. Anwendungsebene (AES-GCM wie SMTP-Pattern), ohne eigene Kryptografie zu erfinden. DMS-Dateien unverschlüsselt auf dem Datenträger sind als Risiko benannt; für sensible Belege Datenaustausch/Verschlüsselung prüfen.
- DPIA/VVT/AVV/ Betriebsrat je Datenverarbeitung; EU-Hosting/Verarbeitung; keine US-Übertragung ohne Rechtsprüfung.

---

## 5. API-Schnittstellen (Entwurf)

### 5.1 Konventionen

- Basis `/api/wachbuch/v1` (oder bestehendes `/api/wachbuch` ohne Version, falls konsistent; Empfehlung: v1 für neue Domäne, additive Änderungen).
- Auth: bestehende Session + TOTP; Schreibzugriffe `X-CSRF-Token` + Same-Origin/Origin; Rate-Limit wo sinnvoll.
- JSON-Konvention: `ok`/`error`/`code`, paginierte Listenzahlen, Filter/Sort/Paging; IDs als Strings; Zeiten ISO-8601 mit Offset/`timestamptz`.
- Idempotenz: `client_operation_id` für Erstellen/Offline/Sync; Server gibt Receipt/duplicate zurück; keine doppelten Nebenwirkungen.
- Autorisierung: jede Route prüft Rolle + Objekt-/Mitarbeiter-/Kunden-Scope + Datenkategorie; 403/404 ohne Existenzverrat; keine Client-Prüfung als einzigere Prüfung.
- Audit: jede schreibende/freigabeeffectige Aktion und viele Lese-/Freigabeaktionen werden protokolliert; Audit in der Datenbanktransaktion wo kritisch.
- Dateien: Upload mit `Content-Type`/Größenlimit/Content-Detection, SHA-256, interner Speichername, autorisiertes Download/Preview, kein statisches Webroot, `no-store`, `Content-Disposition`, `X-Content-Type-Options`.

### 5.2 Endpunktgruppen (Beispiele, nicht vollständig)

| Bereich | Beispiel-Endpunkte | Anmerkung |
|---|---|---|
| Objektzuordnung | `GET /object-assignments`, `GET /employees/:id/assignments`, `GET /assignments/issues` | Serverseitige Ableitung; normale Wachmänner keine schreibende Objektauswahl |
| Wachbuch | `GET/POST /entries`, `GET/PATCH /entries/:id` (nur Vorstand/Nachtragen), `POST /entries/:id/amend`, `POST /entries/:id/cancel`, `GET /entries/:id/revisions`, `POST /entries/:id/attachments` | Abgeschlossene Einträge: Korrektur/Storno, keine stille Änderung |
| Schicht | `GET/POST /shifts`, `POST /shifts/:id/start`, `POST /shifts/:id/complete`, `POST /shifts/:id/cancel`, `GET /shifts/:id/history` | Doppel-/Überschneidungsprüfung; Statusmaschine |
| Übergabe | `POST /handovers`, `GET /handovers/:id`, `POST /handovers/:id/submit`, `POST /handovers/:id/confirm`, `POST /handovers/:id/decline`, `GET /handovers/:id/reads` | Absender/Empfänger; keine automatische Gegenzeichnung |
| Ereignisse | `GET/POST /events`, `PATCH /events/:id` (Status/Maßnahmen), `POST /events/:id/status`, `POST /events/:id/measures`, `POST /events/:id/persons`, `POST /events/:id/attachments` | Statushistorie append-only; Nummer/Eindeutigkeit |
| Rundgänge | `GET/POST /patrols`, `POST /patrols/:id/start`, `POST /patrols/:id/checkpoints`, `POST /patrols/:id/complete`, `GET /patrols/:id/executions`, `GET /patrol-deviations` | Terminal/Web; bestehende Geräte/Tags; Offline-Sync |
| Checklisten | `GET/POST /checklists`, `PATCH /checklists/:id` (nur Draft), `GET/POST /checklist-runs`, `POST /checklist-runs/:id/answers`, `POST /checklist-runs/:id/submit`, `GET /checklist-runs/:id` | Templateversionen; nach Submit unveränderlich; kritische Antworten erzeugen Ereignis |
| Schlüssel | `GET/POST /keys`, `POST /keys/:id/issue`, `POST /keys/:id/return`, `POST /keys/:id/loss`, `GET /keys/:id/movements`, `GET /keys/overdue` | Append-only Bewegungen; Überfälligkeit |
| Besucher | `POST /visitors/register`, `POST /visitors/:id/check-in`, `POST /visitors/:id/check-out`, `POST /visitors/:id/briefing`, `GET /visitors`, `DELETE`/Anonymisierung je Policy | Check-in/out, Ausweise, Fremdfirmen; Minimierung |
| Post | `GET/POST /post`, `POST /post/:id/collect`, `GET /post/:id/events` | Status/Bestätigung |
| Eskalation | `GET/POST /escalation-policies`, `POST /escalations`, `POST /escalations/:id/acknowledge`, `GET /escalations/:id` | Keine simulierte Notruffunktion; Adapter/Outbox |
| Integrations | `GET /integrations`, `POST /integrations/:id/test` (falls konfiguriert), `GET /integrations/:id/messages` | Nur vorhandene/konfigurierte Schnittstellen; WWP-NFC native |
| Tickets | `GET/POST /tickets`, `PATCH /tickets/:id`, `POST /tickets/:id/comments`, `POST /tickets/:id/assign` | Verknüpfung zu Ereignis/Wachbuch |
| Kundenportal | `GET /customer/overview`, `GET /customer/entries`, `GET /customer/events`, `GET /customer/patrols`, `GET /customer/reports`, `GET /customer/reports/:id/pdf` | Scope = Freigabe/Kunde/Objekt; jede Anfrage prüfen |
| Reports | `POST /reports`, `GET /reports/:id`, `GET /reports/:id/pdf`, `POST /reports/:id/verify` | Berichts-ID, Zeitstempel, Hash, Seitenzahlen, Berichtskopie |
| Offline | `POST /offline/sync`, `GET /offline/pending`, `GET /offline/receipts/:operationId` | Batch, Receipts, Konflikte, Retry |
| Audit/Integrität | `GET /audit`, `POST /audit/verify` | Nur berechtigte Rollen; Append-only |

**Nicht vorhanden/nicht erfinden:** BMA/EMA/NSL/FM/Wartungs-Endpunkte sind nicht implementiert. Die Integrationstabelle kann sie als „geplant/konfigurierbar“ führen, aber nicht als laufend. WWP-NFC-Patrol-Endpunkte sind Erweiterungen, nicht Teil des Bestands.

### 5.3 Datei-/PDF-Handling

- Uploads: Größenlimit je Modul, erlaubte Typen (Bilder/PDF/DOCX/XLSX etc.), Inhaltsprüfung, keine Ausführung, Speicher außerhalb Webroot, SHA-256, Zugriff nur autorisiert.
- PDF: serverseitig erzeugen, keine Client-Assembly; Metadaten (Firmeninfo, Objekt, Zeitraum, Erstellungszeit, Berichts-ID, Ersteller, Seitenzahl, „Berichtskopie“, Integritätshash), Fotos/Status/Chronologie je Bericht; Download mit `no-store`, `attachment`, scopes; Fremde PDFs/IDs werden abgelehnt. Verifikationsendpunkt prüft Hash/Metadaten; Berichtskopie kennzeichnen.
- Kundenportal: PDF nur für freigegebene Daten/Objekte; keine verallgemeinerten Download-Links; wenn Link-Tokens nötig, single-use, kurzlebig, scopes, auditiert.

---

## 6. Oberfläche und Benutzerführung

### 6.1 Integration

- Erweiterung der bestehenden SPA/Navigation: neuer Modulpunkt „Wachbuch“ mit Unterpunkten (Dashboard, Einträge, Schichten, Übergaben, Ereignisse, Rundgänge, Checklisten, Schlüssel, Besucher, Post, Arbeitsschutz/Eskalation, Tickets, Kundenportal, Berichte, Einstellungen). Rollen/Berechtigungen steuern Sichtbarkeit; Server prüft weiterhin.
- Keine separate Login-/Benutzeroberfläche; Kundenportal nutzt bestehende Auth/Session mit `customer`-Scope.
- Bestehendes Design/Tokens, Sidebar, Karten, Tabellen, Pills, Modals, Toasts; neue `wachbuch.css` nur falls nötig. Responsive, Tastatur, Screenreader, klare Fehlermeldungen, keine Überladung.
- Dashboard: offene Einträge/Aufgaben, unbestätigte Übergaben, unterbesetzte/offene Schichten, Rundgang-Abweichungen, überfällige Schlüssel/Besucher-Check-outs, offene Eskalationen/Tickets, freigegebene Kundenberichte – je Rolle gefiltert.
- Schnelle Erfassung für Wachpersonal: Objekt wird zugewiesen/anzeigen, Datum/Zeit vorausfillen, Kategorie, Freitext, optional Foto, Speichern mit klarer Bestätigung und Offline-Status. Wenige Schritte; keine unnötigen Pflichtfelder.
- Detailansichten: Chronologie/Historie, Revisionen/Stornierungen, Anhänge, zugehörige Ereignisse/Tickets/Übergaben, Audit-/Integritätsstatus.
- Offline-Banner/Status: „Offline – Eintrag wird gesendet“, „Konflikt – bitte prüfen“, Fehler/Retry; keine stille Übergabe.

### 6.2 Rollenspezifische Sichten

- **Wachmann:** meine Schichten, eigene/zugewiesene Objekte, schnelle Buchung/Wachbuch-Eintrag, Rundgang/Checkpoints, Checklistenausführung, eigene Korrekturen, Nachweise; keine Objekt-/Nutzer-/Berechtigungsverwaltung.
- **Schichtführer:** Schichtübergabe (senden/lesen/bestätigen), offene Vorgänge, Rundgänge/Checkpoints, Checklisten, kurze Übersicht; keine unzulässige globale Verwaltung.
- **Objektleitung:** Objektbereich, Checklisten-Editor, Schlüssel, Besucher/Post, Mängel/Tickets, Übergaben/Review, Reports; Scope auf zugewiesene Objekte.
- **Einsatzleitung:** Übersicht über Objekte, Ereignisse/Eskalationen, Freigaben/Prüfungen, Reports, Integrität; keine unnötige Personendatenübersicht.
- **Administrator:** Konfiguration, Rollen/Rechte, Kundenfreigaben, Integrationen/Status, Audit/Verifikation, Backup/Migration; sorgfältige Freigaben.
- **Auftraggeber:** nur freigegebene, aktuelle Daten seiner Objekte; read-only; Berichte/PDF; keine internen IDs, keine Bearbeitung, kein Zugriff auf andere Kunden.

### 6.3 Kundenportal

- Eigener Bereich `/kunde` (bzw. View) mit Kunden-/Objekt-Scope; nach Login nur freigegebene Daten.
- Live-Übersicht, Einträge/Ereignisse/Rundgänge nach Freigabe, Mängelstatus, Tages-/Monatsberichte, PDF.
- Jede API-Anfrage (Liste, Detail, Suche, PDF, Datei) prüft Kunde/Objekt/Freigabe; manipulierte IDs/Links werden abgelehnt; keine internen IDs im Frontend nötig.
- Freigaben/Widerrufe durch Administrator/Objektleitung je Regel; Audit; Ablaufzeitoptionen; keine automatische Weitergabe.
- Keine zweiten Datenbanken/Benutzerverwaltungen; Kundenkonto über bestehende Auth.

---

## 7. Rollen, Rechte und Datenschutz

### 7.1 Rollenabbildung (Vorschlag)

| Geforderte Gruppe | Bestehende Rolle/Modell | Kernrechte (Beispiel) |
|---|---|---|
| Wachmann | `employee` | eigene/zugewiesene Einträge anlegen/nachtragen, eigene Schichten/Start/Ende, Rundgang/Checkpoints, Checklisten, eigene Korrekturen; keine Objekt-/Nutzer-/Berechtigungsverwaltung |
| Schichtführer | `dispatcher` (oder neue `shift_leader`, falls Trennung erforderlich) | Schichtläufe/Übergaben, offene Vorgänge, Rundgänge, Checklisten, lokale Objektverantwortung; Scope |
| Objektleitung | `site_lead` | Objektbereich, Checklisten-Editor, Schlüssel, Besucher/Post, Tickets, Übergaben/Review, Reports |
| Einsatzleitung | `management`/`admin` (ggf. neue `operations_lead`) | globale Übersicht, Eskalation, Freigaben/Prüfung, Reports, Integrität |
| Administrator | `admin` | Technik/Config/Rollen/Integrationen/Audit/Backup; Freigaben mit Kontrolle |
| Auftraggeber | neue `customer`-Rolle (oder Kundenmodell mit bestehender Auth) | read-only freigegebene Daten/Reports/PDF; keine internen Daten |

Die Mappung ist ein Vorschlag. Die verbindliche Entscheidung hängt an Betriebsvereinbarung/Rechtsprüfung und der Frage, ob Schichtführer und Einsatzleitung enger getrennt werden müssen. **Keine neuen Rollen ohne Bedarf**; `customer` ist für das Kundenportal faktisch nötig, wenn Kunden separate Konten sollen. Feinere Rechte (`wachbuch.entry.create`, `handover.confirm`, `report.export`, `customer.share.manage` …) können als Modulrechte über den bestehenden Rollen hin ergänzt werden, aber nicht als Ersatz für serverseitige Scope-Prüfung.

### 7.2 Durchsetzung

- Alle Rechte/Scopes serverseitig; UI nur Komfort.
- Objekt-/Mitarbeiter-/Kunden-Scope in jedem Query/Endpoint, nicht nur in der Liste.
- Freigaben/Prüfungen: unabhängige Akteure wo gefordert; keine Selbstfreigabe, außer explizit konfiguriert/authorized.
- Kundenfreigaben: welche Datenkategorien/Objekte, Zeitraum, Widerruf, Audit; keine Standardfreigabe für alles.
- Änderungen an Rollen/Berechtigungen/Kundenfreigaben werden auditiert.
- Testfälle: fremde Objekt-/Mitarbeiter-/Kunden-IDs, manipulierte `siteId`/`employeeId`/`userId`, direkte API-/PDF-/Datei-/Link-Zugriffe, Rollenwechsel, Freigabe-Widerruf, parallele Schreibzugriffe.

### 7.3 Datenschutz/Sicherheit

- TLS/HTTPS, sichere Cookies, Sessions, TOTP, CSRF/Origin, Rate-Limit, Helmet/CSP, parametrisierte SQL, XSS-Escaping (bestehend), sicheren Datei-/PDF-Zugriff.
- Datenminimierung: Besucher/Ausweise/Fotos nur nötig; keine Gesundheitsdiagnosen; sensible Ereignisfelder kapseln; Rollen/Rechte beschränken.
- Aufbewahrung/Löschung konfigurierbar, Löschprotokoll, Backups beachten (Löschung in Backups/Archiven prüfen).
- Verschlüsselung: Transport, Datenträger/Backup, ggf. Felder; keine eigene Kryptografie; bestehende AES-GCM-Muster für Secrets.
- Integrität: Append-only-Audit, Hash-Kette, Verifikation, Schutz vor privilegierter Manipulation; Reports/PDF-Hashes; Datei-Hashes.
- Sicherheitslogging ohne Secrets/Personaldetails übermaß; Alarmierung bei Anomalien; Penetrationstest/Fieldtest vor Produktivbetrieb.
- EU/EU-Datenverarbeitung, AVV/VVT/DSFA je Konstellation, Betriebsrat/§ 87 BetrVG bei Protokolländerungen prüfen.

---

## 8. Offline, Synchronisation und Integrität

### 8.1 Browser-Offline (Wachbuch)

- IndexedDB-Queue pro Gerät/Browser: Client-Operation-ID, Typ, Payload (verschlüsselt? mind. sensibel), Client-Zeit, Offline-Flag, Versuchszähler, Ergebnis.
- Automatischer Sync bei Verbindung/Start/Aktion; Backoff/Repeat; sichtbarer Status (offline, wartend, senden, konflikt, fehlgeschlagen).
- Server: Idempotenz per `client_operation_id`/Payload-Hash; Receipt mit `entity_id`; Dublett erkennt; Konflikt bei paralleler Änderung/zustandsabhängiger Aktion; keine stillschweigende Überschreibung.
- Lokale Gerätezeit vs. Server-Eingangszeit: beides speichern; verbindlich Serverzeit; Offline-Kennzeichnung sichtbar.
- Kritische Freigaben/Admin-Aktionen: serverseitige Bestätigung, nicht nur lokal; Offline-Vorbereitung erlaubt, aber Freigabe braucht verbindlichen Servernachweis.
- Fehlerbehandlung: Netz/Timeout/5xx Retry; 4xx deterministisch ablehnen mit Grund; Geräte-/Berechtigungsänderung wird erkannt; keine Datenverluste.
- Tests: Offline-Erfassen, Sync, Dublett, Teilbatch, Konflikt, Gerätesperre, Wiederherstellung, Browser-Schließen/Cache; keine erfundenen Ergebnisse.

### 8.2 Android/Terminal

- Bestehende Room-Queue/WorkManager/Idempotenz/Receipts/Konfliktlogik für Zeitbuchungen bleiben; Patrol-Checkpoints/Checklisten nutzen dasselbe Muster, wenn offline erfasst wird.
- Keine parallele Geräte-/Ausweisverwaltung; neue Patrol-Definitionen/Web-seitig, Terminal führt aus; Offline-Unterstützung nur, wenn Betrieb es verlangt.
- Gerätewiderruf/Updates/Berechtigungen werden beim Sync geprüft; Offline-Buchungen bleiben nachvollziehbar, werden aber nicht als autorisiert verbucht, wenn der Server sie ablehnt.

### 8.3 Audit/Integrität

- Append-only: DB-Rechte (Runtime nur INSERT/SELECT), ggf. Trigger gegen UPDATE/DELETE/TRUNCATE; Owner/Migrationsrolle getrennt; Schutz auch gegen privilegierte normale App-Rollen.
- Hash-Kette: `prev_hash`/`hash` über Zeilen (oder Blöcke) mit SHA-256; Regel/Version; regelmäßige Verifikation; Abweichungen alerten/blockieren; Beweis im Audit/Report.
- Korrekturen/Stornierungen: neue Nachweise/Nachträge, nicht Löschung; Gründe erforderlich; Audit der Korrektur.
- Freigaben/Berechtigungen/Admin-Eingriffe: vollständig mit Akteur, Zeit, Objekt/Entität, Grund, Ergebnis.
- Berichte/PDF: Berichts-ID, Erzeugungszeit, Inhalt/Hash, Seitenzahlen, „Berichtskopie“, Verifikationsendpoint; Integritätsnachweis getrennt sichern und backupieren.
- Getrennte Sicherung der Integritätsnachweise/Logs, Restore-Tests, Aufbewahrung; keine stillen Manipulationen durch Admin/Backup-Prozess (dann nachvollziehbar dokumentiert).

---

## 9. DMS- und Integrationsarchitektur

### 9.1 DMS-Grenze

- Vorhandenes DMS bleibt das Dokumenten-/Freigabemodul: Dokumente, Versionen, Ordner, Tags, Kategorien, Freigaben, Berechtigungen, Personal-/Objektakten, Fristen, Audit, Backup/Restore.
- Wachbuch-Modul: operative Einträge/Ereignisse/Rundgänge/Checklisten/Übergaben/Schlüssel/Besucher/Post/Tickets; Fotos/Anhänge als operationale Belege.
- Berichte/Archive: Berichte und langfristige Belege werden in DMS archiviert/verknüpft; keine zweite Dokumentenverwaltung. Klarer Datenfluss: Erzeugung → Prüfung/Freigabe → DMS-Version/Archiv; Kunden-/Berechtigungsscope aus DMS übernehmen.
- Keine doppelte Dateiablage: entweder DMS-Dokument oder Wachbuch-Beleg, je nach Zweck; Verknüpfung/ID; bei Bedarf Kopie/Version in DMS mit Begründung.
- DMS-Backup/Restore bleibt vollständig; Wachbuch-Attachments/PDF in Backup/Restore aufnehmen und prüfen.

### 9.2 WWP-NFC und externe Systeme

- WWP-NFC ist die native Terminal-/NFC-Infrastruktur: Geräte, Ausweise, Attestation, Challenges, Buchungen, Offline-Sync. Wachbuch/NFC-Patrol nutzt diese Identitäten/Geräte; keine neuen Geräte-/Ausweisverwaltungen.
- Fehlende Patrol-Schnittstellen: additive API/Service, Terminal-Ablauf, Tests; dokumentierte Erweiterung, keine Änderung bestehender Buchungslogik ohne Notwendigkeit.
- BMA/EMA/NSL/FM/Wartung: Konfigurations-/Registry-Modul, Adapter/Outbox, Auth/Log/Fehler/Retry/Idempotenz, Test-Mode/Fake nur für Tests. Keine erfundenen Endpunkte, keine „fertig“-Behauptung ohne Nachweis. Externe Systeme zuerst untersuchen; wenn nicht verfügbar, offen dokumentieren.
- Integrationsstatus sichtbar (konfiguriert, verbunden, fehlerhaft, nicht konfiguriert) mit letzten Nachrichten/Fehlern; keine stillen Fehlschläge.

---

## 10. Umsetzungsroadmap (Phase 2–5, nicht begonnen)

### Phase 2 – Modulgrundlage, Objektzuordnung, digitales Wachbuch

- **Umfang:** `server/wachbuch/` Grundgerüst; Migration 014 (Kern: Kategorien, Objektzuordnung, Einträge, Revisionen, Anhänge); SPA-Ansicht/navigation; CRUD-Einträge, Suche/Filter, Fotos/Anhänge, Nachträge/Stornierungen, Historie; serverseitige Objektzuordnung; Audit-Grundgerüst; Tests.
- **Abnahmekriterien:** Eintrag anlegen/anzeigen/bearbeiten (Vorstand)/nachtragen/stornieren; Objektzuordnung serverseitig; fremde Objekte/IDs abgelehnt; Anhänge sicher; Audit/Prüfung; bestehende Module unverändert; Backup/Restore inkl. neuer Daten; keine neuen Rollout-/Funktionsbehauptungen.
- **Nicht in Phase 2:** Schichtübergabe, Ereignisvolllösung, NFC-Patrol, Checklisten, Schlüssel, Besucher, Post, Eskalation, Tickets, Kundenportal, vollständige Reports, Web-Offline.

### Phase 3 – Schichtverwaltung, Übergabe, Ereignisse/Vorfälle

- **Umfang:** `wachbuch_shifts`/Statushistorie; Doppel-/Überschneidungsprüfung; Übergabe mit Items/Lesen/Bestätigen (keine automatische Gegenzeichnung); Ereignisse/Maßnahmen/Informierte/Statushistorie; Verknüpfungen; Reports-Teil.
- **Abnahme:** Schichtstart/-ende/Status, Doppel-/Überschneidung, Übergabe senden/lesen/bestätigen/abgelehnt, beide Zeiten/Akteure, keine automatische Gegenzeichnung; Ereignis mit Maßnahmen/Statushistorie; Verknüpfungen; Tests/Sicherheit; Regression.
- **Nicht:** vollständige NFC-Patrol/Checklisten/Schlüssel/Besucher/Post/Eskalation/Tickets/Kundenportal/vollständige Reports.

### Phase 4 – NFC-Wächterkontrolle, Checklisten, Schlüssel, Besucher, Post

- **Umfang:** Patrol-/Kontrollpunktdaten, Terminal-/Web-Ablauf, Checkpoints/Abweichungen, Historie/Benachrichtigungen (Adapter), Checklisten-Editor/Ausführung/kritische Ereignisse, Schlüsselbewegungen, Besucher-/Fremdfirmen-/Ausweise/Unterweisung, Post.
- **Abnahme:** Rundgang mit Soll/Ist, fehlende/verspätete Punkte/Abweichungen; Checklisten unveränderlich nach Submit; kritische Antworten erzeugen Ereignis; Schlüsselbewegungen append-only/Überfälligkeit; Besucher Check-in/out/Unterweisung/Löschung; Post; NFC-/Offline-Tests, ggf. Hardware.
- **Risiko:** Android-Änderungen/Hardware; wenn kein Gerät verfügbar, Emulator/Stub und klare „Hardware offen“-Kennzeichnung.

### Phase 5 – Arbeitsschutz/Eskalation, Integrationsvorbereitung, Tickets, Kundenportal, Reports/PDF, Offline, Audit/Integrität

- **Umfang:** Alarm-/Eskalationspläne/Läufe/Schritte/Doku (keine simulierte Notruffunktion); Integrationsregistry/Adapter/Outbox (WWP-NFC native, andere geplant); Tickets/Mängel; Kundenportal mit Scope/Freigaben/Audit; 12 Reporttypen/PDF/Verifikation; Web-Offline; Audit-Hash-Kette/Verifikation; DMS-Archivierung.
- **Abnahme:** Eskalation dokumentiert, keine erfundene Notruffunktion; Integrationen klar als vorhanden/geplant/fehlend; Kundenportal sicher (IDOR/PDF/Link/Freigabe-Widerruf); Reports/PDF mit Metadaten/Hash/Verifikation; Offline-Sync/Konflikte; Audit-Verifikation; DMS ohne zweite Ablage; vollständige Test-/Sicherheits-/Browser-/Integrations-/Offline-/NFC-Reports; Dokumentation (10 Teile) und Freigabe.
- **Abschlusskriterien:** alle vereinbarten Module implementiert/getestet, bestehende Funktionen erhalten, unfertige klar gekennzeichnet; keine Testmanipulation; Backup/Restore; Produktionsfreigabe nur nach Nachweis/Freigabe.

**Durchgehend:** vor jedem Schritt Backup, Migration/Expand-Contract, Tests (unit/integration/security/browser/offline/NFC-sofern), Doku, Review, Regression; kritische Fehler vor nächstem Schritt beheben; keine Änderung ohne Freigabe/Backup.

---

## 11. Risiken und offene Entscheidungen

| Risiko/Entscheidung | Warum | Vorschlag/Offen |
|---|---|---|
| Umfang/Phase-Grenzen | 24 Phasen, viele Module; zu große Schritte | Phasen wie oben, abnehmbar, nach jeder Phase Abnahme; kein Vorgriff |
| Rollenabbildung | Schichtführer/Einsatzleitung sind nicht identisch mit `dispatcher`/`management` | Mappung mit Betrieb/Rechtsprüfung; ggf. feinere Rollen/Module-Rechte; keine Scheinrolle |
| Kundenmodell | `users.role` prüft 5 Rollen; Kundenkonto nötig? | Additive Migration für `customer`/Kunden-Scope, bestehende Auth; keine zweite Benutzerverwaltung |
| DMS-Grenze | Operationale Fotos vs. DMS-Dokumente/Reports | Klarer Datenfluss/Abgrenzung; Reports/Belege nach DMS; keine zweite Ablage |
| Migrationsstrategie | Bestehende JSONB/Planung vs. neue Tabellen | Neue additive Tabellen ab 014; keine Änderung bestehender Logik ohne Notwendigkeit |
| NFC-Patrol | Android/Terminal-Änderung, Hardware, Geräte-/Ausweislogik | Bestehende Geräte/Tags/Sync nutzen; additive API/UI; Hardware-/Emulatortests; offen wenn nicht verfügbar |
| Browser-Offline | IndexedDB/Service Worker, Konflikte, kritische Freigaben | Queue/Idempotenz/Konfliktlogik; sichtbarer Status; Serverbestätigung; Tests |
| Audit/Integrität | Append-only/Hash-Kette/Verifikation/Schutz vor Admin | Neues Audit-Modul/Rechte/Trigger/Verifikation; bestehende Logs parallel; Backup der Beweise |
| PDF/Integrität | Berichtskopien/Hash/Verifikation/Seitenzahlen | PDFKit-Muster, Metadaten/Hash, Verifikation, keine manipulierten Links |
| Integrationen | BMA/EMA/NSL/FM/Wartung unbekannt | Zuerst vorhandene Schnittstellen prüfen; Adapter/Outbox/Contract-First; offen dokumentieren; keine Fertigbehauptung |
| Tests/Hardware | 72-h-Hardwaretest, Penetrationstest, Fieldtest offen | Phase 24/25; Emulator/Stub wo nötig, Hardware/offen kennzeichnen; keine Testmanipulation |
| Betrieb/Backup | Offsite fehlt, Docker/CI nicht grün, Doku-Commit-Diskrepanz | Backup/Restore/Offsite prüfen; Doku aktualisieren; Produktionsfreigabe erst nach Nachweis |
| Datenschutz | Neue Datenkategorien, Aufbewahrung, Löschung, DPIA | Konzept/Datenkatalog/Fristen/Löschprozess; Rechts-/Betriebsprüfung |

**Offene Entscheidungen für den Nutzer:** Rollenmappung; Kundenmodell; DMS-Grenze; Browser-Offline-Umfang; welche Integrationen tatsächlich existieren; Migrations-/Backup-Ziel; Freigabe für Phase 2 (inkl. Testumgebung). Diese Punkte sind bewusst nicht stillschweigend entschieden.

---

## 12. Abnahmekriterien Phase 1

Phase 1 gilt als abgeschlossen, wenn:

1. Der Bestandsbericht die vorhandene/teilweise/nicht vorhandene Fähigkeit mit Belegen (Pfade, Tabellen, Endpunkte, Tests) beschreibt.
2. Das Architekturkonzept die Zielarchitektur, Datenmodell, APIs, UI, Rollen, Offline/Integrität, DMS-/Integrationsgrenzen und Roadmap abdeckt.
3. Klar ist, was **nicht** implementiert ist; keine erfundenen Funktionen/Schnittstellen.
4. Es wurden keine Produktions-/Code-/Datenänderungen vorgenommen (Phase 1 read-only); falls Docs/commits, nur Dokumentation.
5. Die offenen Entscheidungen/Risiken sind gelistet.
6. Der nächste Schritt (Phase 2) freigegeben wird, inklusive Backup-/Testumgebung.

**Aktueller Status:** Bestandsbericht und Architekturkonzept sind erstellt. Phase 1 ist für die Prüfung freigegeben; die Umsetzung startet erst nach Freigabe. Es liegen keine Funktionsnachweise für die neuen Module vor.