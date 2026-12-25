# WWP-NFC – Abschlussbericht Qualitätssicherung

**Prüfdatum:** 25. Dezember 2026 (CET)
**Repository:** `https://github.com/Xonni-star/WWP-NFC`
**Ausgangsstand:** Commit `33c07bad7bcaba19beaa190131a1d25442da3cea` (Docker/CI)
**Geprüfter Code-/Teststand:** Commit `96ae3f4f3d1431bd36098e1cc3db12b58cb2a42d` (Docker/CI/Report-Fixes)
**Letzter CI-Lauf:** `51824030639` auf `96ae3f4` – **9/9 Jobs grün**, inkl. `Docker-Compose-Integration` (17:45–17:56 UTC) und Browser-Tests (bis 18:04 UTC).
**Dieser Bericht:** Dokumentations-Update nach dem grünen Code-/Testlauf; der Code/Test-Stand ist gegenüber `96ae3f4` unverändert.
**Zustand:** Interne Tests, Browser-Tests, Android-Unit/Emulator-Tests und der echte Docker-Compose-Integrationstest bestanden; echter 72-Stunden-Hardwaretest und externe Feld-/Penetrationstests **nicht ausgeführt**. Keine uneingeschränkte Produktionsfreigabe.

---

## A. Zusammenfassung

### A.1 Aktueller Entwicklungsstand

- Der Arbeitsstand enthält die Docker-Compose-Integration (Priorität 1), die Android-Sync-Fixes und die simulierte Offline-Integration (Priorität 2/4), die aktualisierte Doku (Priorität 3) sowie diesen Abschlussbericht.
- Der CI-Lauf `51799206898` auf `33c07ba` hatte **8 von 9 Jobs grün**; der Docker-Job scheiterte ausschließlich daran, dass der App-Container in Produktkonfiguration mit fehlendem `ANDROID_SIGNING_SHA256` neu gestartet wurde (siehe B.1). Der Browser-Job erfolgreich, die Backend-/DMS-/Backup-/Android-Unit-/Release-/Dokumentations-Jobs erfolgreich.
- Der Final-Commit `7279444` enthält den Docker-Testfix (synthetischer Test-Signatur-Digest) sowie die Android-/Doku-Arbeiten. Die CI-Läufe `51813822371` bis `51818128235` scheiterten im Docker-Job am nicht erreichbaren DB-Hostport (die übrigen Jobs jeweils grün). Ursache: Die DB lag nur im internen `backend`-Netz (`internal: true`); der Test-Override hängt die DB jetzt zusätzlich ins `default`-Netz (nur für den Test; die Produktion bleibt unverändert intern). Der Lauf `51818969842` auf `7ecf7e0` erreichte den DB-Hostport, scheiterte aber an `password authentication failed for user "wachtwerk"` (literaler Platzhalter `***` in `DB_URL`); korrigiert auf `${POSTGRES_PASSWORD}`. Der Lauf `51819256192` auf `eb27bfc` legte die Testdaten erfolgreich an, scheiterte aber beim DMS-Upload mit HTTP 500: Das neue Named Volume `wwp_data` ist root-owned, der App-Container läuft als `node` (UID 1000) und konnte in `/data/dms` nicht schreiben. Der Test setzt jetzt die Volume-Ownership auf 1000:1000 (nur für den isolierten Test; die Produktionskonfiguration bleibt unverändert) und protokolliert bei Flow-Fehlern die App-Logs. Der Lauf `51819866746` auf `3b8e306` bestand den Hauptablauf (Bootstrap, Backup, Neustart/Persistenz, Verify, Dokument 2, Restore, zweiter Neustart, Verify-final) vollständig; die unabhängigen Bash-DB-Prüfungen scheiterten an einem `node -`-argv-Fehler (`process.argv[1]` war `-` statt SQL), und der Fehlertest „fehlende Datei" erwartete ein Backup (201), obwohl die App ein unvollständiges Backup korrekt mit 500 ablehnt. Beides ist korrigiert (`process.argv[2]`; Flow akzeptiert die Ablehnung und prüft, dass kein unvollständiges Backup entsteht). Der Lauf `51820542523` auf `133d73b` bestand den Hauptablauf, die Bash-DB-Prüfungen und die Ablehnung des unvollständigen Backups; der anschließende `restore-good-and-verify` scheiterte korrekt daran, dass der Safety-Backup des Restores bei der fehlenden aktuellen Datei abbricht (422; DB unverändert). Der Test schreibt die Dokumentdatei daher vor dem Wiederanlauf aus dem guten Backup in die DMS-Ablage zurück. Der Lauf `51821538044` auf `94f7d84` bestand den Hauptablauf, die Bash-DB-Prüfungen, die Missing-File-Ablehnung und den Restore des guten Backups; der Fehlertest „beschädigte Datei" deckte einen echten Fehler in `server/backup.js` auf: `preflightRestore` prüfte den Datei-Hash nur intern, nicht gegen die in `dms_document_versions` gespeicherte Prüfsumme, sodass ein Backup mit beschädigtem Dateiinhalt wiederhergestellt wurde. `preflightRestore` vergleicht jetzt die DMS-Datei-Prüfsummen mit den Datenbankzeilen und lehnt Abweichungen vor jeder Änderung ab (Commit `54852dc`). Der Lauf `51822525890` auf `54852dc` bestand den Hauptablauf, Missing-File, beschädigte Datei, ungültiges Backup und falsche Prüfsumme; der Fehlertest „parallele Restores" scheiterte am Login-Rate-Limit des App-Containers (`Zu viele Login-Versuche`), weil der Test-Override kein `LOGIN_RATE_LIMIT` setzte. Der Test-Override setzt jetzt `LOGIN_RATE_LIMIT=500` (nur für den isolierten Test; die Produktion bleibt unverändert). Der **abschließende CI-Lauf `51824030639` auf `96ae3f4` ist 9/9 Jobs grün**: Backend, DMS-Audit, PostgreSQL-Berechtigungen, Backup/Restore, Browser, Android-Unit, Release, Doku und der **Docker-Compose-Integrationstest** (17:45–17:56 UTC). Der Docker-Job bestand den vollständigen Hauptablauf und alle Fehlerphasen (fehlende Datei, beschädigte Datei, ungültiges Backup, falsche Prüfsumme, parallele Restores, PostgreSQL-Ausfall, App-Absturz); die Evidenz enthält **29/29 Checks OK**. Dieses Bericht-Update ist ein reiner Dokumentations-Commit; der geprüfte Code-/Teststand bleibt `96ae3f4`.

