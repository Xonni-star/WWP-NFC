# Changelog

Änderungen in umgekehrter zeitlicher Reihenfolge. Nur Einträge, die tatsächlich
umgesetzt und geprüft wurden.

## Dezember 2026

### P1.1 Quarantäne-Hardening (29.12.2026, Branch fix/p1.1-quarantine-hardening-mainline)
- Android: Quarantäne-Upload/Idempotenz/Antwortvalidierung, Export v2 (AES-256-GCM/PBKDF2 310000/Salt/IV/AAD/manifest-Hash), Import-/Recovery auf Ersatzgerät, Room 4→5→6, kein Auto-Buchung; 120/120 Unit-Tests, Build/APK grün.
- Backend: Migration 019 (Records/Conflicts/Audit/Hashkette/Anchor, append-only), Quarantäne-Upload/Review/Entscheidungen/Export/Import, Gerätesignatur/Status-Logik, Restore/Kettenprüfung; 27/27 fokussiert, 428/428 vollständig (Fixer-Lauf).
- Browser: Quarantäne-UI mit Liste/Detail/Entscheidungen/Export, Scope/Rollen/Pflichtbegründung/403, verschlüsselter Export/Tamper/Cache; 10/10 UI, 243/243 Vollsuite.
- Fixes B1–B4: Coverage-ID/State-Save, DMS-Restore/Append-only-Trigger/Kettenprüfung, Employee-PATCH-403, NFC-Test-Reload.
- Berichte: `docs/P1.1-PHASENBERICHT-02-HARDENING.md`, `docs/DATABASE.md`, `docs/CHANGELOG.md`; Backup `backup_2026-12-29_07-38-55` (Exit 0, Prüfungen OK); Zweitkopie nicht konfiguriert.
- Status: P1.1 im automatierten Prüfmaßstab bestanden; Real-Gerät/ADB/Externe-Anker/Offsite/.de-Deploy/Login/CI/PR offen/dokumentiert. `.com` unangetastet, kein Merge/Produktionsfreigabe.

### DMS: Eigenfreigabe der Geschäftsführung (27.12.2026, Branch fix/dms-eigenfreigabe-geschaeftsfuehrung)
- Geschäftsführung (`management`) darf eigene Dokumente selbst freigeben – über Oberfläche und API; alle anderen Rollen bleiben von der Eigenentscheidung ausgeschlossen (403).
- Protokollierung: `dms_approvals.decided_role`/`approval_kind` (`self`/`foreign`, Migration 018) und vollständiges Audit-Detail (Dokument-ID, Version, Benutzer, Rolle, Zeitpunkt, Status, Art).
- `GET /api/dms/approvals`: `canDecide` nutzt dieselbe Prüfung wie der Endpunkt, neues Feld `isSelf`; UI zeigt „Eigenfreigabe“.
- Tests: `test/dms-self-approval.test.js` (6/6, echte API); Testbericht `docs/DMS-EIGENFREIGABE-TESTBERICHT.md`.

### P1 Offline-Datenverlust (27.12.2026, Branch fix/offline-datenverlust-2026-12-27)
- Android: automatische 7-Tage-Löschung von Konflikten/Ablehnungen entfernt; nur bestätigte Buchungen mit Serverreceipt verlassen die Warteschlange (`OfflineRetention`).
- Room-Schema v4 (Migration 3→4 additiv: `deviceId`, `conflictReason`, `resolvedAt`, `resolvedBy`, `resolutionNote`).
- `OfflineSyncEngine`/`QueueStore` (unit-testbar), Konfliktgründe + Serverantwort bei 401/403/4xx, keine Auto-Verbuchung nach Gerätefreigabe.
- Terminal-Konfliktverwaltung (Übersicht, Detail, Prüfvermerk, Export JSON mit SHA-256), Speicherwächter (WARN < 50 MB, CRITICAL < 10 MB ohne Speicherung/Löschung).
- Tests: `OfflineDataRetentionTest` (21), `OfflineSchemaMigrationTest` (2, echte SQLite-Datei); lokal 67/67 JVM-Tests grün, Debug-Build grün.
- Bericht: `docs/WWP-P1-OFFLINE-DATENVERLUST-BERICHT.md`.

