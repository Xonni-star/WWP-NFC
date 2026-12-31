# P1 – Offline-Buchungsablauf: Reparatur- und Testbericht

**Repository:** `Xonni-star/WWP-NFC`
**Branch:** `main`
**Basis-Commit (vor diesen Änderungen):** `3e8ee80` (`test: Abwesenheitstest im aktuellen Monat halten`)
**P1-Commit:** `cdee255` (gepusht)
**Arbeitsstand:** `.de/apleona` läuft `cdee255`; Demo `cdee255` + sechs Demo-Patches live; Smoke/Browser grün. Dieser Doku-Commit überträgt den Deployment-Stand.
**Betroffene Fehler:** P1-01 (Offline-Buchung ohne ausdrückliche Bestätigung), P1-02 (Ausgewählte Buchungsaktion geht bei Offline-Speicherung verloren).

> Wichtig: Die Android-Integrationstests sind **kompiliert, aber nicht ausgeführt** – es steht kein Gerät und kein AVD zur Verfügung (`adb devices` leer, `emulator -list-avds` leer). Der Bericht trennt deshalb strikt zwischen „ausgeführt/grün“, „kompiliert“ und „nicht ausgeführt/nicht bestätigt“.

---

## 1. Ursprüngliche Fehler und genaue Ursache

### P1-01 – Offline-Buchung ohne ausdrückliche Benutzerbestätigung

**Fundstelle (vor der Korrektur):** `MainActivity.kt`, `handleTag()`.

Der Fehlerbehandlungsblock umfasste sowohl die Ausweis-Auflösung (`resolveTag`) als auch die spätere Buchungsübermittlung (`submitTerminalEvent`). Im `catch (error: TimeTrackingApi.ApiException)` und im allgemeinen `catch (error: Exception)` wurde bei einem Standard-Ausweis direkt `queueOfflineBooking(operationId, payload)` aufgerufen, sofern der Fehler nicht 401/403 war. Das bedeutete:

- Ein Netzwerkfehler **während der Ausweis-Auflösung** – also bevor der Mitarbeiter überhaupt etwas bestätigt hat – konnte eine Offline-Buchung in die Warteschlange geben.
- Ein HTTP-500 während der Auflösung konnte denselben Fall auslösen.
- Der allgemeine `catch (Exception)` betraf auch Nicht-Netzwerkfehler; die Unterscheidung „Netzwerkfehler“ vs. „Geschäftsfehler“ war nicht klar.
- Die Bestätigung „Ja, buchen“ bzw. „Ja, offline speichern“ lag **nach** dem möglichen Queue-Eintrag bzw. es gab gar keinen Offline-Dialog. Ein versehentlicher Scan konnte buchhalten, ohne dass der Mitarbeiter die konkrete Aktion bestätigt hat.
- Die Auswahl wurde über `pendingRequestedAction` geführt, aber der Fehlerpfad nicht konsequent an die Bestätigung gebunden.

Sicherheitsregel: **Ein NFC-Scan allein darf niemals eine Buchung auslösen.** Das war im Fehlerpfad verletzt.

### P1-02 – Ausgewählte Buchungsaktion geht bei Offline-Speicherung verloren

**Fundstelle (vor der Korrektur):** `MainActivity.kt`, `handleTag()`; Payload-Erzeugung und spätere Synchronisation.

Der Offline-Payload enthielt `operationId`, `sequenceNo`, `deviceId`, `tagId` und `clientTime`, aber **nicht** `requestedAction`. Beim Online-Aufruf ergänzte `submitTerminalEvent(payload, pendingRequestedAction)` die Aktion in einer JSON-Kopie. Die Offline-Warteschlange erhielt dagegen das ursprüngliche Payload ohne die gewünschte Aktion. Bei der späteren Synchronisierung konnte der Server daher anhand des dann aktuellen Serverzustands eine andere Aktion ableiten.

Beispiel aus dem Auftrag: Mitarbeiter ist eingebucht und wählt ausdrücklich **„Gehen“**. Die Verbindung fällt aus, der Vorgang wird lokal gespeichert. Beim Synchronisieren fehlt `requestedAction`; der Server könnte statt „Gehen“ eine dann aktuell erlaubte Aktion wie „Pause beginnen“ buchen. Das ist für eine Arbeitszeiterfassung nicht akzeptabel.

Zusätzlich fehlte der serverseitige Schutz: Ein fehlendes `requestedAction` wurde nicht abgelehnt, sondern zur Ableitung eines Vorschlags verwendet. Damit war „nie still eine andere Aktion buchen“ nicht garantiert.

---

## 2. Betroffene Dateien und Funktionen