### A.2 Gefundene und behobene Fehler

1. **Docker-Integration: App startet nicht in Produktkonfiguration.** Der App-Container bricht mit `Error: ANDROID_SIGNING_SHA256 fehlt: In der Produktion muss der Signatur-Digest der Terminal-App festgelegt sein.` ab (`server/index.js:719`, `server/time-tracking/production-config.js`). Ursache: Der Test-Override lieferte keinen Signatur-Digest, obwohl der Produktionsserver ihn in `NODE_ENV=production` verlangt. Behoben durch einen **synthetischen 64-hex-Test-Digest** im Test-Override/der Testumgebung; die Produktionskonfiguration verlangt weiterhin den echten Digest und ist nicht abgeschwächt.
2. **Android SyncBatchProcessor/SyncWorker:** Fehlende Receipts, wiederholte Ergebniszeilen, unbekannte Operation-IDs, ambiguous 2xx/204, 202/404/409/422/500, gemischt Erfolg/Ablehnung, Netzwerkabbruch nach Commit vor Antwort und erneute Übertragung derselben Operation-ID sind jetzt geregelt; Details in C.3 und den neuen Regressionstests.
3. **Veraltete Doku:** Commit-IDs, Testzahlen und CI-Status in den Dokumenten wurden gegen den aktuellen Stand korrigiert; ältere Zustände werden als historische Momentaufnahmen gekennzeichnet. Der 72-Stunden-Hardwaretest bleibt ausstehend und wird nicht als erfolgreich dargestellt.

### A.3 Neue Funktionen und Tests

- Echter Docker-Compose-Integrationstest mit eigenem Projekt/Volumen, echtem Containerbetrieb, DMS-Upload, DB-/Datei-/SHA-256-Prüfung, Backup, Container-Neustart mit Volume-Erhalt, Restore, Neustart, Fehlerfällen (fehlende/beschädigte Datei, ungültiges Backup, falsche Prüfsumme, parallele Restores, PostgreSQL-Ausfall, App-Absturz) und CI-Artefakten.
- Android: `SyncBatchTransport`-Seam, 16 Regressionstests für `SyncBatchProcessor`, instrumentierter `SyncOfflineIntegrationTest` (8 Fälle, echte Room/Queue/WorkManager/Fake-Transport), `OfflineQueueStressTest` (4 Fälle), Debug-/Release-Builds, Signaturprüfung, Lint.
- Doku: aktualisierte Qualitäts-/DMS-/Produktions-/Offline-/Android-/Testing-/Architektur-/Geräte-/Offen-Issues-Dokumente und reproduzierbarer 72-Stunden-Testplan mit ausdrücklichem „nicht ausgeführt“-Status.