### Qualitaetsrunde 2 (26.12.2026, Branch fix/qualitaet-2026-12-26)
- **TOTP**: echte API-Integrationstests (`test/totp-replay-integration.test.js`) fuer Normal-Login/Counter, Replay (409), parallele identische Anfragen (genau 1x 200, sonst 409), Sperre nach 5 Fehlversuchen (429, 15 Minuten) und Zeitfenster (vorheriger/aktueller/verbrauchter Counter); Fehlversuche werden atomar gezaehlt (`totp_failed_attempts + 1`, Sperre ab 5).
- **Android-Doku**: `android/README.md` beschreibt jetzt die tatsaechliche ECDSA-/Keystore-Registrierung (Attestation-Challenge, Enrollment-Challenge, Signaturnachweis, `pending -> approved -> active`), die Anfrage-Signatur (`X-Device-Id`/`X-Device-Challenge`/`X-Device-Signature`, 45-s-Challenge, Body-SHA-256, Replay-Schutz, HTTPS-Pflicht), Status/Sperre/Widerruf, Schluesselrotation und die Legacy-HMAC-Ausnahme.
- **Offsite-Sicherung**: verschluesselter Upload des Vollbackups in S3-kompatiblen Speicher (`server/backup-offsite.js`, AES-256-GCM mit `OFFSITE_BACKUP_KEY`, SigV4 ohne SDK, Ruecklese-Verifikation von Pruefsumme und Entschluesselung, eindeutige Objektnamen ohne Ueberschreiben); Protokoll in `backup_offsite_runs` (Migration 016); Status/Runs unter `GET /api/admin/backup/offsite/status` und im Backup-Panel; ohne Konfiguration Status „nicht konfiguriert“ (keine Erfolgsmeldung).
- **DMS-Freigaben**: Migration 017 schliesst offene Antraege mit veralteter Version idempotent als `veraltet` und schreibt je Aenderung einen `approval_stale`-Audit-Eintrag.
- Berichte: `docs/WWP-FINAL-QUALITY-REPORT.md`, `docs/WWP-SECURITY-AUDIT-REPORT.md`, `docs/WWP-OPEN-ISSUES-REPORT.md`, `docs/WWP-TEST-RESULTS.md`, `docs/WWP-CHANGELOG-FIXES.md`.