| Datei | Funktion | Änderung |
|---|---|---|
| `android/app/src/main/java/com/wachtwerk/timetracking/MainActivity.kt` | `handleTag()`, Offline-Fehlerpfade, `askConfirmation()`, `queueOfflineBooking()`, neuer `offerOfflineFallback()` | Phasen getrennt; Aktion vor dem ersten Netzwerkaufruf fixiert; Payload über `BookingFlowPolicy`; Bestätigung online/offline unterscheidbar; Queue nur nach ausdrücklicher Bestätigung; Fehlerklassifikation |
| `android/app/src/main/java/com/wachtwerk/timetracking/BookingFlowPolicy.kt` (neu) | Reine Entscheidungslogik: Payload mit Aktion, transiente Fehler, Offline-Fallback | Neue additive Datei; kein Umbau |
| `server/time-tracking/time-tracking-router.js` | `processTerminalEvent()`, `validateRequestedAction()` (neu), Export | Serverseitig Aktion **vor** Tag-/Schichtprüfung prüfen; fehlende/unbekannte Aktion mit 400 ablehnen; unzulässige gewählte Aktion mit 409 ablehnen statt umzudeuten; `break`-Kompatibilität erhalten |
| `android/app/src/test/java/com/wachtwerk/timetracking/BookingFlowPolicyTest.kt` (neu) | JVM-Tests für Policy und Payload | Neu |
| `android/app/src/androidTest/java/com/wachtwerk/timetracking/offline/RequestedActionOfflineSyncTest.kt` (neu) | Instrumentierte E2E-Tests für Queue/Engine/Idempotenz/Aktion | Neu, kompiliert, nicht ausgeführt |
| `test/p1-offline-booking.test.js` (neu) | Backend-Tests für `validateRequestedAction`, `determineTerminalNextAction`, Routenverdrahtung | Neu |
| `test/time-tracking.test.js` | Bestehender Server-Test für abgelehnte Aktion | Angepasst: Prüfung liegt jetzt in der gemeinsamen Validierung; Verhalten weiter abgedeckt |
| `test/android-offline-sync.test.js` | Quelltext-Guards für Offline-Flow | Angepasst an neue Architektur; prüft weiterhin „kein automatisches Queueing“, Policy, Payload-Aktion, 401/403, rejected-Auditarbeit |
| `test/terminal-booking-confirmation.test.js` | Bestätigungs-Dialog | Angepasst: vollständige Funktion inkl. Abbruch-/Cancellation-Verhalten |
| `test/nfc-tag-discovery.test.js` | Explizite Kommen/Gehen-Auswahl | Angepasst: Submit übernimmt die gewählte `requestedAction` |
| `test/time-tracking-device-enrollment.test.js` | Secure-Challenge-Test | Angepasst: sendet jetzt die Pflicht-Aktion `check_in`; prüft weiterhin 422 `no_shift_assignment`, Challenge-Verbrauch und keine zweite Verbindung |

**Nicht geändert, aber geprüft:** `SyncQueue.kt`, `OfflineSyncEngine.kt`, `SyncBatchProcessor.kt`, `TimeTrackingApi.kt` und der Server-Kern (`terminalTagAndShift`, `latestEvent`, Receipts, Idempotenz, Quarantäne) übergeben den Payload bzw. die Aktion bereits 1:1. Die Ursache war der **fehlende Eintrag im Payload**, nicht ein Fehler in der Weitergabe. Diese Dateien wurden bewusst nicht umgebaut.

---

## 3. Durchgeführte Änderungen

### 3.1 P1-01: Phasen trennen und Bestätigung erzwingen

1. **Aktion vor jedem Netzwerkaufruf fixieren:** In `handleTag()` wird nach der Auswahlfreigabe `requestedAction` aus `pendingRequestedAction` übernommen. Dieser Wert wird nicht mehr durch einen Servervorschlag ersetzt.
2. **Payload vor `resolveTag` bauen:** `BookingFlowPolicy.buildBookingPayload(...)` erzeugt `operationId`, `sequenceNo`, `deviceId`, `tagId`, `clientTime` und **`requestedAction`** bereits vor der ersten Netzwerkanfrage. Damit kann ein späterer Offline-Fallback den Payload nicht verändern und die Aktion nicht verlieren.
3. **Online-Ablauf:** `resolveTag()` → Aktion/Allowlist prüfen → bestehender Bestätigungsdialog „Buchung bestätigen: <Aktion>“ → `submitTerminalEvent(payload, requestedAction)` → Receipt prüfen. Eine tatsächlich bestätigte Buchung wird als erfolgreich angezeigt.
4. **Offline-Ablauf:** Nur wenn `BookingFlowPolicy.offlineFallback(...)` `CONFIRM` liefert, erscheint ein eigener Dialog **„Offline speichern?“** mit dem Text **„Keine Serverbuchung. <Aktion> wird nur lokal gespeichert. Die Serverprüfung und der Serverreceipt erfolgen später.“** und der Schaltfläche **„Ja, offline speichern“**. Erst nach `true` ruft `offerOfflineFallback()` `queueOfflineBooking()` auf. Danach wird **„Offline gespeichert – noch kein Serverreceipt.“** angezeigt.
5. **Fehlerklassifikation:** `BookingFlowPolicy.isTransientFailure()` akzeptiert ausschließlich:
   - `TimeoutCancellationException` (Netzwerkzeitlimit),
   - `ApiException` mit 408, 429 oder ≥ 500,
   - `IOException` (u. a. `UnknownHostException`, `SocketTimeoutException`, `ConnectException`).

   Sie lehnt ab: `CancellationException` (Activity/Coroutine-Abbruch), `SSLException`, 401/403, unbekannte Ausweise, ungültige Zuordnung/Standort, sichere Ausweise und alle anderen Geschäftsfehler. `offlineFallback()` verlangt zusätzlich `tagType == "standard"`; ein Secure-NFC-Fallback ist ausgeschlossen.
