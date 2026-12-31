# UI-Thread-Netzwerk-Fix – Reparaturbericht

**Projekt:** WWP-NFC / Wachtwerk Pro (Android-App)
**Auftrag:** Reparaturauftrag „Blockierende Netzwerkaufrufe auf dem Android-UI-Thread beseitigen“
**Stand:** 31. Dezember 2026
**Arbeitsumgebung:** `/home/xonni/WWP-NFC` (Android-Modul `android/app`)
**Status:** Umgesetzt und auf Unit-, Build- und Lint-Ebene verifiziert.
**Offen:** Gerätetest / instrumentierte UI-Prüfung auf einem echten Gerät wurde nicht durchgeführt.

## 1. Zusammenfassung

Die blockierende `runBlocking`-Administratorerkennung in `MainActivity.handleTag()` wurde durch eine
asynchrone, auf `Dispatchers.IO` laufende Erkennung ersetzt. Die gesamte `TimeTrackingApi` ist jetzt
suspendiert und führt Netzwerkaufrufe über einen abbrechbaren Transport auf einem Hintergrundthread aus.
Die Verarbeitungssperre wird vor der ersten Anfrage gesetzt und im `finally` freigegeben; bei einem
Administrator wird der PIN-Dialog suspendiert dargestellt, sodass die Sperre bis zum Abschluss oder
Abbruch des Dialogs gehalten wird. Unbekannte/timeout-/fehlerhafte Antworten führen zu keiner Buchung.

Die Änderungen sind im Arbeitsbaum vorhanden, aber **nicht committet und nicht gepusht**. Es gibt kein
Deployment und keine Änderung an der Produktionsumgebung.

## 2. Gefundene blockierende Netzwerkaufrufe

| Nr. | Datei / Stelle | Befund | Ursache | Auswirkung |
|-----|----------------|--------|---------|------------|
| 1 | `MainActivity.kt`, `handleTag()` | `runBlocking(Dispatchers.IO) { TimeTrackingApi.adminIdentify(tagId).optBoolean("isAdmin") }` auf dem NFC-UI-Thread | `runBlocking` blockiert den aufrufenden Thread, bis der Netzwerkaufruf fertig ist; der NFC-Reader-Callback läuft auf dem Main-Thread | UI friert bei langsamem/nicht erreichbarem Server ein; Timeout/Fehler wurden per `getOrDefault(false)` als Mitarbeiter behandelt und könnten unbemerkt buchen |
| 2 | `TimeTrackingApi.kt`, alle synchronen Netzwerkmethoden (`adminIdentify`, `terminalStatus`, `resolveTag`, `terminalChallenge`, `logNfcDiscovery`, `submitTerminalEvent`, `adminLogin`, `adminOverview`, `adminAction`, `adminAssignTag`, `registerDevice`, `rotateDeviceKey`, `updateDeviceInfo`) | Synchroner OkHttp-Aufruf (`execute`) bzw. blockierender HTTP-Aufruf auf dem Aufrufer-Thread | Die API hat den Aufrufer-Thread gebunden; ein Aufruf vom UI-Thread blockierte ihn | Jeder UI-Aufruf konnte die Oberfläche einfrieren; Abbruch/Timeout des Activity-Lebenszyklus hätte den Request nicht zuverlässig beenden können |
| 3 | `UpdateChecker.kt`, `checkOnStart` und Download-Broadcast-Receiver | Netzwerkprüfung auf einem `Thread`; Prüfsummenberechnung und APK-Start im `onReceive` auf dem UI-Thread; Callback per `runOnUiThread` | `Thread` ist nicht `Dispatchers.IO`; der Receiver blockiert den Main-Thread bei der Datei-Prüfsumme; der Callback kann nach dem Activity-Schluss noch die UI aktualisieren | Kein direkter UI-Block durch die Netzwerkprüfung (Thread), aber Verstoß gegen die Vorgabe „Netzwerk über Dispatchers.IO“, kurzer UI-Block durch die Prüfsumme und mögliche veraltete UI-Aktualisierung nach dem Activity-Schluss |

Weitere Stellen (`SyncBatchTransport`, `QuarantineBatchTransport`, Offline-Queue, Konfliktexport, Update-Download
via DownloadManager) wurden geprüft. Sie befinden sich bereits auf Hintergrund-Threads bzw. nutzen die
suspendierte API; die Redundanz des zusätzlichen `withContext(Dispatchers.IO)` wurde entfernt, weil die
`TimeTrackingApi` die IO-Isolation jetzt selbst übernimmt. Es waren keine weiteren `runBlocking`,
`Thread.sleep` oder synchronen `OkHttp.execute()`-Aufrufe auf dem UI-Thread gefunden.