### Gesamtaudit: Sicherheit, Berechtigungen, Datenintegritaet (26.12.2026)
### Gesamtaudit: Sicherheit, Berechtigungen, Datenintegrität (26.12.2026)
- Wachbuch-Ablage in Docker persistent (`WACHBUKH_STORAGE_DIR=/data/wachbuch` auf `wwp_data`, read-only bleibt); Backup nutzt denselben Pfad.
- Objektbereich (Objektleitung): nur Grundzuweisung oder am Stichtag gültige befristete Zuweisung; historische Dienste/abgelaufene Zuweisungen begründen keinen Zugriff mehr; gemeinsame Logik für DMS (`scopedSiteIdsFor`).
- `PATCH /api/state`: fehlgeschlagene Zeilen werden nicht mehr verschluckt – Rollback + HTTP 422 mit Details; FK-geschützte Löschungen als Warnung.
- DMS: Ordner-Sichtbarkeit und `dms_folders.scope` durchgesetzt (inkl. Verschieben), Zähler nur sichtbarer Inhalte, Ordnerfilter; Berechtigungsverwaltung (API + UI-Tab, nur Geschäftsführung, protokolliert); vertrauliche Dokumente ohne Rollenausnahme; Freigaben versionsgebunden und atomar (409/`veraltet`); Versionswiederherstellung nur management/admin; Fristen mit `LEAST(laeuft_ab, vertrag_bis)`; Admin-Audit ohne globale Einträge; Aufbewahrung als „nicht aktiv“ dokumentiert.
- Zeiterfassung: `POST /corrections` rechnet lokale Zeit in Europe/Berlin DST-sicher nach UTC (422 bei nicht existierender/mehrdeutiger Uhrzeit); Entscheidungen und Zeitkonten transaktional (FOR UPDATE, Doppelbuchung 409); `sync/pending` klar als nicht implementiert dokumentiert (501).
- Wachbuch: Download prüft SHA-256 und protokolliert Integritätsfehler; `verifyAudit` prüft die vollständige Kette in Seiten und den Zustandshash (Teilprüfung nie `ok:true`); abgelaufene Zuordnungen werden sofort als `expired` angelegt.
- Backup: Entpackgrenze gegen gzip-Bomben (`BACKUP_MAX_UNCOMPRESSED_MB`, Standard 1024 MB, `backup_too_large`); Offsite-Konfiguration dokumentiert, Status „nicht konfiguriert“.
- CSV-Export: Formel-Injection-Schutz (führendes Apostroph bei =,+,-,@). Dokumentation: PRODUCTION §9 Rollen/§10 Offsite; Bericht `docs/FEHLERBEHEBUNG-GESAMTBERICHT.md`.

### CI: Postgres-Testpasswort im Backend-Job (26.12.2026)
- `46fa55e` richtete im Backend-Job eine Postgres-Service-Datenbank ein, schrieb in `WWP_SECURITY_OWNER_DATABASE_URL` aber einen Platzhalter (`***`) statt des Passworts; der Job scheiterte mit „password authentication failed for user postgres“.
- `48f24b1` setzt das echte CI-Testpasswort (`postgres`/`postgres`, nur Service-DB im CI). Nachweis: CI-Lauf 51981875890, **9/9 Jobs grün** (Backend, DMS-Audit-Hardening, DMS-Audit P4, Docker-Compose, Browser-Tests, Backup/Restore, Android Unit+Debug, Documentation consistency, Android Release).
- Deploy des Stands auf `.de/apleona` und der Demo: `docs/DEPLOY-2026-12-26-GITHUB-UPDATES.md`.

### Key Attestation: einheitliche Registrierungs-Challenge
- Der Server speichert die Attestation-Challenge, mit der der Android-Keystore-
  Schlüssel erzeugt wird, und prüft sie bytegenau – keine zweite, abweichende
  Challenge mehr. Verbrauch atomar mit der Registrierung.
- Besitznachweis über normalisierte Metadaten; Fail-closed bei „verified".
- Details: `docs/KEY_ATTESTATION_IMPLEMENTATION_REPORT.md`.