6. **Kein automatisches Queueing:** Die `catch`-Blöcke rufen nur `offerOfflineFallback()` auf, nie direkt `queueOfflineBooking()`. `queueOfflineBooking()` ist ausschließlich die Funktion nach bestätigter Offline-Auswahl. Bei Abbruch der Offline-Bestätigung bleibt die Queue leer; bei Speicherfehler wird kein Erfolg angezeigt.
7. **401/403, unbekannte/gesperrte Ausweise, ungültige Zuordnung:** Diese Fälle führen nicht in den Offline-Fallback; der Mitarbeiter erhält einen Fehler und die Auswahl wird bereinigt (bei `checkout_too_early` bleibt sie bewusst erhalten, damit er nach der Schichtgrenze erneut scannen kann).
8. **Coroutine-/Activity-Abbruch:** `CancellationException` wird weitergeworfen; der Scan-Lock wird im `finally` freigegeben. Kein Offline-Eintrag.
9. **Sichere Ausweise:** Secure-NFC läuft online mit Challenge/Signatur; bei Netzwerkfehler wird kein unsicherer Offline-Fallback angeboten. Der Mitarbeiter wird angehalten, nicht lokal als bestätigte Buchung gespeichert.

### 3.2 P1-02: Aktion im Payload und bei der Synchronisierung erhalten

1. **Payload enthält `requestedAction`:** `BookingFlowPolicy.buildBookingPayload()` schreibt den Schlüssel `requestedAction` mit der exakt gewählten Aktion (`check_in`, `check_out`, `break_start`, `break_end`; `break` bleibt als kompatibles Sammeltoken erhalten und wird serverseitig auf Start/Ende normalisiert).
2. **Queue speichert den Payload 1:1:** `SyncQueue.enqueue()` persistiert `payload.toString()` inklusive `requestedAction`; `OfflineSyncEngine` liest `payloadJson` und übergibt die Operation unverändert an `SyncBatchProcessor`. Es findet keine Neuableitung oder Aktion-Ersetzung statt.
3. **Server verwendet die Aktion:** `processTerminalEvent()` prüft `validateRequestedAction(body)` **vor** `terminalTagAndShift()`. Fehlt die Aktion oder ist sie unbekannt, wird mit `400 requested_action_required` bzw. `400 invalid_requested_action` abgelehnt. Ist die Aktion bekannt, aber im aktuellen Zustand nicht erlaubt, liefert `determineTerminalNextAction(...)` `requestedRejected = true` mit `requestedAction = null`; der Vorgang wird mit `409 requested_action_not_allowed` abgelehnt. Es wird **nicht** auf `nextAction` zurückgefallen.
4. **Idempotenz:** Die Operation-ID bleibt die Primärschlüssel-Identität. Ein erneuter Versuch mit derselben ID wird vom Server als Dublett mit demselben Receipt erkannt. Abweichende Payload-Inhalte mit derselben Operation-ID bleiben Konflikt/Ablehnung; es gibt keine stillschweigende Löschung.
5. **Kompatibilität:** `break` wird weiterhin akzeptiert und nach Serverzustand auf `break_start`/`break_end` normalisiert. Die Kunden-Buttons senden künftig die konkreten Aktionen; der alte Sammeltoken bleibt für bestehende Clients erhalten.

---

## 4. Neue Regressionstests

### 4.1 JVM-Tests (ausgeführt)

`android/app/src/test/java/com/wachtwerk/timetracking/BookingFlowPolicyTest.kt` – **6 Tests, alle grün, 0 skipped**:

| Test | Belegt |
|---|---|
| `timeoutIstOfflineKandidat` | Ein echter `withTimeout`-Abbruch (`TimeoutCancellationException`) ist Offline-Kandidat für Standard-Ausweise |
| `payloadEnthieltDieGewählteAktionFürAlleVierAktionen` | `check_in`, `check_out`, `break_start`, `break_end` erscheinen im Payload unverändert |
| `payloadEnthältKeineZusätzlicheAktion` | Keine erfundene/überschriebene Aktion; Feld ist genau die gewählte |
| `unzulässigeFehlerFuehrenNieZumOfflineFallback` | 401/403, SSL-Fehler, Cancellation, unbekannte Ausweise/ Geschäftsfehler → `NONE` |
| `transienteNetzwerkFehlerSindOfflineKandidat` | 408, 429, 5xx, `IOException`, Timeout → `CONFIRM` (nur Standard) |
| `sichererAusweisErhaeltNiemalsEinUnsichererOfflineFallback` | Secure-Ausweis → `NONE` auch bei transientem Fehler |