## 3. Ursachen

- `runBlocking` in einem NFC-Callback auf dem Android-Main-Thread: Der Reader-Callback und die UI
  teilen den Main-Thread; ein synchroner Netzwerklauf blockiert beide.
- Synchrone OkHttp-Aufrufe in der API: `execute()` blockiert den Threads, der den Request startet;
  es gab keine einheitliche Cancellation über den Activity-Lebenszyklus.
- Fehlerbehandlung `runCatching { ... }.getOrDefault(false)`: Ein Timeout oder eine Verbindungswegnahme
  wurde still als „kein Administrator“ interpretiert; daraus konnte ein unbeabsichtigter
  Mitarbeiter-Fallback/ Buchungsversuch entstehen.
- `UpdateChecker` nutzte einen beliebigen `Thread` und machte die Prüfsumme/Installation im
  BroadcastReceiver auf dem Main-Thread; der UI-Update-Callback war nicht an den Activity-Lebenszyklus gebunden.

## 4. Umsetzung

### 4.1 Geänderte/neue Dateien

| Datei | Änderung | Grund |
|-------|----------|-------|
| `android/app/src/main/java/com/wachtwerk/timetracking/MainActivity.kt` | `handleTag()` startet die Erkennung in `lifecycleScope.launch`; `adminIdentifier.identify(tagId)` ersetzt das `runBlocking`; `scanLock` wird vor der Anfrage erworben und im `finally` freigegeben; die Entscheidung läuft über `adminScanAction()`; `Unknown` führt zu einer Meldung und **keiner** Buchung; der Admin-PIN-Dialog ist jetzt `suspend` und hält die Sperre bis Erfolg/Abbruch (inkl. Zurück-Taste/Äußertipp); die bestehende Buchungslogik mit `askConfirmation` bleibt unverändert | Beseitigung des UI-Blocks, sichere Sperrfreigabe, kein stiller Mitarbeiter-Fallback |
| `android/app/src/main/java/com/wachtwerk/timetracking/api/TimeTrackingApi.kt` | Öffentliche Netzwerkmethoden sind `suspend`; `terminalMutation`/Transport laufen auf `Dispatchers.IO`; `registerDevice`, `rotateDeviceKey`, `updateDeviceInfo` bleiben über die interne IO-Methode; keine Änderungen an Challenge/Nonce, ECDSA, HMAC, Geräteidentität oder Signaturprüfung | Netzwerk ausschließlich auf Hintergrundthreads, abbrechbar und mit Timeouts |
| `android/app/src/main/java/com/wachtwerk/timetracking/api/HttpTransport.kt` (neu) | `suspend fun execute(Request): Response` mit `withContext(Dispatchers.IO)`, `suspendCancellableCoroutine`, OkHttp `enqueue` und `invokeOnCancellation { call.cancel() }` | Abbruch einer Activity/Coroutine bricht den laufenden Request ab |
| `android/app/src/main/java/com/wachtwerk/timetracking/nfc/AdminIdentifier.kt` (neu) | Asynchrone Administratorerkennung mit `withTimeout`, `Dispatchers.IO`, Validierung von `isAdmin` als Boolean; Timeout/Netzwerk/fehlerhafte Antwort → `Unknown`; externe Cancellation wird weitergeworfen; `AdminScanAction`/`adminScanAction()` als produktionsseitige Entscheidung (Admin → PIN-Dialog, Mitarbeiter → Buchung, Unknown → nichts) | Saubere Fehlerklassen, kein versehentlicher Admin-/Buchungsfallback, testbare Entscheidung |
| `android/app/src/main/java/com/wachtwerk/timetracking/nfc/ScanLock.kt` (neu) | `tryAcquire(now)`, `release()`, `isInFlight` mit Mindestintervall; Aufrufer setzt die Sperre vor der Anfrage und gibt sie im `finally` frei | Doppelscans während der Anfrage werden abgelehnt; Freigabe bei Erfolg/Fehler/Abbruch/Timeout |
| `android/app/src/main/java/com/wachtwerk/timetracking/update/UpdateChecker.kt` | Prüfung in `lifecycleScope.launch(Dispatchers.IO)`, UI-Update in `withContext(Dispatchers.Main)`; Download-Receiver nutzt `goAsync()`, Prüfsumme/Installation auf `Dispatchers.IO`, Installation auf dem Main-Thread; `onResult` nur bei lebender Activity | Kein UI-Block, keine veraltete UI nach dem Activity-Schluss, keine blockierende Dateiprüfsumme |
| `android/app/src/main/java/com/wachtwerk/timetracking/offline/SyncBatchTransport.kt` | Entfernt der zusätzliche `withContext(Dispatchers.IO)`-Wrapper; `api.syncTerminalBatch(...)` läuft jetzt in der IO-Isolation der API | Keine doppelte/fehlende IO-Isolation; Verhalten unverändert |
| `android/app/src/main/java/com/wachtwerk/timetracking/offline/QuarantineBatchTransport.kt` | Entsprechend: entfernter redundanter IO-Wrapper | Wie oben |
| `android/app/build.gradle.kts` | Testdependency `com.squareup.okhttp3:mockwebserver:4.12.0` | Für die Transport-/Timeout-/Abbruchtests |
| `android/app/src/test/java/com/wachtwerk/timetracking/nfc/AdminIdentifierTest.kt` (neu) | 10 Tests: verzögerte Antwort, Main-Thread-Bedienbarkeit, Mitarbeiter/Admin/Unknown, Timeout, Serverfehler, fehlerhafte Antwort, Cancellation, Aktionszuordnung | Regressions-/Verhaltensnachweis für die neue Erkennung |
| `android/app/src/test/java/com/wachtwerk/timetracking/nfc/ScanLockTest.kt` (neu) | 5 Tests: Erstscan, Scan während der Anfrage, Mindestintervall nach Freigabe, Freigabe bei Fehler, Freigabe bei Coroutine-Abbruch | Sperr- und Doppelscan-Verhalten |
| `android/app/src/test/java/com/wachtwerk/timetracking/api/HttpTransportTest.kt` (neu) | 3 Tests: Read-Timeout bei hängendem Server, Abbruch des OkHttp-Requests, Weitergabe von Serverfehlerantworten | Timeouts, Cancellation und Fehlerantworten des Transports |
| `docs/UI-THREAD-NETWORK-FIX-REPORT.md` (neu) | Dieser Bericht | Dokumentationsauftrag |