### Online-Wachbuch: Berechtigungen korrigiert (26.12.2026)
- Befund: Die Eintragsliste der Objektleitung filterte nur nach Objekt, nicht nach Mitarbeiter; der explizite `employeeId`-Filter war im Bereich wirkungslos. `/api/wachbuch/meta` lieferte fremde Mitarbeiter/Schichten, `/object-assignment` und `/object-assignment-issues` waren nicht vollständig scoped, Objektleitung konnte auf fremde Objekte schreiben, und Anhänge fremder/Nicht-Entität-Einträge waren über den Wachbuch-Anhäng-Endpunkt abrufbar. Unbekannte Einträge lieferten `[]` statt 404.
- Korrektur: `server/wachbuch/entries.js` (Scope-Mitarbeiter + Objekt, expliziter Mitarbeiterfilter, `ANY($n::text[])`, 404/Entity-Guard bei Anhängen, Schreibscope in `createEntry`), `server/wachbuch/wachbuch-router.js` (`/meta`, `/object-assignment`, `/object-assignment-issues`), `server/index.js` (`/app` root-relativ), plus neue Tests `test/wachbuch-security.test.js` und `test/wachbuch-security-helpers.js`.
- Nachweis: 12/12 neue Sicherheitstests grün; `npm test` 318 Tests, 314 bestanden, 4 optionale Skips, 0 fehlgeschlagen; DMS-Hardening 3/3 und P4 indirekte Rechte 6/6 mit separaten Rollen/DBs; Browser-Suite nach Fix **229/229 bestanden** (inkl. API-008); Docker-Integration **29/29 Checks OK**, alle Flow-Phasen BESTANDEN, Exit 0; Android **44/44 Tests** mit Debug-APK.
- Restrisiken: Voll-Lauf der Browser-Suite nach Fix **229/229 bestanden**; Android **44/44** mit Debug-APK; Docker-Integration **29/29 Checks OK**, alle Flow-Phasen BESTANDEN, Exit 0. Instrumentierte Android-Tests brauchen ein Gerät/Emulator; der 72-Stunden-Hardware-/Offline-Test bleibt ausstehend; TOTP-Lockout/Replay nicht als eigener E2E-Test; CI-Setup für PostgreSQL 14 auf `GRANT` + `ALTER ROLE ... NOINHERIT` korrigiert.

### Unreleased
- Stammdienste übernehmen: Der Übernahme-Vorgang wartet jetzt auf den erfolgreichen `PATCH /api/state` und rollt neu angelegte Schichten bei Fehler, 409 oder 413 zurück. Vorher konnte ein Neuladen vor dem debounced Save die Änderung verloren haben. Dazu der Regressionstest `tests/browser/standard-shifts-persistence.test.js` (Reload, langsamer Save, fehlgeschlagener Save); `main-app.js` von v16 auf v17 erhöht.
- DMS/Oberfläche: `main-app.js` von v11 auf v12 erhöht, um eine im Browser gecachte/alte JS-Version zu ersetzen. Die aktuelle Datei spricht `/apleona/api/...` an; der Server antwortet auf `/apleona/api/dms/documents` mit 200. Nach dem Laden neu laden (Strg+F5 / Cmd+Shift+R), damit die neue Version verwendet wird.

### Online-Wachbuch (Phase 2)
- Migrationen `014`/`015`: Kategorien, effektive Objektzuordnungen, Wachbucheinträge, append-only Revisionen, Anhänge und eine Hash-Kette im Audit; Trigger verhindern UPDATE/DELETE/TRUNCATE auf den Historietabellen. Der App-Start wendet die additive Migrationen sortiert an.
- Backend `server/wachbuch`: serverseitige Objektauflösung aus Basisdaten, Vertretung, Schicht, Coverage und manueller Zuordnung; Einträge, Nachtragen/Stornieren mit Pflicht-Grund, Anhänge, Audit-Listen und Kettenverifikation; Scope- und Rollenprüfungen (Mitarbeiter nur eigene Einträge, 24-Stunden-Fenster, Objekt-/Rollenscope).
- UI: Navpunkt „Online-Wachbuch“ mit Liste, Suche/Filtern, Detail, Formular (inkl. Zuordnungsvorwarnung), Nachtragen/Stornieren und Anhang-Upload; Mitarbeiter sehen nur eigene Daten, Admin/Objektleitung den zugewiesenen Scope.
- Backup/Restore: Wachbuch-Anhänge werden in `wachbuchFiles`/`wachbuchFileCount` erfasst und vor dem Restore gegen die Datenbank-Referenzen und SHA-256 geprüft; ein unterbrochener Restore wird beim Start über das Journal korrigiert (Pfadfix in `recoverInterruptedRestore`).
- Behoben: Der Mitarbeiter-Liste wurde ein doppelter Parameter übergeben (Postgres-Fehler „could not determine data type“); die Site-Filterung hatte dasselbe Muster. Die Browser-Testgruppe `wachbuch-ui` (W1–W3) prüft UI-CRUD, Anhang, Employee-Sperren, unzulässige Zuordnung (422) und Audit-Kette.
- Behoben: `PATCH /api/state` behandelte jeden fehlenden Bereich der Nutzlast wie eine leere Liste. Ein Teil-PATCH (z. B. nur `{ shifts }`, wie im Browser-Test `scheduling`) löschte deshalb alle Mitarbeiter (soweit nicht per Fremdschlüssel geschützt), Kunden, Objekte, Abwesenheiten, Anträge und Vertretungen – in der frischen CI-Datenbank verschwanden so die Seed-Mitarbeiter und damit die Objektzuordnung für das Wachbuch. Jetzt werden nur die tatsächlich übermittelten Bereiche geschrieben (`server/state.js`, Voll- und Objektleitungszweig); `test/state-save-integrity.test.js` sichert das ab. Die Browser-Tests `wachbuch-ui` holen sich eine aktive Objektzuordnung über die Server-API, wählen das Objekt im Formular und nutzen für den Negativtest (422) ein tatsächlich nicht zugeordnetes Objekt.