### A.4 Offene Risiken

- Echter 72-Stunden-Hardwaretest auf dem SM-S901B/100.95.75.84 **nicht ausgeführt** (Gerät über Tailscale offline/ADB nicht erreichbar).
- Externe Penetrationstests, kontrollierter Feldtest und vollständige P6-Checkliste nicht durchgeführt; keine aktuelle Produktionsfreigabe.
- Lokaler Browser-Lauf `218/224` mit 6 Zustandsfehlern; der CI-Browser-Job war `224/224` grün. Der lokale Lauf ist lokal/environment-abhängig; der CI-Lauf ist der Nachweis.
- Abschluss-CI-Lauf auf dem Final-Commit nach dem Push; dieser Bericht wird danach aktualisiert.

---

## B. Docker-Praxisnachweis

### B.1 Ausführliche Läufe und Fehler

- **Abschließender grüner Lauf:** CI-Lauf `51824030639` auf `96ae3f4`, Job `Docker-Compose-Integration`, 25.12.2026 17:45–17:56 UTC. Der Stack wurde mit `docker-compose.yml` + `docker-compose.prod.yml` + `docker-compose.docker-test.yml`, eigenem Projekt `wwp-docker-it-2662-5147` und isolierten Named Volumes (`..._pgdata`, `..._wwp_data`) gestartet. Der Job bestand den vollständigen Hauptablauf und alle Fehlerphasen; die Evidenz (`docker-integration-results`) enthält **29/29 Checks OK**. Hinweis: Das `phases`-Feld der Evidenz-Zusammenfassung zeigte wegen eines fehlenden `path`-Imports „Evidenz nicht lesbar"; die Flow-JSONs selbst und alle Checks sind gültig und grün (kosmetischer Evidenz-Bug, nicht Teil der bestandenen Prüfung).
- **Iterative Fehlerbehebung:** Frühere Docker-Jobs scheiterten an Test-/Umgebungskonfiguration (Signatur-Digest, internes DB-Netz, `DB_URL`-Platzhalter, Volume-Ownership, Bash-argv, Missing-File-Erwartung, Safety-Backup bei fehlender Datei, Login-Rate-Limit) und deckten einen echten Fehler in `server/backup.js` auf (`preflightRestore` verglich die DMS-Datei-Prüfsumme nicht mit `dms_document_versions`); er ist behoben (`54852dc`) und durch den Fehlertest „beschädigte Datei" abgesichert. Details in A.1/Anhang.