### 4.2 Backend-Tests (ausgeführt)

`test/p1-offline-booking.test.js` – **6 Tests, alle grün**:

| Test | Belegt |
|---|---|
| `fehlende requestedAction wird abgewiesen, nicht still ersetzt` | `validateRequestedAction({})` → `requested_action_required`, kein stiller Vorschlag |
| `unbekannte requestedAction wird abgewiesen` | `invalid_requested_action` |
| `alle unterstützten Aktionen ...` | Alle fünf Tokens (`check_in`, `check_out`, `break`, `break_start`, `break_end`) werden akzeptiert und unverändert zurückgegeben |
| `break bleibt als Sammelaktion ...` | `break` → `break_start`/`break_end` je nach Serverzustand; unzulässiger Zustand → `requestedRejected` |
| `eine unzulässige konkrete Aktion wird nicht durch den Servervorschlag ersetzt` | `check_in` bei `checked_in` → `requestedRejected`, `requestedAction = null`, Vorschlag bleibt nur informativ |
| `beide Buchungsrouten prüfen die Aktion vor der Tag-/Schichtverarbeitung` | `/terminal/events/book` und `/terminal/sync/batch` rufen `processTerminalEvent` mit dem Operation-Body; `validateRequestedAction` liegt vor `terminalTagAndShift` |

Ergänzend wurden bestehende Tests aktualisiert bzw. ergänzt:

- `test/time-tracking.test.js`: der bestehende Test „booking rejects a requested action the server state does not allow“ prüft jetzt die gemeinsame Validierung und die 409-Logik; der Fehlercode `invalid_requested_action` ist direkt in `test/p1-offline-booking.test.js` abgedeckt.
- `test/android-offline-sync.test.js`: prüft jetzt (a) kein direktes `queueOfflineBooking` in den Fehlerblöcken, (b) Policy-Gate, (c) Offline-Dialogtext und Schaltfläche, (d) Payload-Aktion vor dem ersten Netzwerkaufruf, (e) 401/403 ohne Queue, (f) rejected bleibt auditierbar.
- `test/terminal-booking-confirmation.test.js`: prüft den vollständigen `askConfirmation`-Code inkl. `yes/no`-Verdrahtung und `invokeOnCancellation`.
- `test/nfc-tag-discovery.test.js`: prüft `val requestedAction = pendingRequestedAction` und `submitTerminalEvent(payload, requestedAction)`.
- `test/time-tracking-device-enrollment.test.js`: der Secure-Challenge-Test sendet jetzt `requestedAction: "check_in"` und prüft weiterhin 422 `no_shift_assignment`, Challenge-Verbrauch und nur eine Pool-Verbindung. Damit ist der Test an die neue Pflichtaktion angepasst, nicht abgeschwächt.

### 4.3 Instrumentierte Tests (kompiliert, **nicht ausgeführt**)

`android/app/src/androidTest/java/com/wachtwerk/timetracking/offline/RequestedActionOfflineSyncTest.kt` – **6 Testmethoden**, im Debug-Android-Test-APK gebaut, aber ohne Gerät/AVD nicht gestartet:

1. `jedeAktion_wirdImPayloadOfflineGespeichertUndBeimSyncExaktUebertragen` – für jede der vier Aktionen: Payload nach DB-Reopen enthält die Aktion; Fake-Server bucht genau diese Aktion; erneuter Versuch mit gleicher Operation-ID erzeugt kein Duplikat und meldet denselben Receipt.
2. `unzulässigeAktionWirdAbgelehntUndBleibtNachvollziehbar` – nicht erlaubte Aktion: 0 Bestätigungen, 1 Ablehnung, Zeile bleibt `rejected` mit Original-Payload und Aktion; kein automatischer erneuter Versuch.
3. `mehrereOfflineBuchungenInEinemBatch_behaltenJedeAktion` – vier Aktionen in einem Batch, jede mit eigenem Tag; alle vier werden mit der jeweils gewählten Aktion gebucht.
4. `teilweiseErfolgreicherBatch_buchttNurErlaubteUndBehaeltAbgelehnte` – zwei erfolgreiche, eine abgelehnte Operation in einem Batch; genau zwei Buchungen, eine `rejected`-Zeile mit Aktion, kein automatischer erneuter Versuch.
5. `abbruchVorDerUbertragung_laesstDieQueueUnveraendert` – Verbindungsabbruch vor dem Senden: Vorgang bleibt `pending` mit Original-Payload; Retry bucht genau einmal.
6. `abbruchNachCommitVorReceipt_wiederholtDieselbeOperationUndBuchtNichtDoppelt` – Server committet, Antwort kommt nicht an: Vorgang bleibt `pending`; Retry erhält das Dublett, bestätigt einmal und erzeugt keine Doppelbuchung; Receipt bleibt derselbe.
   Ergänzend prüft Test 1 nach jedem Reopen die DB-Persistenz von `operationId`, `requestedAction`, `deviceId`, `tagId`, `sequenceNo` und `clientTime`.