### Zeiterfassung
- Manuelle Nachbuchungen wählen die Schicht jetzt über den Zeitpunkt statt
  über den Kalendertag. Nachtschichten ab 02:00 werden der richtigen Schicht
  zugeordnet; Schließ-Events nach dem Schichtende können die Schicht des
  vorherigen Events nutzen. Keine oder mehrdeutige Zuordnung wird abgelehnt.

## Version 2.6.0 (Web) / 1.4.0 (Android-Terminal)

### Terminal
- **Verwaltung direkt am Terminal** nach Admin-Ausweis + PIN: eigene Ansicht mit Geräten und Ausweisen als Karten, Status in Klartext, Mitarbeiternamen statt IDs, Sperren/Freigeben und Mitarbeiter-Zuordnung.
- **Admin-Ausweis**: im System als Admin markierbar, mit eigener PIN (Hash, Sperre nach 5 Fehlversuchen). Nur ein Administrator darf Admin-Ausweise vergeben.
- **Pause in zwei Knöpfen**: „Pause gehen" und „Aus Pause kommen" (mehrzeilig, kein abgeschnittener Text).
- **Klare Rückmeldung** statt verwirrender Ablehnung, wenn eine Buchungsart nicht zum Zustand passt.
- Admin-Ausweis bucht weiterhin normal; die PIN-Abfrage erscheint nur ohne gewählte Buchungsart.

### Webverwaltung
- Ausweise am Terminal einem Mitarbeiter zuordnen; Admin-Ausweis, PIN und Admin-Konto in der Webansicht pflegen.
- Qualifikationskatalog pflegbar; Krankheitstage je Jahr in der Mitarbeiterkartei.

## Version 2.5.0 (Web) / 1.3.0 (Android-Terminal)

### Zeiterfassung
- Einbuchen an einem neuen Schichttag wieder möglich: Nach einem abgeschlossenen Dienst war jede weitere Buchung dauerhaft gesperrt. Die Regel gilt jetzt einheitlich am Terminal, beim Nachbuchen und in der Web-Buchung.
- Automatisches Ausbuchen nach zu langer Pause, einstellbar in der Zeiterfassung (Standard 30 Minuten, 0 = aus).
- Buchungen erscheinen mit der gebuchten Zeit statt der Aufnahmezeit.
- NFC-Ausweis: Bezeichnung lässt sich im Zuweisungsdialog pflegen.

### Mitarbeiter
- Ausscheiden eintragen (Status und Austrittsdatum); ausgeschiedene Mitarbeiter verschwinden aus Dienst-Auswahl, Stammdiensten und Monatsmatrix.
- Austrittsdatum wirkt ab dem Folgemonat, auch bei Status „Aktiv".
- Krankheitstage je Jahr direkt in der Kartei (z. B. 2026 = 10 Tage).
- Qualifikationskatalog pflegbar: neue Qualifikationen in der Kartei und den Einstellungen anlegen, in den Einstellungen entfernen.
- Kartei breiter und übersichtlicher; Hinweis zum Austrittsdatum.

