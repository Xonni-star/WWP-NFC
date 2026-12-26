# Testverfahren und Testnachweise

## Testarten

| Art | Ort | Ausführung |
|---|---|---|
| Server-/Sicherheitsregressionen (node:test) | `test/*.test.js` | `npm test` |
| Android-Unit-Tests (JUnit) | `android/app/src/test` | `cd android && ./gradlew :app:testDebugUnitTest` |
| Android-Build | – | `cd android && ./gradlew :app:assembleDebug` |
| Hardware-Instrumentationstest | `android/app/src/androidTest` | Gerät/Emulator (`connectedDebugAndroidTest`) |

Die node:test-Suite enthält auch statische Regressionstests: Sie prüfen
Quelltext und Layout-XML auf konkrete Sicherheitszusagen (z. B. keine
Klartext-Secrets, Pflicht-Auswahl am Terminal, Entity-Filter im Server).

## Aktuelle Nachweise (Stand 25.12.2026, HEAD `33c07ba`; zusätzlich nicht committete Android-Offline-/Sync-Änderungen)

- `npm test` lokal: **337 Tests, 335 bestanden, 2 explizit übersprungen, 0
  fehlgeschlagen** (26.12.2026, inkl. neuem Regressionstest für Teil-PATCH).
  CI-Backend **326/326** (Lauf `51789700609`, Code `82786c3`).
- `./gradlew :app:testDebugUnitTest :app:assembleDebug`: **42/42** JVM grün
  (0 fehlschlagen, 0 übersprungen), davon 16 neue Regressionstests in
  `SyncBatchProcessorRegressionTest.kt`. `assembleDebug`, `assembleRelease`,
  `testReleaseUnitTest` und `lintDebug` (0 Fehler, 135 Warnungen, keine in
  neuen Dateien) grün; Release-APK signiert (Alfa Security Soft).
  Der instrumentierte `SyncOfflineIntegrationTest` kompiliert und wurde auf
  einem Emulator (Android 15/API 35, x86_64, AVD `sync_test`) ausgeführt:
  **8/8 grün** (6,6 s); `OfflineQueueStressTest` **4/4 grün**. Das
  Samsung-Gerät (SM-S901B/100.95.75.84) war über Tailscale offline und per
  ADB nicht erreichbar – ein Hardware-Lauf ist nicht durchgeführt. Es liegen
  keine erfundenen Ergebnisse vor; der Hardwaretest ist ausstehend.
- Hardware: Frühere Prüfungen auf einem Samsung SM-S901B (Installation/Start,
  NFC-Buchungen, Offline-Buchungen nach Neustart, Update-Dialog, gesperrtes
  Gerät) sind in den Frühberichten dokumentiert. Die 25.12.2026-Runde hat
  keine Hardwaretests ausgeführt; Emulator-Instrumentation für die neuen
  Offline-Tests ist gelaufen (8/8 und 4/4 grün, siehe oben). Ein
  72-Stunden-Hardwaretest ist nicht ausgeführt (ausstehend).
- Web: CI-Lauf `51940044903` (Commit `28c8f4e`) **grün: alle 10 Jobs grün,
  Browser-Suite 229/229** (`wachbuch-ui` W1–W3 bestanden). Lokal ebenfalls
  **229/229** (26.12.2026, alle 28 Gruppen, frische Testdatenbank wie in der
  CI – Seed + `scripts/ci-browser-fixtures.js` – Testinstanz auf Port 8100).
  Der vorherige CI-Lauf
  `51934572430` war rot (**224/227**): Ursache war kein Wachbuch-Fehler, sondern
  ein Datenverlust in `PATCH /api/state` – der Teil-PATCH des Browser-Tests
  `scheduling` (nur `{ shifts }`) löschte alle nicht per Fremdschlüssel
  geschützten Mitarbeiter (die Seed-Mitarbeiter e1–e6), Kunden und Objekte,
  weshalb `wachbuch-ui` danach keine Objektzuordnung mehr fand. Behoben in
  `server/state.js` (nur übermittelte Bereiche werden geschrieben; Voll- und
  Objektleitungszweig), Regressionstest in `test/state-save-integrity.test.js`,
  `wachbuch-ui` holt die aktive Zuordnung über die Server-API und testet die
  Ablehnung (422) mit einem wirklich nicht zugeordneten Objekt. Der
  vorangegangene Lauf `51931825332` war rot wegen des Migration-Check-
  Fehlalarms (`TRUNCATE` im Schutztrigger, `a14ff8f`) und des festen Datums in
  den Wachbuch-Tests (`120d07b`). Die Produktions-URL ist keine Testumgebung;
  die CI nutzt eine isolierte Testinstanz/Testdatenbank.

## Online-Wachbuch-Sicherheitstests (26.12.2026)