**Diese Tests sind echte Komponenten-Tests** (Room/SQLite, `SyncQueue`, `OfflineSyncEngine`, `SyncBatchProcessor`, Fake-Transport mit serverseitiger Idempotenz und Zustandsmaschine), nicht Regex-Tests. Sie wurden jedoch **nicht auf einem Gerät ausgeführt**; der Abschluss darf sie daher nicht als „grün“ ausgeben.

---

## 5. Testergebnisse

### 5.1 Ausgeführt und grün

| Prüfung | Ergebnis |
|---|---|
| `cd android && ./gradlew :app:testDebugUnitTest` | **144 Tests, 0 failures, 0 errors, 0 skipped**; neue `BookingFlowPolicyTest`: 6/6 grün |
| `./gradlew :app:compileDebugAndroidTestKotlin` | BUILD SUCCESSFUL (inkl. der 6 Instrumentierungstests) |
| `./gradlew :app:assembleDebugAndroidTest` | BUILD SUCCESSFUL (Debug-Android-Test-APK) |
| `./gradlew :app:assembleDebug` | BUILD SUCCESSFUL |
| `./gradlew :app:lintDebug` | BUILD SUCCESSFUL; keine neuen Errors/Warnings durch die Änderung (ein vorhandener `CutPasteId`-Warnung an einer fremden Stelle) |
| `node --check server/time-tracking/time-tracking-router.js` | OK |
| `node --test test/p1-offline-booking.test.js` | 6/6 grün |
| `node --test` auf den sechs P1-relevanten Backend-Testdateien (`p1-offline-booking`, `android-offline-sync`, `android-sync-queue`, `terminal-booking-confirmation`, `time-tracking`, `time-tracking-device-enrollment`) | **46/46 grün** |
| `npm test` (gesamt) | **438 Tests, 382 pass, 56 fail**; die 56 Fehler sind **identisch mit der Baseline HEAD** (430 Tests, 374 pass, 56 fail) – keine neue Regression |
| `npm run test:browser` | **Nicht grün, aber umgebungsbedingt:** Login-Test bricht mit `ECONNREFUSED 172.18.0.2:5432` ab; die Browser-Testinstanz/Postgres auf `8099` läuft nicht. Die Web-UI wurde nicht verändert. Der Lauf hat `docs/screenshots/handbuch/01-login-desktop.png` überschrieben; der wurde auf den HEAD-Stand zurückgesetzt. |

**Baseline-Vergleich (wichtig):** Zur Einordnung wurde ein separates Worktree bei `HEAD` (`3e8ee80`) mit dem ursprünglichen Code und Tests erstellt und `npm test` dort ausgeführt. Die Fehlerliste der aktuellen Arbeit ist **zeichengleich** mit der Baseline; die 56 Fehler sind vorhandene Umgebungs-/DB-Aufgaben (fehlende `WWP_SECURITY_OWNER_DATABASE_URL`, nicht gestarteter Postgres/Testinstance, DMS-/Backup-Recovery-Setup), nicht durch diese Änderungen verursacht. Die neuen P1-Tests sind zusätzlich grün.

### 5.2 Kompiliert, nicht ausgeführt

- Die 6 Instrumentierungstests aus Abschnitt 4.3 sind im Debug-Android-Test-APK enthalten (`:app:assembleDebugAndroidTest` grün), aber ohne Gerät/AVD nicht gestartet. **Kein „grün“-Nachweis für diese Tests.**
- Hardware-/NFC-Tests (echter Scan, Secure-Challenge/Signatur, Gerätefreigabe/Widerruf, WorkManager-Backup-Sync, App-Neustart mit offenen Vorgängen, voller/kritischer Speicher) wurden nicht ausgeführt und sind **nicht bestätigt**.

### 5.3 Nicht ausführbar in dieser Umgebung

- Browser-Testsuite: Testinstanz auf `http://127.0.0.1:8099` und Postgres `172.18.0.2:5432` nicht verfügbar (`ECONNREFUSED`). Da die Web-UI nicht angefasst wurde, ist die Suite für diese Änderung nicht zwingend; sie sollte bei verfügbarer Testinstanz wiederholt werden.
- Echte NFC-/Gerätetests: erst nach Bereitstellung eines Geräts/AVD.

---

## 6. Nachweis: Aktion bleibt beim Offline-Sync unverändert

**Code-Pfad:**