### Dienstplanung
- Frei-, Wunschfrei- und Krankheitstage werden unterschieden (F/W/K/U).
- Datumsspalten breiter (Druck/PDF).
- Januar-Dienstplan 2027 vollständig importiert (253 Schichten, 19 Personen, RD bei der Feuerwehr).

### Behoben
- Nachtschichten wurden einen Tag zu früh zugeordnet – Buchungen ab 18:00 wurden abgelehnt (Schichtdatum aus der Datenbank wurde als UTC gelesen).
- Monatsmatrix brach bei unvollständigen Schichtdaten ab.
- Abwesenheits-Einträge ohne vollständiges Datenfeld blockierten das Speichern der Kartei.

## Version 2.4.0 (Web) / 1.2.8 (Android-Terminal)

### Terminal
- Dauerhaft im Hintergrund aktiv (Vordergrunddienst, Bildschirm an, Akku-Ausnahme).
- Eigene Tageszeiten nach jeder Buchung: Kommen, Pause und Gehen werden
  angezeigt und nach 5 Sekunden automatisch ausgeblendet.
- Buchung wird vor dem Absenden ausdrücklich bestätigt („Ja, buchen" /
  „Abbrechen") – ein versehentlicher Scan bucht nichts.
- Scan-Sperre: nur eine Buchung gleichzeitig, 3 Sekunden Mindestabstand
  zwischen Scans; Zeitlimit für hängende Netzaufrufe.

### Zeiterfassung
- Nachtschichten werden am richtigen Kalendertag zugeordnet (Datum aus der
  Datenbank wurde als UTC gelesen und lag einen Tag zu früh; Buchungen ab
  18:00 wurden abgelehnt).
- Buchungen in der Mitarbeiterkartei korrigieren und löschen (Pflicht-Grund,
  Audit-Log); Ereignislisten zeigen die gebuchte Zeit statt der Aufnahmezeit.

### Behoben
- Pausen-Erinnerung nach 30 Minuten offener Pause am Terminal.
- Mitarbeiterkartei breiter dargestellt.

### Android-Terminal 1.2.1–1.2.3 (Ergänzungen zu 2.3.0)

- Akustische Pausen-Erinnerung: Nach 30 Minuten offener Pause spielt das
  Terminal zwei Alarmtöne (`STREAM_ALARM`) und zeigt einen Statushinweis;
  die Wiederholung erfolgt höchstens einmal pro Minute. Ab 8 Stunden gilt die
  Pause als „vergessen“; dann keine endlose Alarmierung, sondern Hinweis an
  die Verwaltung.
- Der Terminal-Status wird im Vordergrund alle 60 Sekunden neu abgefragt, damit
  eine begonnene Pause auch ohne neuen NFC-Scan als überfällig erkannt wird.
  Die Pausendauer berechnet der Server ausschließlich aus servergestempelten
  Buchungszeiten.

## Version 2.3.0 (Web) / 1.2.0 (Android-Terminal)

### Neu
- Persönliche Zeiterfassungs-Auswertung je Mitarbeiter (Kommen/Gehen, Pausen,
  geleistete und geplante Stunden, Saldo) inklusive druckbarem Stundenzettel.
- Manuelle Nachbuchung durch Objektleitung und Verwaltung mit Pflicht-Grund und
  Objektauswahl; Grund und Akteur bleiben im System, nicht auf dem Stundenzettel.
- NFC-Ausweise lassen sich in der Verwaltung sperren, entsperren und löschen.
- Automatische Aktualisierung der Weboberfläche (ohne manuelles Neuladen).
- Objektleitung/Verwaltung: Kunden und Objekte löschen.

### Sicherheit
- Serverseitige Key-Attestation mit korrekter ASN.1-Auswertung (mehrbyteige
  Tags, ENUMERATED/BOOLEAN), Kettenprüfung bis zu den gepinnten Google-Roots.
  An einer echten Samsung-Kette verifiziert.
- Doppelbuchungen durch wiederholte NFC-Scans werden serverseitig verhindert.
- Offline-Warteschlange: Reihenfolge per Sequenznummer, Ablehnungen bleiben
  nachvollziehbar, Widerruf wird nicht als Offline-Buchung akzeptiert.
- Terminalbuchungen nur nach ausdrücklicher Auswahl (Kommen/Gehen/Pause).

### Behoben
- Stammdaten ließen sich nicht speichern, sobald Terminal- oder Ausweis-Daten
  existierten.
- Formulare im Verwaltungsdialog wurden per GET abgeschickt und nicht gespeichert.
- Kunden ohne Objekt verschwanden aus der Kundenliste.
- PDF-Export der Zeiterfassung (Objektname) und Druck-Layout des Dienstplans
  (A4 quer, kompakt).

### Key Attestation: DER-Parser und Datentypen
- Mehrbyteige ASN.1-Tags ([704], [709]) werden vollständig ausgewertet.
- ENUMERATED für SecurityLevel/VerifiedBootState, BOOLEAN für deviceLocked.
- Kettenprüfung je Verbindung bis zu den gepinnten Google-Roots.
- Echte Samsung-Kette verifiziert (status verified, hardware).

### Key Attestation korrigiert
- ASN.1-Auswertung an das offizielle Android-Schema angepasst (Challenge ist Feld 4,
  AuthorizationLists sind Felder 6/7, Application-ID enthält echte Paketnamen).
- Vollständige Kettenprüfung bis zu den gepinnten Google-Roots.
- Verified Boot und Device Locked aus RootOfTrust im Hardware-Bereich.
- Eigener strikter DER-Leser/-Schreiber mit funktionalen Tests.

### Produktionsreife und Qualitätssicherung
- Serverseitige Prüfung der Android Key Attestation gegen die gepinnten
  Google-Hardware-Roots; Sicherheitsstufe kommt aus der attestierten
  Key-Origin, nicht mehr aus der Client-Angabe (`server/time-tracking/attestation.js`).
- Offline-Warteschlange: fortlaufende Sequenznummer, strikte Reihenfolge,
  abgelehnte Vorgänge bleiben mit Serverantwort als `rejected` erhalten
  (Room-Migration 2→3), Widerruf/401–403 wird nicht mehr eingereiht,
  Sofort-Sync nach Offline-Buchung.
- Nachbuchung erfordert ein aktives Terminal am gewählten Objekt und einen
  passenden Ausweis; das Objekt ist im Formular wählbar.
- NFC-Ausweise: Sperren/Entsperren und Löschen in der Verwaltung.
- Terminal: Kommen/Gehen/Pause mit Pflicht-Auswahl, 30-Minuten-Fenster für
  frühes Gehen, Doppel-Scan-Schutz.
- PDF-Export: Stundenzettel je Mitarbeiter inklusive Unterschriftszeilen;
  Objektname korrekt aus `sites.data` gelesen.
- Repository: `node_modules` und `.DS_Store` nicht mehr versioniert.

### Betrieb
- Produktivinstanz unter `https://alfasecuritysoft.com/apleona` als
  systemd-Benutzerdienste (`wachtwerk-apleona`, `wachtwerk-apleona-proxy`).
- Unterpfad-Betrieb über `scripts/prefix-proxy.js` (`docs/SUBPATH_DEPLOYMENT.md`).

### Terminal
- UI-Redesign (Navy/Violett, Status-Chips, Rückmeldekarten) – siehe
  `docs/ANDROID_TERMINAL_UI.md`.
- Startsequenz mit bestehendem Logo und Schriftzug Wachtwerk-Pro.
- NFC Reader Mode statt Foreground Dispatch (Android 14+ blockiert
  PendingIntent-Starts).