Neue Tests: `test/wachbuch-security.test.js` (12 Szenarien) und
`test/wachbuch-security-helpers.js` (frische Testdatenbank, Serverinstanz,
Testclient, Fixture für e3 außerhalb des Mitarbeiterbereichs, e1 an fremdem
Objekt s2, Nicht-Entität-Anhang, leerer Objektbereich). Ausführung mit einer
Owner-Testdatenbank, z. B.:
`WWP_SECURITY_OWNER_DATABASE_URL=postgres://.../wachtwerk_sec_test node --test test/wachbuch-security.test.js`.

- Neue Wachbuch-Sicherheitstests: **12/12 bestanden**.
- `npm test` (mit Testdatenbank): **318 Tests, 314 bestanden, 4 optionale
  Skips, 0 fehlgeschlagen**; die neuen 12 Tests sind enthalten.
- `test/dms-audit-hardening.test.js` mit separater Migrations-/Laufzeitrolle
  und frischer Datenbank: **3/3 bestanden**.
- `test/dms-audit-indirect-privileges.test.js` (P4: Gruppe/INHERIT TRUE,
  SET ROLE/INHERIT FALSE, Eigentümer-/Superuser-Mitgliedschaft, erlaubte
  INSERT/SELECT): **6/6 bestanden**.
- `scripts/ci-dms-audit-setup.js` ist auf PostgreSQL 14 korrigiert
  (`GRANT` + `ALTER ROLE ... NOINHERIT` statt `WITH INHERIT FALSE`).
- Browser-Suite nach Fix: **229/229 bestanden** (inkl. API-008); die
  `permissions-api`-Gruppe 9/9. Der Fehler lag im SPA-Catch-all (absolutes
  `sendFile` → 500 für `/api/state`/unbekannte Routen); Fix in
  `server/index.js` (root-relativ).
- Android: `:app:testDebugUnitTest :app:assembleDebug` bestanden – **44 Tests,
  0 Fehler, 0 Skips**; Debug-APK
  `android/app/build/outputs/apk/debug/app-debug.apk` (8,1 MB), Build 1m20s.
  Instrumentierte Tests (`androidTest`) bräuchten ein Gerät/Emulator und
  wurden nicht ausgeführt.
- Docker: `scripts/docker-integration-test.sh` bestanden – **29/29 Checks OK**,
  alle Flow-Phasen im Log BESTANDEN, Exit 0; Log
  `/tmp/docker-integration.log`, Evidenz `/tmp/docker-evidence.json`
  (result BESTANDEN, Commit `d29f33bc…`); Testcontainer/Volumes mit
  `down -v` entfernt. Die Evidenz enthält zusätzlich State-/Last-Dateien
  ohne Flow-Evidenz (Skript-Spur); die 29 Checks und der Log sind die
  belastbare Bestätigung.

## Nicht nachgewiesen

- Kein vollständiger Ende-zu-Ende-Test einer echten Kommen-/Gehen-Buchung auf
  Hardware mit Schichtzuordnung für die neuen Funktionen (frühere
  Teilbeobachtungen auf dem SM-S901B sind historisch).
- Emulator-Instrumentation ist gelaufen (`SyncOfflineIntegrationTest` 8/8,
  `OfflineQueueStressTest` 4/4). Ein Lauf auf dem Samsung-SM-S901B ist nicht
  erfolglich/ausgeführt: Das Gerät war per Tailscale offline und per ADB nicht
  erreichbar. Die Unit-Regression ist grün; der Hardwaretest ist nicht
  ausgeführt.
- Keine Attestation-Prüfung auf einem echten Gerät mit gültiger Google-Kette
  als automatischer Nachweis (Implementierung und Unit-Tests vorhanden).
- Kein Querformat-/Tablet-Test auf Hardware für die neuen Funktionen.
- Docker-/Container-Integration (Neustart/Persistenz/Restore) ist nicht
  ausgeführt; der CI-Lauf `51799206898` hat den Docker-Job fehlgeschlagen
  (Healthcheck, Exit 1), Gesamtlauf nicht grün; Reparatur/neuer Lauf offen.
- Keine aktuelle Produktionsfreigabe; Hardware-/Offline-/Docker-Nachweise
  fehlen für eine solche.

## Attestation

`test/key-attestation.test.js` prüft funktional: korrekte Feldpositionen der KeyDescription,
Challenge-Bindung, AttestationApplicationId (Paketname + Digests), RootOfTrust sowie die
Ablehnung manipulierter, unvollständiger und fremder Ketten. Ein positiver Ende-zu-Ende-Test
mit einer echten Google-Attestation fehlt weiterhin (kein Testgerät/Testvektor vorhanden).
Die Android-Unit-Tests liegen im aktuellen Arbeitsstand bei 42/42 (16 neue
Regressionstests grün); der instrumentierte Offline-Test ist auf einem
Emulator (API 35) mit 8/8 grün gelaufen, ein Hardware-Lauf auf dem SM-S901B
ist nicht möglich (Gerät per ADB nicht erreichbar). Der 72-Stunden-Hardwaretest
steht aus (Plan: `docs/OFFLINE-72H-HARDWARE-TEST.md`).