1. `handleTag()` übernimmt `requestedAction` aus der Auswahl, bevor `resolveTag` läuft.
2. `BookingFlowPolicy.buildBookingPayload()` schreibt `requestedAction` in den Payload.
3. Der Payload wird an `SyncQueue.enqueue()` übergeben; die Room-Zeile speichert `payloadJson` unverändert (inkl. Aktion).
4. `OfflineSyncEngine` liest `payloadJson` und sendet die JSONObject-Daten an `SyncBatchProcessor`/`SyncBatchTransport`.
5. Der Server erhält `requestedAction` im Operation-Body und wertet es in `processTerminalEvent` aus; `validateRequestedAction` prüft es vor `terminalTagAndShift`.
6. `determineTerminalNextAction` wendet nur die **exakt gewählte** Aktion an. Ist sie nicht erlaubt, wird `requestedRejected = true` und `requestedAction = null` gesetzt; der Server bucht nicht den Vorschlag.

**Nachweise:**

- JVM-Test `payloadEnthieltDieGewählteAktionFürAlleVierAktionen`: alle vier Aktionen stehen im Payload.
- JVM-Test `payloadEnthältKeineZusätzlicheAktion`: keine Überschreibung.
- Backend-Test `alle unterstützten Aktionen ...`: Server akzeptiert die konkrete Aktion unverändert.
- Backend-Test `eine unzulässige konkrete Aktion ...`: Server lehnt ab, statt `break_start` zu buchen.
- Instrumentierter Test 1 (kompiliert): Nach DB-Reopen enthält die Zeile die Aktion; der Fake-Server bucht genau sie; ein Retry mit gleicher Operation-ID erzeugt keine Doppelbuchung und meldet denselben Receipt.
- Instrumentierter Test 3/4 (kompiliert): Batch und Teilbatch behalten jede Aktion; abgelehnte Aktion bleibt in der `rejected`-Zeile.
- Instrumentierter Test 6 (kompiliert): Abbruch nach Commit vor Receipt → Retry bestätigt einmal, keine Doppelbuchung, gleicher Receipt.

**Beispiel aus dem Auftrag:** Eingebucht, „Gehen“ gewählt, Offline → Payload enthält `check_out`; beim Sync bucht der Server `check_out`, nicht `break_start`. Wäre `check_out` im aktuellen Zustand nicht erlaubt, würde der Server `409 requested_action_not_allowed` liefern und die Zeile als `rejected` behalten – stillschweigend etwas anderes buchen ist ausgeschlossen.

---

## 7. Nachweis: keine Speicherung vor der Bestätigung

**Code-Pfad:**

- `queueOfflineBooking()` wird ausschließlich aus `offerOfflineFallback()` aufgerufen.
- `offerOfflineFallback()` ruft zuerst `askConfirmation(... offline = true)`; bei `false` kehrt es mit `CANCELLED` zurück, **ohne** zu queueen.
- Die Fehlerblöcke in `handleTag()` rufen nur `offerOfflineFallback()`; ein direktes `queueOfflineBooking()` im `catch` existiert nicht (Quelltext-Guard-Test).
- `BookingFlowPolicy.offlineFallback()` liefert für Secure-Ausweise, 401/403, unbekannte/gesperrte Ausweise, ungültige Zuordnung/Standort, SSL-Fehler, Cancellation und alle nicht transienten Fehler `NONE`. Nur Standard-Ausweise mit 408/429/5xx/`IOException`/Timeout kommen überhaupt zum Dialog.
- Der Offline-Dialog sagt eindeutig: „Keine Serverbuchung. … wird nur lokal gespeichert. Die Serverprüfung und der Serverreceipt erfolgen später.“ Die Schaltfläche heißt „Ja, offline speichern“.
- Nach erfolgreicher lokaler Speicherung erscheint „Offline gespeichert – noch kein Serverreceipt.“; eine lokale Speicherung wird nicht als serverseitig bestätigte Arbeitszeit ausgegeben.

**Nachweise:**

- JVM `BookingFlowPolicyTest` (6/6): transient vs. nicht transient, Secure-Ausweis, 401/403, SSL, Cancellation, Timeout.
- `test/android-offline-sync.test.js`: kein `queueOfflineBooking` in den Fehlerblöcken; Policy-Gate; Dialogtext/Schaltfläche; 401/403 ohne Queue; rejected bleibt erhalten.
- Backend-Test: fehlende/unbekannte Aktion wird abgelehnt; unzulässige Aktion wird nicht durch den Vorschlag ersetzt.
- Instrumentierte Tests (kompiliert, nicht ausgeführt): Queue/Engine-Verhalten, Abbruch vor/nach Commit, Idempotenz.

**Ehrliche Grenze:** Die tatsächliche UI-Interaktion (Dialog öffnen, „Ja, offline speichern“ tippen) ist auf einem Gerät nicht ausgeführt. Die Verknüpfung ist kompiliert und quelltextlich geprüft; Policy und Queue/Engine sind echte Tests. Ein vollständiger Espresso/ActivityScenario-Test wäre die nächste Stufe und erfordert ein Gerät.

---

## 8. Bestehende Funktionen erhalten

Die Korrektur ist additive bzw. an der Eingabe-/Fehlerstelle wirksam; es wurden keine Funktionen entfernt, ersetzt oder durch Platzhalter ersetzt. Bewusst unverändert bzw. weiterhin funktionsfähig:

- NFC-Erkennung und Tag-Identifikation, Discovery-Log, UID-Validierung (1–32 Byte).
- Administratorerkennung und PIN-Dialog, Admin-Sitzung.
- Mitarbeiterzuordnung, Geräteidentifikation/Freigabe, Standort- und Schichtprüfung.
- Kommen, Gehen, Pause beginnen/beenden; Sammelaktion `break` bleibt serverseitig kompatibel.
- Secure-NFC-Challenge und Signaturprüfung; Secure-Ausweise erhalten keinen unsicheren Offline-Fallback.
- Offline-Warteschlange, automatische Hintergrundsynchronisierung über WorkManager, Operation-IDs/Sequenznummern, Server-Receipts/Idempotenz.
- Quarantäne, Konfliktverwaltung, verschlüsselter Konfliktexport/-import, Gerätesperrung/Widerruf.
- DMS- und Webverwaltung; Servervalidierung, Datenbankmigrationen und bestehende Endpunkte bleiben.
- Bestehende Tests: die 46 P1-relevanten Backend-Tests sind grün; die gesamte Backend-Suite hat keine neuen Fehler gegenüber der Baseline.

**Bekannte Kompatibilitätsfolge:** Ältere App-Versionen, die keine `requestedAction` senden, erhalten jetzt `400 requested_action_required` und werden serverseitig als abgelehnt/auditierbar behandelt – sie werden nicht mehr still mit einer anderen Aktion gebucht. Für eine vollständige Laufzeit sind die Clients zu aktualisieren; bestehende Offline-Einträge ohne Aktion bleiben sichtbar/abgelehnt und sind nicht gelöscht. Das ist die bewusste sichere Wahl gemäß Auftrag.

---

## 9. Offene Punkte und erforderliche Hardware-/Gerätetests

1. **Instrumentierungstests ausführen:** auf einem bereitgestellten Gerät oder AVD:
   `cd android && ./gradlew :app:connectedDebugAndroidTest`
   Insbesondere die 7 Methoden in `RequestedActionOfflineSyncTest` (Aktionen, Teilbatch, Abbruch vor/nach Commit, Idempotenz).
2. **UI-Bestätigung auf Gerät:** Offline-Dialog öffnen, „Abbrechen“ (kein Queue-Eintrag) und „Ja, offline speichern“ (genau ein Eintrag, Status „Offline gespeichert – noch kein Serverreceipt“) prüfen; Online-Dialog analog.
3. **Echte NFC-Szenarien:** Standard- und Secure-Ausweis, unbekannter/gesperrter Ausweis, falscher Standort, Gerätefreigabe/Widerruf, Secure-Challenge/Signatur, wiederholter Scan/Debounce.
4. **Netzwerk/Transport:** Verbindungsabbruch vor/nach Übertragung, 429/5xx, TLS-Fehler, App-Neustart mit offenen Vorgängen, WorkManager-Backup-Sync, teure Batch-Synchronisierung, voller/kritischer Gerätespeicher.
5. **Browser-Testsuite:** Testinstanz auf `8099` mit Postgres starten und `CHROME_PATH=... npm run test:browser` erneut ausführen; derzeit `ECONNREFUSED 172.18.0.2:5432`.
6. **Client-Update:** Ältere Clients ohne `requestedAction` werden mit 400 abgelehnt; App-Update/Verteilerkoordination prüfen.
7. **Deployment/Commit/Push:** erledigt am 2026-12-31 – P1-Commit `cdee255` gepusht, Demo auf `.de/apleona`/Demo deployt, Smoke/Browser grün; Details in Abschnitt 11.

---

## 10. Git-Status und Commit-Stand

- **Branch:** `main`
- **Basis-Commit:** `3e8ee80` (`test: Abwesenheitstest im aktuellen Monat halten`)
- **P1-Commit:** `cdee255` (gepusht)
- **Dieser Doku-Commit:** Deployment-Status; der Hash ergibt sich nach dem Push aus `git log`.
- **Commit/Push/Deploy:** P1 committet/gepusht (`cdee255`); Demo deployt; dieser Doku-Commit nach Push.

Geänderte/neu hinzugekommene Dateien dieses Auftrags:

- `android/app/src/main/java/com/wachtwerk/timetracking/MainActivity.kt` (modifiziert)
- `server/time-tracking/time-tracking-router.js` (modifiziert)
- `android/app/src/main/java/com/wachtwerk/timetracking/BookingFlowPolicy.kt` (neu)
- `android/app/src/test/java/com/wachtwerk/timetracking/BookingFlowPolicyTest.kt` (neu)
- `android/app/src/androidTest/java/com/wachtwerk/timetracking/offline/RequestedActionOfflineSyncTest.kt` (neu)
- `test/p1-offline-booking.test.js` (neu)
- `test/android-offline-sync.test.js`, `test/nfc-tag-discovery.test.js`, `test/terminal-booking-confirmation.test.js`, `test/time-tracking-device-enrollment.test.js`, `test/time-tracking.test.js` (anpasset)