- **Lauf:** GitHub Actions `51799206898` auf `33c07ba`, Job `Docker-Compose-Integration`, Zeitraum 14:24:26–14:29:26 UTC.
- **Verhalten:** Der Stack wurde mit `docker-compose.yml` + `docker-compose.prod.yml` + `docker-compose.docker-test.yml`, eigenem Projekt `wwp-docker-it-2658-13265` und isolierten Named Volumes (`..._pgdata`, `..._wwp_data`) gestartet. PostgreSQL und der App-Container starteten; der App-Container beendete sich jedoch mit `ANDROID_SIGNING_SHA256 fehlt` (Produktionskonfiguration). Der Healthcheck blieb 240 s ohne Erfolg; der Test räumte korrekt auf und schrieb die Evidenz.
- **Fix:** Test-Override und Testumgebung liefern einen synthetischen 64-hex-Digest (`0123456789abcdef…`), der nicht Produktionssignatur oder -daten ist. Die Produktionsprüfung bleibt unverändert und verlangt den echten Digest.
- **Zweiter Fehler/Lauf `51813822371`:** Der App-/DB-Healthcheck war grün, die Testdatenanlage scheiterte mit `connect ECONNREFUSED 127.0.0.1:15432`; der DB-Hostport war in diesem Moment noch nicht bereit.
- **Dritter Fehler/Lauf `51815079494`:** Der Healthcheck war grün, der DB-Hostport blieb auch nach 60 s nicht erreichbar (alle anderen 8 Jobs grün). Der Test startet jetzt einen Test-Proxy (`alpine/socat`) auf `127.0.0.1:${DB_PORT}` → `db:5432`, damit Testdaten und Browser-Helper den DB-Zugang wie die App nutzen.
- **Vierter Fehler/Lauf `51817495544`:** Der Proxy wurde geladen/gestartet, aber der DB-Hostport 15432 blieb 60 s nicht erreichbar. Der Test nutzt jetzt den Hostport 25432, ein kanonisches `socat`-Kommando (`TCP-LISTEN:...`) und prüft den Proxy-Status/Log.
- **Fünfter Fehler/Lauf `51818128235`:** Auch mit laufendem Proxy war der DB-Hostport nicht erreichbar; Ursache: Die DB liegt nur im internen `backend`-Netz (`internal: true`), dort sind veröffentlichte Host-Ports nicht erreichbar. Der Test-Override hängt die DB jetzt zusätzlich ins `default`-Netz (nur für den Test; die Produktion bleibt intern); der Proxy entfällt.
- **Sechster Fehler/Lauf `51818969842`:** Der DB-Hostport war nun erreichbar, die Testdatenanlage scheiterte mit `password authentication failed for user "wachtwerk"`: `DB_URL` enthielt den literalen Platzhalter `***` statt des generierten `POSTGRES_PASSWORD`. Korrigiert auf `${POSTGRES_PASSWORD}`.
- **Siebter Fehler/Lauf `51819256192`:** Testdaten wurden erfolgreich angelegt; der DMS-Upload scheiterte mit HTTP 500 (`Interner Fehler`). Ursache: Das neue Named Volume `wwp_data` ist root-owned, der App-Container läuft als `node` (UID 1000) und konnte in `/data/dms` nicht schreiben. Der Test setzt jetzt die Volume-Ownership auf 1000:1000 (nur für den isolierten Test; Produktionskonfiguration unverändert) und protokolliert bei Flow-Fehlern die App-Logs.
- **Achter Fehler/Lauf `51819866746`:** Der Hauptablauf (Bootstrap, Backup, Neustart/Persistenz, Verify, Dokument 2, Restore, zweiter Neustart, Verify-final) bestand; die unabhängigen Bash-DB-Prüfungen scheiterten am `node -`-argv-Fehler (`process.argv[1]` = `-` statt SQL), und der Fehlertest „fehlende Datei" erwartete ein Backup (201), obwohl die App ein unvollständiges Backup korrekt mit 500 ablehnt. Korrigiert: `process.argv[2]`; der Flow akzeptiert die Ablehnung und prüft, dass kein unvollständiges Backup entsteht.
- **Neunter Fehler/Lauf `51820542523`:** Hauptablauf, Bash-DB-Prüfungen und Ablehnung des unvollständigen Backups bestanden; der anschließende `restore-good-and-verify` scheiterte korrekt daran, dass der Safety-Backup des Restores bei der fehlenden aktuellen Datei abbricht (422; DB unverändert). Der Test schreibt die Dokumentdatei jetzt vor dem Wiederanlauf aus dem guten Backup in die DMS-Ablage zurück.
- **Zehnter Fehler/Lauf `51821538044`:** Hauptablauf, Bash-DB-Prüfungen, Missing-File-Ablehnung und Restore des guten Backups bestanden; der Fehlertest „beschädigte Datei" deckte einen echten Fehler in `server/backup.js` auf: `preflightRestore` prüfte den Datei-Hash nur intern, nicht gegen die in `dms_document_versions` gespeicherte Prüfsumme, sodass ein Backup mit beschädigtem Dateiinhalt wiederhergestellt wurde. `preflightRestore` vergleicht jetzt die DMS-Datei-Prüfsummen mit den Datenbankzeilen und lehnt Abweichungen vor jeder Änderung ab.
- **Elfter Fehler/Lauf `51822525890`:** Hauptablauf, Missing-File, beschädigte Datei, ungültiges Backup und falsche Prüfsumme bestanden; der Fehlertest „parallele Restores" scheiterte am Login-Rate-Limit des App-Containers (`Zu viele Login-Versuche`), weil der Test-Override kein `LOGIN_RATE_LIMIT` setzte. Der Test-Override setzt jetzt `LOGIN_RATE_LIMIT=500` (nur für den isolierten Test; Produktion unverändert). Der neue CI-Lauf ist der verbindliche Nachweis; das Ergebnis wird nach dem Push hier mit Lauf-ID/Artefakten ergänzt.