Hinweis: `MainActivity.kt` enthält im Diff neben den hier genannten Änderungen bereits vorherige
Arbeitsstand-Änderungen (u. a. der vollständige `handleTag`-Ablauf mit `pendingRequestedAction`,
Secure-NFC und Buchungslogik). Diese wurden nicht überschrieben; die hier genannten Stellen sind die
für den Auftrag relevanten. Die beiden Batch-Transporte waren bereits für die suspendierte API
angepasst; die Änderung beschränkt sich auf das entfernen des jetzt redundanten IO-Wrappers.

### 4.2 Vorher / Nachher (Auszug)

**Bisher (blockierend):**

```kotlin
val isAdminTag = runCatching {
    kotlinx.coroutines.runBlocking(Dispatchers.IO) {
        TimeTrackingApi(this@MainActivity)
            .adminIdentify(tagId)
            .optBoolean("isAdmin")
    }
}.getOrDefault(false)
```

**Nachher (asynchron, sperrfähig):**

```kotlin
lifecycleScope.launch {
    try {
        if (pendingRequestedAction == null) {
            val admin = adminIdentifier.identify(tagId)
            when (val action = adminScanAction(admin)) {
                AdminScanAction.ShowAdminPinDialog -> {
                    showAdminPinDialog(tagId)   // suspendiert bis Erfolg/Abbruch
                    return@launch
                }
                AdminScanAction.ContinueBooking -> {
                    // fall-through in die bestehende Buchungslogik
                }
                AdminScanAction.ShowUnknown -> {
                    // Meldung, keine Buchung
                    return@launch
                }
            }
        }
        // bestehende Buchungslogik ...
    } finally {
        scanLock.release()
    }
}
```

**TimeTrackingApi/Transport:**

```kotlin
// vorher: synchroner Aufruf auf dem Aufrufer-Thread
val response = client.newCall(request).execute()

// nachher: suspendierbar, IO, abbrechbar
suspend fun execute(request: Request): Response = withContext(Dispatchers.IO) {
    suspendCancellableCoroutine<Response> { continuation ->
        val call = client.newCall(request)
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(...)
    }
}
```

**UpdateChecker:**