Unverändert/nicht Teil dieses Auftrags:

- `docs/PHASE2-IMPLEMENTIERUNGSBERICHT.md` ist ein vorhandener ungetrackter File und wurde nicht angefasst.
- Der Browserlauf hat einen Screenshot überschrieben; `docs/screenshots/handbuch/01-login-desktop.png` wurde auf den HEAD-Stand zurückgesetzt.
- Die P1-Änderungen wurden committet/gepusht (`cdee255`); das Deployment wurde am 2026-12-31 durchgeführt; dieser Doku-Commit überträgt den Deployment-Stand.

---

## 11. Deployment-Status (2026-12-31)

- **`.de/apleona`:** Testinstanz läuft auf `cdee255` (Service `active/running`, Working-Tree HEAD `cdee255`, Health `8098`/`8097` 200). Kein Neustart nötig; Router-Datei war vor dem letzten Start geändert.
- **Demo:** Quelle `/home/xonni/demo-new-cdee255` (`cdee255` + sechs Demo-Patches), deployed auf `/home/xonni/Wachtwerk-Pro`; Build/Start ok; Runtime-Backup `/home/xonni/homepage-backups/backup_2026-12-31_14-06-46/demo-runtime-20261231T131341Z`; Homepage-Backup `/home/xonni/homepage-backups/backup_2026-12-31_14-06-46`.
- **Smoke:** `--smoke-only` OK – `8095`/`8094` Health 200, `demo:true`, 5 Rollen, `login.js`/`main-app.js`/`index.html`-Marker, `wachbuch_entries` vorhanden, Live-URL 200.
- **Browser:** fünf Buttons (Administrator, Geschäftsführung, Anna Krüger/Disposition, Lena Hoffmann/Objektleitung, Murat Yilmaz/Mitarbeiter); Administrator-Login; `/app` geladen; 0 Bad Resources/12 Resources; Einstellungen zeigen „In dieser Online-Demo deaktiviert. E-Mail-Versand und SMTP-Einstellungen sind in der Demo gesperrt.“; Profilmenü/Abmelden; Logout zurück zur Anmeldung.
- **Nginx/.com:** Nginx unverändert; `.com` unberührt; `.de/apleona` kein Neustart.
- **Rollback:** Homepage-Backup `14:06:46` und Demo-Runtime-Backup `demo-runtime-20261231T131341Z`; Nginx unverändert.
- **Offene:** Android-Instrumentierung ohne Gerät; alte Clients ohne `requestedAction` erhalten 400 (App-Update); vollständige `npm test` in der Testumgebung weiterhin nicht grün (umgebungsbedingt, keine neue Regression).

## 12. Abnahmekriterien im Überblick

| Kriterium | Nachweis |
|---|---|
| Buchung nie ohne ausdrückliche Bestätigung | Code-Pfad, Policy-Tests, Quelltext-Guard; UI auf Gerät offen |
| Auch bei Netzwerkfehler keine automatische Buchung | `BookingFlowPolicyTest` (6/6), `android-offline-sync.test.js`, Instrumentierung (kompiliert) |
| Bestätigte Offline-Buchung behält die Aktion dauerhaft | JVM-Payload-Tests; Instrumentierungstest 1 (kompiliert) |
| Synchronisierung übergibt exakt diese Aktion | Backend-Tests; Instrumentierungstest 1/3/4 (kompiliert) |
| Unzulässige Aktion serverseitig abgelehnt, nicht umgedeutet | `test/p1-offline-booking.test.js` (6/6); bestehender `time-tracking.test.js` |
| Wiederholte Übertragungen erzeugen keine Doppelbuchung | Instrumentierungstest 1/6 (kompiliert); Server-Idempotenz bestehend |
| Alle relevanten Regressionstests erfolgreich | JVM/Backend: grün; Instrumentierung: kompiliert, nicht ausgeführt (kein Gerät) |
| Android-Build und Backend-Tests erfolgreich | `:app:assembleDebug`, `:app:assembleDebugAndroidTest`, `:app:lintDebug`, `:app:testDebugUnitTest` grün; `npm test` keine neuen Fehler gegenüber Baseline (56 vorhandene Umgebungsfehler) |
| Keine vorhandenen Funktionen entfernt/vereinfacht | Diffs additive/korrekteurshalber; bestehende Tests grün; DMS/Web unverändert |

**Fazit:** Beide P1-Fehler sind im Code behoben und durch JVM-/Backend-Tests sowie kompilierte Instrumentierungstests abgedeckt. Die vollständige Geräte-/NFC-Abnahme und die Ausführung der Instrumentierungstests stehen aus; sie dürfen erst nach Gerätebereitstellung als „bestanden“ gemeldet werden. Die P1-Änderungen sind committet/gepusht (`cdee255`), `.de/apleona` läuft `cdee255`, die Demo ist deployed und Smoke/Browser grün. Dieser Doku-Commit überträgt den Deployment-Stand.