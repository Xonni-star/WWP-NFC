# Fehlerbehebung – Gesamtbericht (Gesamtaudit WWP-NFC)

## A. Ausgangszustand

- Ursprünglicher Commit: `0b74cec` (main, „Doku: CI-Nachlauf 51984272718 (Versuch 2 gruen) im Deploybericht")
- Arbeitsbranch: `fix/gesamtaudit-2026-12-26` (ab `0b74cec`, Wiederherstellungspunkt)
- Arbeitsbaum: sauber bis auf die bereits vorhandene, nicht versionierte Datei
  `docs/PHASE2-IMPLEMENTIERUNGSBERICHT.md` (unverändert gelassen) und `stash@{0}`
  (lokale Screenshots/Doku vor Update `48f24b1`, unverändert gelassen)
- Produktionsumgebungen (`alfasecuritysoft.com/apleona`, `.de/apleona`, Demo) wurden
  **nicht** verändert; es wurde kein Deployment vorgenommen.
- Testumgebung: lokale PostgreSQL-Testdatenbank (Docker-Container, `wachtwerk_browsertest`;
  `browsertest.env` zeigte auf die alte Container-IP, für Läufe per
  `BROWSER_TEST_ENV` auf die aktuelle IP umgelenkt), CI mit Service-Postgres.
- Lokaler Git-Stash und untracked Datei: unangetastet.

## B. Einzelne Fehlerbehebungen

### F1 (P1-3) Wachbuch-Dateispeicherung in Docker
- Bereich: Wachbuch-Speicher / Docker
- Dateien: `docker-compose.yml`, `server/backup.js` (Export `wachbuchStorageDir`), `docs/PRODUCTION.md`, `docs/DOCKER-INTEGRATION.md`, neu `test/wachbuch-docker-storage.test.js`
- Ursache: `server/wachbuch/storage.js` nutzt ohne `WACHBUKH_STORAGE_DIR` in Produktion `$HOME/.local/share/wachtwerk/wachbuch`, sonst `/tmp/wachbuch-test-storage`. Keine Compose-Datei setzte die Variable; im read-only-Produktionscontainer ist `$HOME` (User `node`) nicht schreibbar, `/tmp` ist tmpfs (flüchtig) → Anhänge nicht dauerhaft bzw. Upload-500.
- Änderung: `docker-compose.yml` setzt `WACHBUKH_STORAGE_DIR: /data/wachbuch` (gleiches Volume `wwp_data:/data` wie DMS/Backups, read-only-Root und `cap_drop: ALL` bleiben). `backup.js` exportiert `wachbuchStorageDir` (gleiche Pfadauflösung wie Storage). Doku: Ordner + Volume-Rechte (UID/GID 1000), Prüfliste.
- Begründung: Pfad eindeutig konfiguriert, kein pauschales Aufweichen des read-only-Dateisystems, keine zusätzlichen Capabilities; bestehende Volume-Struktur bleibt; Host-Installationen behalten den bisherigen Standardpfad (keine unzugänglichen Bestandsdateien).
- Auswirkungen: keine API-Änderung; bestehende DMS-/Backup-Pfade unverändert.
- Migration: keine DB-Migration. Betrieb: `wwp_data` muss `1000:1000` gehören (war bei Demo/Doku schon Voraussetzung, jetzt dokumentiert).
- Tests: `test/wachbuch-docker-storage.test.js` (Compose-Werte, read-only/cap_drop/USER node, Storage-Pfad = Backup-Pfad, Anhang nach Neustart-Auflösung lesbar, Speicherung unter `…/data/wachbuch`). 5/5 grün lokal. Docker-Integration (CI-Job) nutzt weiterhin die Prod-Override-Konfiguration.

### F2 (P1-4A) Objektleiter-Berechtigung: abgelaufene Zuordnungen/historische Dienste
- Bereich: Berechtigungen Hauptsystem
- Dateien: `server/state.js` (`scopeFor`, neu `scopedSiteIdsFor`)
- Ursache: `scopeFor` nahm Mitarbeiter in den Bereich einer Objektleitung auf, wenn sie irgendeine (auch abgelaufene/vergangene) `tempAssignments`-Zeile oder einen historischen Dienst am Objekt hatten.
- Änderung: Mitarbeiterbereich = Grundzuweisung `e.sites` **oder** am Stichtag gültige befristete Zuweisung (`from <= today <= to`). Aktive Vertretungen (`coverages`) erweitern weiterhin den Objektbereich; gemeinsame Funktion `scopedSiteIdsFor` für Hauptsystem und DMS.
- Begründung: historische Dienste bleiben objektbezogen sichtbar (`shifts` werden weiter nach `siteId` gefiltert), begründen aber keinen aktuellen Zugriff auf Personal-/Abwesenheitsdaten. Abwesenheiten/Anträge werden weiter über den Mitarbeiterbereich gefiltert.
- Auswirkungen: Mitarbeiter sehen weiter nur sich selbst; Vollrollen unverändert.
- Migration: keine.
- Tests: neu `test/scope-visibility.test.js` (abgelaufen/künftig/historischer Dienst ausgeschlossen, aktive Vertretung erweitert, gefilterte Sicht) 6/6 grün; `test/state.test.js` weiter grün.

### F3 (P1-4B) Speicher-/Synchronisationsfehler bei `syncReferencedTable`
- Bereich: State-Speicherung
- Dateien: `server/state.js`, `server/index.js`
- Ursache: `syncReferencedTable` verschluckte Zeilenfehler (nur `console.error`), `applyStatePatch` meldete danach Erfolg und Version → Teilspeicherung ohne Rückmeldung.
- Änderung: Fehler werden gesammelt; `applyStatePatch` rollt bei mindestens einer fehlgeschlagenen Zeile die gesamte Transaktion zurück und liefert `{ failed, failedCount }`; `PATCH /api/state` antwortet **422** mit klarer Meldung („keine Änderungen übernommen“) und den betroffenen Datensätzen. FK-blockierte Löschungen (23503, z. B. Zeiterfassung) bleiben erhalten und werden als `warnings` zurückgegeben + geloggt statt still verschluckt.
- Begründung: keine stillschweigend übersprungenen Datenänderungen; Referenzschutz bleibt wie bisher (bestehende Tests).
- Auswirkungen: gültige Saves unverändert; fehlerhafte Saves brechen sichtbar ab.
- Migration: keine.
- Tests: neu `test/state-save-failure-report.test.js` (rollback statt commit, 422-Meldung, Erfolgsfall) 3/3 grün; `test/state-save-integrity.test.js` grün.

### F4 (P2-8) Empfängerzuordnung Monatsmatrix
- Bereich: E-Mail/Mail
- Dateien: `server/mail.js` (`recipientsFor`)
- Ursache: befristete Zuweisungen zählten ohne Gültigkeitsprüfung, doppelte E-Mail-Adressen wurden mehrfach angeschrieben.
- Änderung: befristete Zuweisung zählt nur, wenn sie den Monat berührt (`from <= Monatsende` und `to >= Monatsanfang`); Grundzuweisung und Dienste im Monat wie bisher; Empfänger werden nach E-Mail (case-insensitiv) dedupliziert.
- Auswirkungen: Versand an dieselbe Person nur einmal; keine historische Fehlzuordnung.
- Migration: keine.
- Tests: in `test/scope-visibility.test.js` (3 Tests) grün.

### F5 (P1-5) DMS-Berechtigungen, Ordnerbereiche, Freigaben, Fristen
- Bereich: DMS
- Dateien: `server/dms/dms-router.js`, `server/dms/dms-permissions.js`, `public/main-app.js`, `server/views/app.html` (Asset-Version `main-app.js?v=14`), `docs/DMS-PERMISSIONS.md`, `docs/DMS-SECURITY.md`, neu `test/dms-permissions-folder-scope.test.js`
- Ursachen und Änderungen:
  1. **Ordner-Sichtbarkeit** (`GET /folders`): lieferte alle Ordner + Zähler an jede Rolle. Jetzt: Mitarbeiter sehen keine Ordner; Objektleitung/Vollrollen nur Ordner mit passendem `scope` und sichtbarer Elternkette; Dokument- und Kinderzähler nur aus sichtbaren Dokumenten/Kindern; `canManage` je Ordner.
  2. **Ordnerbereiche durchsetzen** (`scope`): wird jetzt bei Anlegen (Validierung; Objektleitung nur eigener Objektbereich, `allgemein` nur Vollrollen, ohne Angabe bei genau einem Objekt automatisch dieses), Umbenennen, **Verschieben** (neu: `parentId` in `PATCH /folders/:id`, Zyklus-/Bereichsprüfung, Audit `folder_move`), Löschen und Dokumentzuordnung (`canAssignToFolder`) geprüft. Dokumentliste unterstützt `?folderId=` nur für sichtbare Ordner.
  3. **Einheitliche Objektbereiche**: DMS-`userScope` nutzt jetzt `scopedSiteIdsFor` (eigene `site_ids` + am Stichtag aktive Vertretungen; abgelaufene Vertretungen zählen nicht).
  4. **Berechtigungen verwaltbar**: neue Endpunkte `GET/POST/PATCH/DELETE /api/dms/permissions` (nur `management` = `canAdminister`, serverseitig erzwungen; Validierung von Benutzer/Mitarbeiter/Objekt, Duplikat 409, mind. ein Recht, Audit `permission_grant`/`permission_change`/`permission_revoke` in derselben Transaktion); UI: Tab „Berechtigungen" im DMS (nur Geschäftsführung) mit Anzeige, Erteilen, Umschalten, Widerrufen.
  5. **Vertrauliche Dokumente**: die stille Ausnahme `&& user.role !== 'management'` entfernt — ausdrückliche `dms_permissions`-Freigabe ist jetzt für **alle** Rollen einschließlich Geschäftsführung erforderlich (wie dokumentiert), jede Einsicht wird protokolliert.
  6. **Versionen/Freigabe** (`G`): Einreichung und Entscheidung laufen in je einer Transaktion mit `FOR UPDATE`; offene Freigaben werden beim Hochladen einer neuen Version als `veraltet` geschlossen (Audit `approval_stale`); eine Entscheidung prüft `dokument.current_version === approval.version_no` und antwortet bei Versionskonflikt **409**, schließt den Antrag als `veraltet`; die Entscheidung gilt nur einmal (`UPDATE … WHERE status='offen'` mit rowCount-Prüfung); Versionsnummer wird unter Zeilensperre bestimmt (keine doppelten Versionsnummern).
  7. **Versionswiederherstellung** (`H`): Rollenprüfung `canRestoreVersion` (nur `management`/`admin`) zusätzlich zur `can_edit`-Prüfung; 403 + Audit `restore_version_denied` für andere Rollen.
  8. **Fristen** (`I`): `COALESCE(d.laeuft_ab, d.vertrag_bis)` bevorzugte immer `laeuft_ab`; jetzt durchgängig `LEAST(d.laeuft_ab, d.vertrag_bis)` (PostgreSQL-`LEAST` ignoriert NULL) in Deadlines (Filter, Sortierung, `tage`, `faellig_am`, `abgelaufen`), Übersicht „laufen bald ab“ und Sortierung `sort=ablauf`.
  9. **Audit** (`F`): Administrator sieht nur noch Einträge zu Dokumenten seines sichtbaren Bereichs; globale Einträge ohne Dokument-ID (Berechtigungen/Einstellungen) bleiben der Geschäftsführung vorbehalten.
  10. **Aufbewahrung** (`J`): `canPurge`/`aufbewahrung_tage` existieren, eine Aufbewahrungs-/Löschfunktion ist nicht implementiert; in `docs/DMS-PERMISSIONS.md` (§5c) ausdrücklich als „nicht aktiv“ gekennzeichnet. Keine automatische Löschung eingeführt.
- Auswirkungen: bestehende Dokument-Workflows bleiben; UI-Version erhöht (`main-app.js?v=14`), Browser müssen neu laden.
- Migration: keine DB-Migration.
- Tests: `test/dms-permissions-folder-scope.test.js` 12/12 grün; bestehende `test/dms-security-findings.test.js` etc. grün. Verhaltensprüfung der DB-Pfade übernimmt die CI (Backend-/Browser-/DMS-Audit-Jobs).

### F6 (P1-6) Zeiterfassung: Zeitzone, Atomarität, Zeitkonten, Sync-Pending
- Bereich: Zeiterfassung
- Dateien: `server/time-tracking/time-tracking-router.js`, `docs/TIME_TRACKING_IMPLEMENTATION_PLAN.md`, neu `test/time-tracking-corrections-timezone.test.js`
- Ursachen und Änderungen:
  1. **Zeitzone** (`POST /corrections`): `new Date(req.body.requestedTime).toISOString()` interpretierte `datetime-local`-Werte in der Systemzeitzone (UTC-Server → 1 h daneben). Neu `parseLocalDateTimeToUtc(value, 'Europe/Berlin')`: Werte mit Offset/`Z` direkt, lokale Werte DST-sicher über Zonenoffsets; nicht existierende Uhrzeit (Sommerzeitbeginn) und doppelt vorkommende Uhrzeit (Winterzeitbeginn) → **422** (`local_time_nonexistent`/`local_time_ambiguous`); ungültige Formate → 400. Speicherung als korrekter UTC-Zeitpunkt; Anlage + Audit in einer Transaktion.
  2. **Korrektur-Entscheidung** (`POST /corrections/:id/decision`): alle Schritte in einer Transaktion mit `FOR UPDATE OF c`, Statusprüfung, Schichtauflösung, bedingtem `UPDATE … WHERE status='pending'`, Event-Update (rowCount geprüft), Audit; jeder Fehler rollt vollständig zurück.
  3. **Zeitkonten**: `PATCH /time-accounts/:employeeId` (Upsert + Audit) und `POST /time-accounts/:employeeId/entries` (Konto sicherstellen, `FOR UPDATE` auf den Kontostand, Buchung, Saldo-Fortschreibung, Audit) jetzt in je einer Transaktion; identische Buchung (Zeitraum/Werte/Grund) → **409** statt Doppelbuchung.
  4. **Offline-Sync** (`GET /sync/pending/:clientId`): bewusst nicht implementiert (keine Client-Identität; Pending-Status lebt auf dem Terminal, `/sync/batch` ist über `operationId` idempotent). Endpunkt bleibt **501** mit `code: not_implemented` und ist nun in `docs/TIME_TRACKING_IMPLEMENTATION_PLAN.md` ausdrücklich als nicht implementiert dokumentiert; keine UI stellt ihn als verfügbar dar.
  5. **CSV-Export** (P2-10, gleiche Datei): Zellen mit führendem `=`, `+`, `-`, `@`, Tab/CR erhalten ein führendes Apostroph (Formel-Injection-Schutz), Escaping/Umlaute/Struktur unverändert; Berechtigungsfilter des Exports unverändert. Frontend-`csvExport` hatte den Schutz bereits.
- Tests: `test/time-tracking-corrections-timezone.test.js` 11 Tests (Winter/Sommer, beide DST-Konflikte, Offset/Z, ungültige Werte, TZ-Unabhängigkeit, Struktur-/Atomaritätsprüfungen) grün; `test/time-tracking-time.test.js` grün (23/23 zusammen).

### F7 (P2-7) Wachbuch: Anhangs-Integrität, Audit-Kette, Zuordnungsstatus
- Bereich: Wachbuch
- Dateien: `server/wachbuch/storage.js`, `server/wachbuch/audit.js`, `server/wachbuch/assignment.js`, `server/wachbuch/wachbuch-router.js`, `public/wachbuch-app.js`, neu `test/wachbuch-audit-integrity.test.js`
- Ursachen und Änderungen:
  1. **Anhangs-Integrität**: `sendAttachment` las die Datei ohne Prüfsummenvergleich. Jetzt wird die Datei gelesen, SHA-256 gegen `row.sha256` verglichen; Abweichung/fehlende Prüfsumme → `attachment_integrity` (500), Audit `attachment_integrity_failed`; unveränderte Dateien werden mit denselben Headern ausgeliefert. Dateityp-/Größenprüfung und sichere Speicherung unverändert.
  2. **Audit-Integrität**: `verifyAudit` prüfte nur die ersten ≤ 5000 Einträge und nie `wachbuch_audit_state`. Jetzt vollständige Prüfung der gesamten Kette per Keyset-Pagination in Seiten (REPEATABLE-READ-Snapshot, speicherbegrenzt), Prüfung von `prev_hash`, Hash je Eintrag und Vergleich `wachbuch_audit_state.last_hash` mit dem letzten Eintrag (auch leer/fehlend erkannt). Ein explizites `limit` liefert `complete:false`/`partial:true` und **nie** `ok:true`; Standard (ohne limit) ist die Vollprüfung. UI ruft ohne limit auf; Toast unterscheidet Teilprüfung.
  3. **Zuordnungsstatus**: `ensureAssignment` legte jede Zuordnung als `active` an — auch bereits abgelaufene befristete Zuweisungen/Dienste (nach jedem `rebuildAssignments` wieder aktiv). Jetzt sofortiger Status `expired`, wenn `valid_to` vor heute liegt; Datensätze bleiben historisch erhalten (nichts gelöscht), Berechtigung richtet sich weiter nach den Gültigkeitsdaten.
- Migration: keine.
- Tests: `test/wachbuch-audit-integrity.test.js` 9/9 grün (u. a. Kette 1200 Einträge, Manipulation, Zustandshash falsch/fehlend, Teilprüfung, manipulierter Anhang).

### F8 (P2-9) Backup: Entpackgrenze und Offsite-Kopie
- Bereich: Backup/Restore
- Dateien: `server/backup.js`, `docs/PRODUCTION.md` (§9 Rollen, §10 Offsite), neu `test/backup-gunzip-limit.test.js`
- Änderung: `zlib.gunzipSync` ohne Ausgabegrenze in `readBackup`/`saveUploadedBackup`; jetzt zentral `gunzipBackup` mit `maxOutputLength` (Standard 1024 MB, `BACKUP_MAX_UNCOMPRESSED_MB`), Überschreitung → kontrollierter Fehler `backup_too_large` (Upload abgewiesen, nichts gespeichert; `readBackup` → `null` + Log). Backup-/Restore-Format, Journal, Pfadsicherheit, paralleler Lock unverändert.
- Offsite-Zweitkopie: nicht implementiert/vorhanden; keine erfundene Verbindung. In `docs/PRODUCTION.md` §10 vollständig dokumentiert (Ziel, Verschlüsselung, Verifikation, Fehlererkennung, monatlicher Restore-Test; Status „nicht konfiguriert“, kein Erfolg wird gemeldet).
- Tests: 2/2 grün (gzip-Bombe abgewiesen ohne Datei, readBackup liefert null).

### F9 (P2-11) Datenbankrollen im Produktionsbetrieb
- Bereich: Deployment/Dokumentation
- Dateien: `docs/PRODUCTION.md` (§9), `docs/DMS-SECURITY.md` (§5.1/§5 ergänzt)
- Änderung: sichere Zwei-Rollen-Konfiguration beschrieben (Migrationsrolle Eigentümerin, Laufzeitrolle nur DML + Audit INSERT/SELECT, keine Superuser-Rechte, Audit-Schutz nicht durch Laufzeitrolle aushebelbar) inklusive konkreter Migrationsschritte für eine bestehende Ein-Rollen-Installation (Backup, Rollen, Ownership `REASSIGN OWNED`, Grants/Revokes, Env, Neustart, Verifikation, Rückrollweg). Keine Änderung an einer realen Datenbank.
- Code: keine Änderung; die App warnt im Ein-Rollen-Modus bereits im Log (`server/index.js`).

### F10 (P2-12) Android-Kompatibilität
- Geprüft: Android spricht `/api/time-tracking/terminal/*`, `/sync/batch`, `/devices`, `/tags`, `/events` und Attestation an; geändert wurden `/corrections` (Web), `/time-accounts` (Web), `/api/state` (Web), DMS (Web), Wachbuch-Download/Audit-Verify, CSV-Export (Web), Backup-Entpackgrenze. Keine android-relevante Antwortstruktur entfernt oder umbenannt; `sync/pending` war nie angebunden. Legacy-HMAC/`SyncBatchProcessor.kt` unangetastet.
- Tests: Android Unit-Tests/Debug-/Release-Build laufen unverändert im CI; Emulator-/Gerätetests nicht in dieser Runde ausgeführt (siehe Offene Punkte).

### F11 (P2-10) CSV-Formel-Injection
- siehe F6.5 (Server-Export `reports/export.csv`; Frontend-`csvExport` hatte bereits Schutz).

## C. Testergebnisse (lokal, 26.12.2026)

- Umgebung: Linux, Node 26.15.1, PostgreSQL-16-Docker-Container (`wachtwerk_browsertest`, `BROWSER_TEST_ENV` auf aktuelle Container-IP umgelenkt).
- `node --test --test-concurrency=1 "test/**/*.test.js"`:
  **397 Tests, 383 bestanden, 12 fehlgeschlagen, 2 übersprungen.**
  Die 12 Fehlschläge sind ausschließlich `test/wachbuch-security.test.js` und brechen an
  `WWP_SECURITY_OWNER_DATABASE_URL fehlt` (lokaler Testbenutzer hat kein `CREATEDB`; der Test
  braucht eine Owner-Rolle wie im CI-Service-Postgres). Kein Fehlschlag betrifft die
  geänderten Module; diese 12 Tests laufen im CI-Backend-Job.
- Gezielte neue Tests: `wachbuch-docker-storage` 5/5, `scope-visibility` 6/6,
  `state-save-failure-report` 3/3, `dms-permissions-folder-scope` 12/12,
  `time-tracking-corrections-timezone` 11/11, `wachbuch-audit-integrity` 9/9,
  `backup-gunzip-limit` 2/2 — alle grün.
- CI-Lauf **51997474459** (Pull Request #6, Commit `4019ff2`, Branch
  `fix/gesamtaudit-2026-12-26`): **9/9 Jobs grün** — Backend tests and syntax,
  DMS-Audit-Hardening, DMS-Audit P4, Docker-Compose-Integration (Neustart/Persistenz/
  Restore, mit read-only-Prod-Override), Browser-Tests (Webverwaltung),
  Backup-/Restore-Integration (DMS-Dateien), Android unit tests and debug build,
  Android release build, Documentation consistency. Der Backend-Job enthält die
  12 Wachbuch-Sicherheitstests (Postgres-Service, Owner-URL) und alle neuen Tests.
- Nicht ausgeführt (Gründe): echte Android-Gerätetests/Emulatorlauf (kein Gerät/Emulator in
  dieser Runde), echter Mailpit-Integrationstest (nur über CI-/Compose-Profil möglich,
  nicht Teil der bestehenden 9 CI-Jobs), manuelle Browserprüfung der neuen DMS-UI
  (CI-Browser-Suite deckt die bestehenden Flows ab).

## D. Offene Punkte

- **Freigabe-Versionierung/Backfill**: bestehende offene Freigaben (`status='offen'`) mit
  älterer Version werden erst bei der nächsten Entscheidung als `veraltet` erkannt;
  eine neue Version schließt offene Anträge sofort.
- **Aufbewahrung/endgültige Löschung**: nicht implementiert (bewusst), als nicht aktiv dokumentiert.
- **Offsite-Zweitkopie**: nicht konfiguriert; Konfiguration dokumentiert (PRODUCTION §10).
- **SMTP-Integrationstest mit Mailpit** (echter Versand/Eingang/Fehlerfälle): nicht neu
  implementiert; bestehende `test/mail.test.js` prüfen From-Header/Template ohne SMTP-Server.
  Ein Mailpit-E2E-Test bräuchte einen neuen CI-Schritt (nicht Teil der 9 bestehenden Jobs).
- **Docker-Wachbuch-Persistenz-E2E** (Upload → Container neu → Backup → Restore → SHA):
  durch `test/wachbuch-docker-storage.test.js` (Konfiguration/Pfad/Neustart) und die
  bestehende Compose-Integration (CI) abgesichert; der Wachbuch-Uploadpfad wird im
  Browser-Test `wachbuch-ui` und im Backend-Test `wachbuch-security` geprüft. Ein
  vollständiger Docker-Restore-E2E für Wachbuch-Anhänge in `scripts/docker-integration-test.sh`
  ist noch nicht ergänzt (offen).
- **Echte Android-Hardware/Emulator-Tests**: nicht ausgeführt; nur Unit-Builds im CI.
- **Lokale Browser-Suite** wurde in dieser Runde nicht gestartet; sie läuft im CI.
- **`.de/apleona`/Demo/.com**: kein Deploy (nur auf ausdrückliche Freigabe).

## E. Abschlussbewertung

| Bereich | Vorher | Nachher | Status |
|---|---|---|---|
| Docker-Speicherung | Wachbuch im Container nicht persistent/read-only-Problem | `WACHBUKH_STORAGE_DIR=/data/wachbuch` auf `wwp_data`, geprüft | behoben (Unit)/CI-Integration |
| Berechtigungen | historische Dienste/abgelaufene Zuweisungen erzeugten Zugriff; stille Speicherfehler | nur aktuelle Zugehörigkeit/aktive Vertretung; 422 + Rollback | behoben + Tests |
| DMS | Ordner ohne Sichtbarkeitsprüfung, scope wirkungslos, keine Rechteverwaltung, Freigabe nicht versionssicher | Ordnerbereich durchgesetzt, Rechte-API+UI, versionsgebundene atomare Freigabe, korrekte Fristen, Audit begrenzt | behoben + Tests, CI-offen |
| Zeiterfassung | lokale Zeit als UTC fehlinterpretiert, nicht atomar | Berlin-DST-sicher, Entscheidungen/Konten atomar, Doppelbuchung 409 | behoben + Tests |
| Wachbuch | Download ohne SHA-Prüfung, Audit nur 5000/ohne Zustandshash, abgelaufene Zuordnung wieder „aktiv“ | Vollprüfung + Zustandshash, Integritätsprüfung, Status `expired` | behoben + Tests |
| Backup/Restore | unbegrenztes `gunzipSync`, Offsite nicht beschrieben | Entpackgrenze, Offsite-Doku/Status offen | teilweise (Offsite offen) |
| E-Mail | abgelaufene Zuweisungen/Duplikate in Empfängerliste | Zeitraumprüfung + Dedupe; Mailpit-E2E offen | teilweise |
| Android | – | keine Serververtragsbrüche; Unit/Builds im CI, Gerätetests offen | geprüft/offen |
| Dokumentation | teils veraltete Aussagen | DMS-, Produktions-, Time-Tracking-Doku + Changelog + dieser Bericht | aktualisiert |