```kotlin
// vorher: Thread { ... runOnUiThread { ... } } und Prüfsumme im onReceive (Main)
// nachher:
owner.lifecycleScope.launch(Dispatchers.IO) {
    val message = try { ... } catch (e: Exception) { ... }
    withContext(Dispatchers.Main) { onResult(message) }
}
```

### 4.3 Sperrmechanik

- `handleTag()` erworben die `ScanLock` **vor** der ersten Netzwerkanfrage.
- Die Freigabe erfolgt im `finally` des `lifecycleScope.launch`; das gilt für Erfolg, Fehler,
  Timeout und Activity-Abbruch.
- Bei einem Administrator-Ausweis ohne vorausgewählte Buchungsart wird der PIN-Dialog über den
  suspendierten `showAdminPinDialog()` dargestellt. Die Sperre bleibt bis zum erfolgreichen Anmelden
  oder Abbruch (Zurück/Äußertipp) gehalten; bei Activity-Abbruch wird der Dialog geschlossen und
  die Sperre freigegeben. Ein fehlgeschlagene Login hält den Dialog offen und die Sperre, damit
  der Admin erneut versuchen kann; das ist bewusst keine automatische Freigabe.
- Bei einer gewählten Buchungsart wird die Admin-Erkennung übersprungen und die bestehende
  Buchungslogik inklusive `askConfirmation()` ausgeführt; die Sperre bleibt bis zum Abschluss
  der Buchung/ Bestätigung gehalten.
- `Unknown` (Timeout/Netzwerk/fehlerhafte Antwort) löst weder PIN-Dialog noch Buchung aus.

## 5. Tests und tatsächliche Ergebnisse

**Befehle:**

```bash
cd /home/xonni/WWP-NFC/android
./gradlew :app:testDebugUnitTest :app:assembleDebug :app:lintDebug --console=plain
```

**Ergebnis:** `BUILD SUCCESSFUL`.
- Unit-Tests: **138 Tests, 0 Failures, 0 Errors, 0 skipped**.
- Debug-APK: erfolgreich erzeugt (`:app:assembleDebug`).
- Lint: `BUILD SUCCESSFUL` (`:app:lintDebug`; Report unter
  `android/app/build/reports/lint-results-debug.html`).
- `git diff --check`: keine Whitespace-/Konfliktmarkierungen.

**Neue Tests:**

| Klasse | Tests |
|-------|-------|
| `AdminIdentifierTest` | `verzögerte_adminantwort_liefert_admin`, `mainThread_bleibt_bedienbar_waehrend_langamer_antwort`, `normaler_mitarbeiter_wird_erkannt`, `administrator_löst_pin_dialog_aus`, `mitarbeiter_löst_buchungslogik_aus`, `unbekannt_löst_nichts_aus`, `timeout_ergibt_unbekannt_und_führt_zu_keiner_buchung`, `serverfehler_ergibt_unbekannt_und_führt_zu_keiner_buchung`, `fehlerhafte_antwort_ohne_gültiges_isadmin_ergibt_unbekannt`, `coroutine_abbrechnung_bricht_ab` |
| `ScanLockTest` | `erster_scan_wird_gelassen`, `scan_waehrend_laufender_anfrage_wird_abgelehnt`, `min_intervall_nach_freigabe_wird_ergewogen`, `sperre_wird_bei_fehler_freigegeben`, `sperre_wird_bei_coroutine_abbruch_freigegeben` |
| `HttpTransportTest` | `hangender_server_wird_per_readtimeout_beendet`, `coroutine_abbrechnung_bricht_okhttp_request_ab`, `serverfehler_wird_als_antwort_zugeleitet` |

**Zuordnung zu den verlangten Testfällen:**