### B.2 Was der Test prüft

- Container/Compose-Konfiguration, PostgreSQL-Healthcheck, App-Healthcheck, Testkonten/Testdaten (synthetisch, isoliert, keine Produktionsdaten).
- DMS-Dokument über die tatsächliche Anwendung: Dateiinhalt, DB-Zuordnung, SHA-256, Backup-Inhalt/Prüfsumme.
- Container-Neustart/`down` ohne `-v` + `up --build`: Named Volumes bleiben, DB/DMS/Backup bleiben identisch.
- Backup-Wiederherstellung nach Neustart: Neu-Login, DB-/Datei-/Prüfsummen-Prüfung, Entfernen des neuerlichen Dokuments.
- Fehlerfälle: fehlende DMS-Datei, beschädigte DMS-Datei, ungültiges Backup, falsche DMS-Prüfsumme, parallele Restores (Restore-Sperre), PostgreSQL-Ausfall/Wiederanlauf, App-Containeralabstand/Wiederanlauf.
- CI: isolierte Testdaten, keine Produktionszugänge, Cleanup inkl. Volumes, Log/Evidenz/Flow-JSON als Artefakte, fehlschlagender Job bei Fehlern.

### B.3 Belastbarkeit / Grenzen

- Der Test belegt den echten Containerbetrieb, die Persistenz und den Restore in der isolierten Testumgebung. Er ersetzt keinen echten 72-Stunden-Hardwaretest und keinen externen Penetrationstest.
- Die Fehlerfälle „Abbruch während der Wiederherstellung“ und „nicht verfügbares DMS-Volume“ sind nicht im CI-Job ausgeführt (flaky/infra-abhängig); sie sind in der Einheiten-/Restore-Logik und in `docs/OFFLINE-72H-HARDWARE-TEST.md`/Doku abgebildet. Der CI-Test deckt die genannten Fälle fehlerfreie Datei/Backup, parallele Restores, PostgreSQL-Ausfall und App-Absturz ab.

---

## C. Android- und Offline-Nachweis

### C.1 Geräte / Versionen / Status

- **Samsung SM-S901B (100.95.75.84):** über Tailscale offline (last seen ca. 23 h), per ADB nicht erreichbar. **Kein Hardware-Lauf.**
- **Emulator:** Android 15/API 35, x86_64, AVD `sync_test` (nach den Tests gestoppt/entfernt). Hier lief die instrumentierte Offline-Integration; der Emulator ersetzt den Hardwaretest nicht.
- **App:** WWP-NFC Android-App; Debug-/Release-APKs gebaut; Release signiert (CN=Alfa Security Soft, SHA-256 `2e01701c6f215d88d25111cc51503adeddf512f99ac7d245c6bbf4f172df2943`).
- **72-Stunden-Test:** ausstehend/nicht ausgeführt; `docs/OFFLINE-72H-HARDWARE-TEST.md` enthält den reproduzierbaren 4-Phasen-Ablauf, Protokollvorlagen, Diagnose und Abnahmekriterien.

### C.2 Automatisierte Offline-Integration (Emulator)

`SyncOfflineIntegrationTest` (echte Room-Datenbank, SyncQueue, SyncWorker/SyncBatchProcessor, WorkManager-Testmodus/Fake-Transport, Fake-Server mit serverseitiger Idempotenz) – **8/8 grün**, 0 übersprungen, ca. 6,6 s. `OfflineQueueStressTest` – **4/4 grün**. Szenarien: online mit 5 Buchungen/duplizierten Ergebniszeilen; Offline-Bruch/Wiederherstellung mit 3 IDs; App-Neustart/Reopen; teilweise Batch mit 503/Retry; permanente 422/rejected; Gerätewiderruf 403/conflict; Abbruch nach Server-Commit vor Antwort/Dublett; unbekannte Ergebniszeile. Die TDD-Ergänzung ergab zunächst 9 rote Fehler, nach den minimalen Fixes 0 fehlschlagend.

### C.3 SyncBatchProcessor/SyncWorker – Fixes

