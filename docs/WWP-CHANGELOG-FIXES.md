# WWP - Fix-Chronik Qualitaetsrunde 2 (26.12.2026)

Basis: `e10865b` (main, Merge PR #6) · Branch: `fix/qualitaet-2026-12-26`.
Jeder Eintrag: urspruenglicher Fehler, Ursache, Dateien, Aenderung, neue Tests,
Ergebnis. Nicht belegte Punkte stehen ausdruecklich unter "Offen".

## 1. P1 - TOTP-Replay-Schutz nicht als Integrationstest belegt
- **Fehler:** `test/totp.test.js` trug den Namen „does not accept a replayed counter“, prueft aber nur die reine Funktion; die API-Ablehnung eines Replays war nicht getestet; Fehlversuche wurden nicht atomar gezaehlt (parallele Fehlversuche konnten die 5er-Grenze verfehlen).
- **Ursache:** Replay-Schutz liegt in `server/index.js` (Spalte `users.totp_last_counter`), nicht in `server/totp.js`; Fehlversuchs-Update las den Zaehler und schrieb danach.
- **Dateien:** `server/index.js`, `test/totp.test.js`, neu `test/totp-replay-integration.test.js`.
- **Aenderung:** Fehlversuche: ein atomares `UPDATE users SET totp_failed_attempts = totp_failed_attempts + 1, totp_locked_until = CASE WHEN … >= 5 …`. Replay-/Parallelschutz nutzt bereits das bedingte `UPDATE … WHERE totp_last_counter IS NULL OR totp_last_counter < $1` (nur ein Gewinner, sonst 409). Unit-Testname korrigiert; Integrationstests (5 Faelle) gegen frische DB + frischen Server.
- **Tests:** `test/totp-replay-integration.test.js` (4 Tests: Login+Counter+Replay, parallele Anfragen, Sperre/429/15 Min, Zeitfenster). Lokal laufen sie nur mit Owner-DB (`CREATEDB`); sie laufen im CI-Backend-Job (Postgres-Service, `WWP_SECURITY_OWNER_DATABASE_URL`).
- **Offen:** Nein (CI-Ergebnis siehe WWP-TEST-RESULTS.md).

## 2. P1 - Android-Dokumentation beschrieb alte HMAC-Registrierung
- **Fehler:** `android/README.md` nannte „Geraetesekret erzeugen und uebertragen“ und nur `X-Device-Id`/`X-Device-Token`.
- **Ursache:** Dokument nicht mit der ECDSA/Keystore-Erweiterung nachgezogen.
- **Dateien:** `android/README.md`, `docs/ANDROID.md`.
- **Aenderung:** Registrierungsablauf (UUID -> Attestation-Challenge 300 s -> Keystore-Key mit Attestation-Challenge -> Enrollment-Challenge 300 s -> signierte Registrierung `wwp-device-enrollment-v1` -> `pending`), Freigabe (`approve`) und separate Aktivierung (`activate`), Anfrage-Authentifizierung (`POST /terminal/auth/challenge`, 45 s, Header `X-Device-Id`/`X-Device-Challenge`/`X-Device-Signature`, Nachricht `wwp-device-auth-v1` mit Methode/Pfad/`sha256:<bodyHash>`, Verbrauch der Challenge, Replay 409, HTTPS-Pflicht 426), Statusmodell/Sperre/Widerruf, Schluesselrotation, Legacy-HMAC (`legacy_auth_allowed`, keine neuen HMAC-Geraete), Attestation-Status (`verified`/`failed`/`unsupported`).
- **Tests:** Doku-Abgleich gegen `server/time-tracking/time-tracking-router.js`, `device-security.js`, `auth/DeviceIdentity.kt` (manuelle Verifikation; kein Testfall notig).
- **Offen:** Nein (Doku).

## 3. P1 - Externe Offsite-Sicherung fehlte
- **Fehler:** Nur lokale Backups; keine externe Zweitkopie, kein Status.
- **Ursache:** Nicht implementiert; Doku verwies auf Betreiber-Pflicht.
- **Dateien:** neu `server/backup-offsite.js`, `server/index.js` (zwei Routen, Settings-Status), `db/migrations/016_backup_offsite.sql`, `public/main-app.js` (Offsite-Bereich im Backup-Panel, `main-app.js?v=15`), `server/views/app.html`, `.env.production.example`, `docs/PRODUCTION.md` §10, neu `test/backup-offsite.test.js`.
- **Aenderung:** AES-256-GCM-Verschluesselung mit eigenem `OFFSITE_BACKUP_KEY`; S3-kompatibler `PUT`/`GET` mit AWS-SigV4 (ohne SDK); eindeutige Objektnamen; Ruecklese-Verifikation (SHA-256 + Entschluesselung) vor Status `ok`; Protokoll `backup_offsite_runs`; Status/Runs-API (nur admin/management) und UI-Anzeige; ohne Konfiguration `not_configured` (HTTP 503) und keine Erfolgsmeldung; Download+Entschluesselung fuer Wiederherstellung.
- **Tests:** `test/backup-offsite.test.js` 9/9 (nicht konfiguriert, Verschluesselung/falscher Schluessel/Manipulation, Erfolg inkl. Download + Wiederherstellung ueber `saveUploadedBackup`/`readBackup`, falsche Zugangsdaten 403, Verbindungsabbruch, beschädigte Datei, unvollstaendiger Upload, kein Ueberschreiben, Doku/Status).
- **Offen:** Echter S3-/MinIO-E2E-Lauf mit echten Zugangsdaten (nur Mock getestet); Offsite-Wiederherstellung ueber die Admin-Oberflaeche ist nicht als eigener Knopf umgesetzt (Download+Entschluesselung als Modul/Funktion; lokaler Restore-Weg unveraendert).

## 4. P2 - Offene DMS-Freigaben mit veralteter Version (Backfill)
- **Fehler:** Vor der Versionsbindung offen gebliebene Antraege verwiesen auf eine aeltere Version.
- **Dateien:** neu `db/migrations/017_dms_approval_stale_backfill.sql`, neu `test/migrations-016-017.test.js`.
- **Aenderung:** Idempotentes `UPDATE … SET status='veraltet' … WHERE status='offen' AND current_version <> version_no` mit `RETURNING` -> `INSERT INTO dms_audit` (`approval_stale`, `migration_017_backfill`); Index auf offene Freigaben.
- **Tests:** `test/migrations-016-017.test.js` 3/3 (Idempotenz/Inhalt/Reihenfolge); DB-Lauf im CI (Migrationen laufen bei jedem CI-Start frisch, DMS-Jobs nutzen dms_approvals).
- **Offen:** Nein.

## 5. Bereits in der vorherigen Runde behoben (Basis dieses Branch)
Docker-Wachbuchablage, Objektbereich/aktive Vertretungen, Speicherfehler-Rueckmeldung (422), DMS-Ordnerbereiche + Berechtigungsverwaltung + versionsgebundene Freigaben, DST-sichere Zeitkorrekturen + atomare Zeitkonten, Wachbuch-SHA-Pruefung + vollstaendige Audit-Kette, Backup-Entpackgrenze, CSV-Formelschutz - siehe `docs/FEHLERBEHEBUNG-GESAMTBERICHT.md` (Commit `4019ff2`, CI 51997474459 9/9 gruen).

## 6. P1 (Runde 3, 27.12.2026) - Automatische 7-Tage-Loeschung von Offline-Buchungen
- **Fehler:** `SyncWorker.doWork` rief `dao.deleteOldConflicts(cutoff)` und `dao.deleteOldRejected(cutoff)` mit 7-Tage-Grenze -> ungeklaerte/abgelehnte Arbeitszeitbuchungen verschwanden nach 7 Tagen stillschweigend.
- **Dateien:** `offline/OfflineDatabase.kt` (Schema 4, neue Spalten, deleteAlt/deleteConflicts/delete entfernt), neu `offline/QueueStore.kt`, `offline/OfflineSyncEngine.kt`, `offline/ConflictExport.kt`, `offline/StorageGuard.kt`, `offline/SyncWorker.kt`, `offline/SyncQueue.kt`, `offline/SyncBatchProcessor.kt`, `MainActivity.kt`, `res/layout/activity_main.xml`, `res/values/strings.xml`, `app/build.gradle.kts` (Test-Deps), neue Tests `OfflineDataRetentionTest.kt` (21), `OfflineSchemaMigrationTest.kt` (2), `OfflineQueueStressTest.kt` (reject-Signatur).
- **Aenderung:** keine zeitbasierte Loeschung mehr; nur bestaetigt+Receipt wird entfernt; Konflikte/Ablehnungen dauerhaft mit Grund/Serverantwort/Originalinhalt; Konfliktverwaltung am Terminal (Uebersicht, Detail, Pruefvermerk, Export mit SHA-256); Speicherwaechter ohne Loeschung; Enqueue meldet nur bei nachweislicher Speicherung Erfolg.
- **Tests:** JVM `:app:testDebugUnitTest` 67/67 gruen (lokal ausgefuehrt), `:app:assembleDebug` gruen, `compileDebugAndroidTestKotlin` gruen; Instrumentationstests nicht ausgefuehrt (kein Emulator/KVM/Geraet).
- **Offen:** Server-Quarantaene-Upload (bewusst nicht gebaut), Instrumentationstest-Lauf auf Geraet/Emulator, 72-h-Hardwaretest.

## 7. DMS Eigenfreigabe der Geschaeftsfuehrung (27.12.2026, Branch fix/dms-eigenfreigabe-geschaeftsfuehrung)
- **Fehler:** `POST /api/dms/approvals/:id/decision` blockierte `submitted_by === user.id` fuer ALLE Rollen -> Geschaeftsfuehrung konnte eigene Dokumente nicht freigeben; die Freigaben-Liste setzte `canDecide=false` fuer eigene Antraege.
- **Dateien:** `server/dms/dms-router.js`, `db/migrations/018_dms_approval_self_approval.sql`, `public/main-app.js`, `server/views/app.html` (v16), `docs/DMS-PERMISSIONS.md`, `docs/DMS-SECURITY.md`, neu `docs/DMS-EIGENFREIGABE-TESTBERICHT.md`, neu `test/dms-self-approval.test.js`.
- **Aenderung:** Ausnahme nur fuer `management` (Eigenfreigabe); Protokollierung von `decided_role`/`approval_kind` (`self`/`foreign`) und Audit-Detail (Dokument-ID, Version, Benutzer, Rolle, Zeitpunkt, Status, Art); `canDecide` nutzt dieselbe Pruefung wie der Endpunkt, neues Feld `isSelf`; UI-Hinweis „Eigenfreigabe“.
- **Tests:** `test/dms-self-approval.test.js` 6/6 (echte API, alle 5 Szenarien + Doku/Frontend); bestehende DMS-Tests 26/26.
- **Offen:** keiner der fünf Szenarien; Browser-/CI-Lauf siehe WWP-TEST-RESULTS.md.

## 8. 30.12.2026 - Auto-Checkout device_id, Pause-Erinnerung, Debug-Registrierung

- **Fehler:** (a) Der Auto-Checkout nach langer Pause schrieb im INSERT `latestForEmployee.device_id`; dieses Feld kann null sein, der Insert scheiterte wiederholt an `null value in column "device_id" ... violates not-null` (Serverlogs 10:50–10:54). (b) Die Pause-Erinnerung war standortweit und mahnte fremde Pausen anderer Mitarbeiter am Standort. (c) Der Debug-Build der .de-Testinstanz konnte sich nicht mit dem Debug-Zertifikat registrieren; die Akzeptanz war auf den Release-Digest begrenzt.
- **Ursache:** (a) Insert verwendete das Gerät des letzten Ereignis statt des anfragenden Terminals. (b) Die offene-Pause-Abfrage filterte nur nach `site_id`, nicht nach Mitarbeiter. (c) `verifyAttestation` akzeptierte nur einen Signatur-Digest; der Router hatte keinen Testpfad für debug-signierte Geräte.
- **Dateien:** `server/time-tracking/time-tracking-router.js` (Insert `device.id`; CTE `current_employee`/Mitarbeiterfilter; `extraSigningDigest` aus `ANDROID_DEBUG_SIGNING_SHA256`; `ALLOW_DEBUG_DEVICES` test-only), `server/time-tracking/attestation.js` (optionaler zweiter Digest), `test/key-rotation.test.js` (Guard für beide Variablennamen angepasst, Absicht unverändert), neu `test/time-tracking-auto-checkout-regression.test.js`.
- **Aenderung:** Auto-Checkout schreibt `device.id` des anfragenden Terminals und `latestForEmployee.tag_id`; die Pause-Erinnerung bestimmt zuerst den aktuellen Mitarbeiter des Terminals und wertet dann nur dessen letzten Zustand aus. Der Debug-Pfad bleibt bei `ALLOW_DEBUG_DEVICES !== 'true'` und ohne `ANDROID_DEBUG_SIGNING_SHA256` wirkungslos; in der .com-Produktion nicht setzen.
- **Tests:** Time-Tracking-Suite 76/76 grün (inkl. 2 neuer Regressionstests), `test/key-rotation.test.js` 10/10. Die vollständige Suite hat nur environmentbedingte DMS-Fehler (hardcoded `172.18.0.2:5432`, nicht Code). Der echte Auto-Checkout wurde bewusst nicht mit einer Buchung ausgelöst (nur lesen/keine Freigabe).
- **Deployment:** `wachtwerk-apleona` 10:56:21 mit dem neuen Code neu gestartet; danach keine neuen „Automatisches Ausbuchen fehlgeschlagen“-Einträge. Nur `.de`-Testinstanz; `.com` unverändert.
- **Offen:** End-to-End-Auto-Checkout mit echter Buchung nicht ausgelöst (Test-/Freigabebedingung); E-01 auf dem Gerät nur 1.4.2/Schema 3, 1.4.3/17/Schema 6 ist der Nachweis-Build, aber nicht installiert; C-05 Check-in 12:22 erfolgreich (Event/Receipt, 1.4.2/16); zweites Kommen korrekt Duplikat; 1.4.3/17 installiert; Wiederholung/Offline/Secure offen.
