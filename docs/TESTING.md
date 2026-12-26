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