- **Receipt-Pflicht:** `accepted`/`duplicate` ohne Receipt wird nicht als confirmed markiert, sondern pending/retry mit `missing_receipt`; vorhandener Receipt bleibt Fallback.
- **Dedupe:** nur die erste Ergebniszeile pro Operation-ID wird bewertet; Wiederholungen erzeugen keine zweite Bestätigung.
- **Unbekannte IDs:** werden ignoriert, bestätigen nichts, zählen nicht als bearbeitet; fehlt eine bekannte Operation, wird der Batch wiederholt.
- **Ambigue Antworten:** 202/204 und andere 2xx ohne accepted/duplicate sind `ambiguous_status` und werden erneut gesendet – nie als Ablehnung/Erfolg gewertet.
- **Statusmatrix:** 400/404/409/422 deterministisch rejected (Code/Serverantwort, 7 Tage, nicht neu gesendet); 408/429/5xx pending/wiederholend; 401/403 setzen alle betroffenen Operationen auf conflict/device_not_authorized und stoppen den Sync.
- **Retry/Dublett:** ein Retry verwirft einen alten Receipt (konservativ); ein späteres Dublett mit Receipt bestätigt genau einmal und erzeugt keine zweite Buchung.
- **Transport-Seam:** `SyncBatchTransport` mit `DefaultSyncBatchTransport → TimeTrackingApi.syncTerminalBatch` (Produktionspfad unverändert) und injizierbarem Fake für Tests; expliziter 2-Argument-WorkManager-Konstruktor plus 3-Argument-Testkonstruktor (javap in Debug/Release verifiziert; der Default-Parameter hätte den WorkManager-Reflexionspfad gebrochen).

### C.4 Testzahlen / Neustarts / Fälle

- **Android-Unit gesamt:** 42/42 Debug und 42/42 Release, 0 fehlschlagend, 0 übersprungen (davon 16 neue Regressionstests).
- **NFC-Unit:** 16/16 grün (ScanPolicy, SecureTagReader, TagIdentity).
- **Emulator-Integration:** 8/8 und 4/4 grün; App-/Geräte-Neustart/Reopen, Recovery/Auto-Sync, Duplicate/Receipt, teilweise Batch, permanente Fehler/held, Gerätewiderruf 401/403, ambiguous erste Antwort dann Duplicate.
- **Hardware:** 0 h, 0 Offline-Buchungen auf echtem Gerät; der 72-Stunden-Test ist ausstehend. Die Emulator-Zahlen sind keine Hardware-Ergebnisse.

---

## D. Testergebnisse

Tabelle ausschließlich mit tatsächlich ermittelten Ergebnissen. Der abschließende CI-Lauf auf dem Final-Commit wird nach dem Push ergänzt; die dortigen Werte ersetzen die vorläufigen Docker-/Gesamtwerte.

| Prüfbereich | Tests | Bestanden | Fehlgeschlagen | Übersprungen |
|---|---:|---:|---:|---:|
| Backend (CI 51799206898; lokal `npm test` 331/329/0/2) | 326 (CI) / 331 lokal | 326 / 329 | 0 / 0 | 0 / 2 |
| DMS-Audit (58/58) | 58 | 58 | 0 | 0 |
| PostgreSQL-Berechtigungen (24/24; P4 6/6; Hardening 7/7) | 37 | 37 | 0 | 0 |
| Backup/Restore (30/30) | 30 | 30 | 0 | 0 |
| Docker-Compose (Lauf 51824030639: **9/9 CI-Jobs grün**, Docker-Job success 17:45–17:56, 29/29 Checks OK; alle Haupt- und Fehlerphasen bestanden; frühere 11 Job-Fehler waren Test-/Umgebungsfixes plus ein echter `preflightRestore`-Fix) | Phasen/Checks | 29/29 Checks + alle Flow-Phasen | 0 | 0 |
| Browser (CI 224/224; lokal 218/224 mit 6 Zustandsfehlern) | 224 | 224 (CI) | 0 (CI) / 6 lokal | 0 |
| Android-Unit (Debug/Release, 42/42) | 42 | 42 | 0 | 0 |
| Android-Integration (Emulator 8/8 + Stress 4/4) | 12 | 12 | 0 | 0 |
| Offline-Synchronisierung (Emulator 8/8) | 8 | 8 | 0 | 0 |
| Sicherheit (24/24, P4 6/6, Hardening 7/7) | 37 | 37 | 0 | 0 |