| Auftragsfall | Nachweis |
|--------------|---------|
| 1. Admin-Erkennung mit verzögerter Serverantwort | `verzögerte_adminantwort_liefert_admin` (300 ms Verzögerung, erwartet `Admin`) |
| 2. Main-Thread bleibt nicht blockiert | `mainThread_bleibt_bedienbar_waehrend_langamer_antwort` (Heartbeat auf dem UI-Executor innerhalb von 500 ms während einer 1-s-Anfrage) |
| 3. Normale Mitarbeitererkennung nach negativer Admin-Prüfung | `normaler_mitarbeiter_wird_erkannt`, `mitarbeiter_löst_buchungslogik_aus` |
| 4. Admin-Erkennung mit anschließendem PIN-Dialog | `administrator_löst_pin_dialog_aus` (produktionsseitige `adminScanAction` → `ShowAdminPinDialog`); die Dialog-UI selbst ist nicht instrumentiert |
| 5. Netzwerk-Timeout während der Admin-Erkennung | `timeout_ergibt_unbekannt_und_führt_zu_keiner_buchung` (2 s Fake, 200 ms Timeout → `Unknown`, keine Buchung) |
| 6. Activity/Coroutine-Abbruch während laufendem Request | `coroutine_abbrechnung_bricht_ab` (Cancellation der Erkennung) und `coroutine_abbrechnung_bricht_okhttp_request_ab` (OkHttp-Request-Abbruch bei 5 s Header-Verzögerung) |
| 7. Wiederholte NFC-Erkennung während laufender Anfrage | `scan_waehrend_laufender_anfrage_wird_abgelehnt`, `min_intervall_nach_freigabe_wird_ergewogen`, `sperre_wird_bei_coroutine_abbruch_freigegeben`, `sperre_wird_bei_fehler_freigegeben` |
| 8. Fehlerhafte Serverantwort | `serverfehler_ergibt_unbekannt_und_führt_zu_keiner_buchung`, `fehlerhafte_antwort_ohne_gültiges_isadmin_ergibt_unbekannt`, `serverfehler_wird_als_antwort_zugeleitet` |
| 9. Keine doppelte Admin-/Buchungsverarbeitung | `scan_waehrend_laufender_anfrage_wird_abgelehnt`, `unbekannt_löst_nichts_aus`, `min_intervall_nach_freigabe_wird_ergewogen` |

**Grenzen der Tests:**

- Die Tests prüfen die neuen Ausführungspfade `AdminIdentifier`, `AdminScanAction`, `ScanLock` und
  `HttpTransport` tatsächlich (nicht nur Quelltext-Suche). Sie prüfen **nicht** die vollständige
  Activity-Verdrahtung (`MainActivity.handleTag`), die Dialog-UI, Secure-NFC, Offline-Sync,
  Geräteverwaltung und die Admin-Verwaltung auf einem Gerät.
- Eine instrumentierte Testsuite/ ein Emulator/ein Gerät stand nicht zur Verfügung; daher wurden
  keine Instrumentation- oder Hardwaretests ausgeführt. Der Auftrag verlangt einen echten
  Hardwaretest nur, wenn er tatsächlich auf einem bereitgestellten Gerät läuft; das ist hier
  nicht der Fall.
- Backend-Regressionstests: Es gab **keine** Änderung an Backend-Code, Endpunkten, JSON-Schemata
  oder Krypto/Challenge-/Nonce-/Signaturlogik. Die gemeinsamen Schnittstellen sind unverändert;
  Backend-Regressionstests sind daher nicht erforderlich. Falls gewünscht, kann zusätzlich
  ein Backend-Testlauf erfolgen.

## 6. Erhaltener Funktionsumfang

| Funktion | Status |
|----------|--------|
| Administratorerkennung über NFC | asynchron eingebaut, Logik/Entscheidung unit-getestet; Dialog auf Gerät offen |
| Administrator-PIN-Abfrage/-Anmeldung | bestehender Dialogfluss erhalten; Dialog hält jetzt die Sperre bis Erfolg/Abbruch; Login auf Gerät offen |
| Administrator-Anmeldung/Verwaltung | Aufruf/API unverändert, nur suspendiert/IO; UI-Flow unverändert |
| Geräteverwaltung über das Terminal | unverändert, kompilierbar; Gerätetest offen |
| Mitarbeitererkennung | unverändert, unit-getestet über `AdminIdentification.Employee`/Entscheidung |
| Kommen, Gehen, Pausenbuchungen | bestehende `askConfirmation`/Buchungslogik unverändert; Sperre wird bis zum Abschluss gehalten; Gerätetest offen |
| Secure-NFC-Verarbeitung | unverändert; Challenge/Nonce/ECDSA/HMAC/Signatur nicht angefasst; Gerätetest offen |
| Doppel-Scan-Schutz | `ScanLock` neu/getestet; Admin-Dialog und Buchungsbestätigung halten die Sperre; Wiederholscans während der Anfrage werden abgelehnt |
| Gerätefreigabe/-sperrung | unverändert, kompilierbar; Gerätetest offen |
| Offline-Warteschlange / automatische Synchronisierung | unverändert; API suspendiert/IO; Sync-Transporte ohne redundanten Wrapper; Gerätetest offen |
| Quarantäne / verschlüsselter Konfliktexport | unverändert; API suspendiert/IO; Gerätetest offen |
| Serverreceipts / Idempotenz | unverändert; keine Änderung an der Serverlogik; Gerätetest offen |