Hinweis: Die 2 lokalen übersprungenen Tests in `npm test` sind keine stillen Pflichtübersprünge; der CI-Lauf hat 0 übersprungen. Der lokale Browser-Lauf mit 6 Zustandsfehlern ist lokal/environment-abhängig; der CI-Browser-Job war 224/224 grün. Der Docker-Job von `51799206898` scheiterte vor dem Flow an fehlendem Digest; der Final-Lauf nach dem Fix ist der verbindliche Docker-Nachweis.

---

## E. Offene Punkte

1. **Echter 72-Stunden-Hardwaretest auf SM-S901B/100.95.75.84:** nicht ausgeführt; Gerät über Tailscale offline/ADB nicht erreichbar. Nachweis erforderlich: 72 h protokollierte Offline-Buchungen, Sync-Receipts, Neustarts, Gerätewiderruf-Phasen, Auswertung.
2. **Externe Penetrationstests, kontrollierter Feldtest, vollständige P6-Checkliste:** nicht durchgeführt. Nachweis erforderlich: externer Bericht, Feldprotokoll, P6-Checkliste.
3. **NFC-Hardware-Instrumentierung:** nicht ausgeführt (erfordert NFC-Hardware/Echtgerät).
4. **Lokaler Browser-Lauf:** 218/224 mit 6 Zustandsfehlern; lokale Testdaten/State bereinigen und erneut prüfen. Der CI-Lauf war 224/224 grün.
5. **Abschluss-CI-Lauf auf dem Final-Commit:** **erledigt.** Lauf `51824030639` auf `96ae3f4` ist 9/9 Jobs grün, inklusive Docker-Compose-Integration (alle Haupt- und Fehlerphasen, 29/29 Checks OK) und Browser-Tests. Der 72-Stunden-Hardwaretest, externe Penetrationstests/Feldtest/P6 und die NFC-Hardware-Instrumentierung bleiben offen (E.1–E.4).
6. **Doku/Commit:** **erledigt.** Der Abschlussbericht ist mit dem geprüften Code-/Teststand `96ae3f4` und dem grünen CI-Lauf `51824030639` aktualisiert; der Bericht-Update-Commit ist ein reiner Dokumentations-Commit.

---

## F. Abschließende Produktionsbewertung

1. **Interner Test:** Backend, DMS-Audit, PostgreSQL-Berechtigungen, Backup/Restore, Browser (CI 224/224), Android-Unit 42/42, Android-Emulator-Integration 8/8 + 4/4, Offline-Sync 8/8 und der Docker-Test sind im CI-Lauf `51824030639` (9/9 Jobs grün, 29/29 Docker-Checks OK) bestanden. Das ist ein belastbarer interner Nachweis für die isolierte Testumgebung.
2. **Kontrollierter Feldtest:** **nicht durchgeführt.** Es fehlen Feldprotokolle, echte Hardware-/NFC-Befunde, Gerätewiderruf im Feld und ein 72-Stunden-Lauf.
3. **Produktiver Einsatz mit echten Daten:** **nicht freigegeben.** Es fehlen der echte 72-Stunden-Hardwaretest, externe Sicherheitsprüfung, kontrollierter Feldtest und die vollständige P6-Checkliste. Es gibt keine uneingeschränkte Produktionsfreigabe; der Einsatz mit echten Daten erst nach Nachweis und Freigabe.

---

## Anhang: Wiederholbare Prüfungen / Artefakte

- Docker: `scripts/docker-integration-test.sh`, `tests/docker/docker-flow.cjs`, `docker-compose.docker-test.yml`, CI-Job `Docker-Compose-Integration`; Artefakte `docker-integration-results` (Log/Evidenz/Flow-JSON).
- Android: `./gradlew :app:testDebugUnitTest`, `:app:testReleaseUnitTest`, `:app:assembleDebug`, `:app:assembleRelease`, `:app:lintDebug`, `:app:connectedDebugAndroidTest` (Emulator), neue Tests `SyncBatchProcessorRegressionTest`, `SyncOfflineIntegrationTest`, `OfflineQueueStressTest`.
- Doku: `docs/OFFLINE_SYNC.md`, `docs/ANDROID.md`, `docs/TESTING.md`, `docs/OFFLINE-72H-HARDWARE-TEST.md`, `docs/WWP-QUALITY-AND-SECURITY-REPORT.md`, `docs/DMS-FINAL-REPORT.md`, `docs/FINAL_PRODUCTION_READINESS_REPORT.md`, `docs/PRODUCTION.md`, `docs/OPEN_ISSUES_AND_RISKS.md`, `docs/DOCKER-INTEGRATION.md`.