Es wurden keine Funktionen entfernt, vereinfacht oder durch Platzhalter ersetzt. Die Architektur von
WWP-NFC wurde nicht neu geschrieben.

## 7. Offene Punkte / Grenzen

1. **Gerätetest / instrumentierte UI-Prüfung nicht durchgeführt.** Es gibt in dieser Umgebung keinen
   verfügbaren Emulator/ein echtes Gerät, das für einen Test verwendet wurde. Empfohlen wird ein
   Test auf dem bereitgestellten Samsung-Testterminal (SM-S901B) per ADB/Tailscale, nach ausdrücklicher
   Freigabe: NFC-Scan mit Admin-/Mitarbeiterkarte, langsamer/unerreichbarer Server, Timeout, Neustart/
   Activity-Abbruch während der Anfrage, PIN-Dialog, Buchung, Offline-Queue.
2. **Admin-PIN-Dialog hält die Sperre bis Erfolg/Abbruch.** Ein fehlgeschlagener Login lässt Dialog
   und Sperre bewusst offen (Retry möglich). Activity-Abbruch gibt frei. Das ist gewollt, um
   doppelte Admin-Dialoge zu vermeiden; falls der Nutzer eine Freigabe schon bei fehlgeschlagenem
   Login wünscht, ist das eine bewusste Produktentscheidung.
3. **Update-Download-Receiver:** Die Prüfsumme/Installation läuft jetzt auf `Dispatchers.IO` und
   installiert auf dem Main-Thread; der Receiver nutzt `goAsync()`. Bei Prozess-Tod kann der
   Pending-Result Timeout eintreten; die Download-Datei bleibt erhalten. Das ist ein bekanntes
   Verhalten, keine Regression.
4. **Kein Commit/Push/Deployment.** Die Änderungen liegen uncommitted im Arbeitsbaum. Es wurde
   nichts auf `origin/main` gepusht und nichts deployt. Der Commit/Push ist ausdrücklich erst nach
   Freigabe vorgesehen.
5. **Bestehende Arbeitsstand-Änderungen:** Der Arbeitsbaum enthält bereits vorherige Änderungen
   (u. a. die beiden Batch-Transporte und `docs/PHASE2-IMPLEMENTIERUNGSBERICHT.md`, letzteres
   untracked/unrelated). Sie wurden nicht überschrieben. Der Diff von `MainActivity.kt` enthält
   neben den Auftragsänderungen diesen Vorarbeitsstand.
6. **Build-Warnings:** Die Kompilierung meldet vorhandene Deprecated-APIs
   (`startActivityForResult`, `getParcelableExtra`, `isInsideSecureHardware`) — diese sind nicht
   durch diesen Fix neu eingeführt und wurden nicht geändert.

## 8. Abschlusskriterien – Prüfung

| Kriterium | Status |
|-----------|--------|
| Kein blockierender Netzwerkaufruf auf dem UI-Thread | Umgesetzt: `runBlocking`/synchrone `execute()`/synchroner `HttpURLConnection`-UI-Aufruf nicht vorhanden; `UpdateChecker` auf IO; `HttpTransport` abbrechbar. Vollständiger Gerätetext offen. |
| Administratorerkennung funktioniert weiter | Logik/Entscheidung unit-getestet; Produktionsverdrahtung kompiliert; Dialog/Scan auf Gerät offen |
| Oberfläche bleibt bei langsamer Antwort bedienbar | `mainThread_bleibt_bedienbar...` + IO-Architektur; UI-Verhalten auf Gerät offen |
| Regressionstests erfolgreich | 138 Tests, 0 Failures/Errors/Skipped |
| Android-Debug-Build erfolgreich | `:app:assembleDebug` BUILD SUCCESSFUL |
| Dokumentation vollständig aktualisiert | Dieser Bericht; Datei `docs/UI-THREAD-NETWORK-FIX-REPORT.md` |
| Kein ungeplanter Umfang / keine Produktionsänderung | Nur die genannten App-Dateien/Tests/Doku; kein Deployment, kein Commit/Push; bestehende Änderungen nicht überschrieben |

**Nächster Schritt:** Review des Diffs. Auf Wunsch wird anschließend ein Gerätetest (Samsung
Testterminal) und/oder ein Commit/Push nach ausdrücklicher Freigabe durchgeführt. Ohne Freigabe
werden weder committet, gepusht noch deployed.