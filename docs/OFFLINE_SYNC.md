# Offline-Synchronisierung

## Lokale Speicherung (Android, Room)

Tabelle `pending_operations` (`OfflineDatabase.kt`, Schema-Version 3):

| Feld | Zweck |
|---|---|
| `operationId` | unveränderliche ID je Scan |
| `sequenceNo` | fortlaufende Nummer in Scan-Reihenfolge |
| `payloadJson` | ursprüngliche Anfrage (Ausweis, Zeit, Aktion …) |
| `status` | `pending`, `confirmed` (wird nach Sync entfernt), `rejected` (kurz aufbewahrt), `conflict` (Gerätesperre/Prüffall) |
| `errorCode`, `serverResponse` | Ablehnungsgrund und Serverantwort |
| `createdAt`, `lastAttemptAt`, `receiptId` | Nachvollziehbarkeit |

Die Datenbank liegt im privaten App-Speicher; sie ist über `allowBackup=false`
von Geräte-Backups ausgeschlossen.

## Synchronisierung (`SyncWorker`, WorkManager)

- Läuft periodisch (15 min) und zusätzlich sofort nach einer Offline-Buchung
  (`SyncScheduler`).
- Verarbeitet strikt nach `sequenceNo` – eine spätere Buchung wird nicht vor
  einer offenen früheren verarbeitet.
- Batch an `POST /terminal/sync/batch`; der Server ist idempotent über
  Operation-ID und Sync-Receipts.
- Antworten werden über `operationId` eindeutig der Operation zugeordnet.

## Konfliktmanagement

Die Bewertung liegt in `SyncBatchProcessor.plan` (rein, ohne Android/Room/OkHttp)
und ist unit-getestet. Verbunden wird sie mit dem Transport über
`SyncBatchTransport`; in der Produktion `DefaultSyncBatchTransport` →
`TimeTrackingApi.syncTerminalBatch`.

| Ergebnis | Verhalten |
|---|---|
| 2xx mit `status=accepted` oder `duplicate` **und** Receipt (`eventId`) | wird als `confirmed` markiert (Receipt wird gespeichert) und nach Anwendung aus der offenen Warteschlange entfernt |
| 2xx mit `accepted`/`duplicate`, aber **ohne** Receipt | **keine** Bestätigung: bleibt `pending` (`missing_receipt`) und wird erneut gesendet; der nächste Versuch soll Dublett + Receipt liefern |
| wiederholte Ergebniszeile für dieselbe Operation-ID | nur die erste Zeile wird bewertet (Dedupe); keine zweite Bestätigung |
| unbekannte Operation-ID | wird ignoriert: bestätigt nichts und zählt nicht als bearbeitet; fehlt eine bekannte Operation, wird der Batch wiederholt |
| 202/204 oder anderes 2xx ohne Bestätigungsstatus (z. B. `queued`) | **ambig**: bleibt `pending` (`ambiguous_status`), wird erneut gesendet – nie als Ablehnung oder Erfolg |
| 408/429/5xx (500/502/503/504) | transient: bleibt `pending` (`server_error`), Retry mit Backoff, gleiche Operation-ID |
| 400/404/409/422 | deterministisch abgelehnt: wird als `rejected` mit Code/Serverantwort aufbewahrt (7 Tage), nicht gelöscht, nicht erneut gesendet |
| 401/403 (Gerät gesperrt/widerrufen) | alle betroffenen Operationen werden als `conflict` (`device_not_authorized`) zurückgehalten, kein stilles Löschen, keine Erfolgsmeldung; Sync stoppt |
| leere Ergebnismenge / Antwort nach Server-Commit vor Antwort | Batch bleibt unvollständig → Retry; ein späteres Dublett mit Receipt bestätigt genau einmal und erzeugt keine zweite Buchung |

Der Batch gilt nur dann als abgeschlossen, wenn jede lokale Operation eine
Ergebniszeile hat, erfolgreich bestätigt (mit Receipt) oder deterministisch
abgelehnt ist. Fehlende Zeilen oder Retry-Vorschläge führen zu `shouldRetry`.

## Gerätewiderruf während Offline-Zeit

Der Server prüft bei jeder Synchronisierung die Gerätefreigabe. Ein widerrufenes
Gerät erhält 401/403 – pro Operation oder als HTTP-Fehler. In beiden Fällen
werden die betroffenen (bei HTTP-Fehler: alle) Operationen als Konflikt
zurückgehalten statt gelöscht; der Worker endet mit `failure` (keine stille
Erfolgsmeldung). Die Buchungen bleiben für die Prüfung nachvollziehbar.

## Zeitstempel

Die Client-Zeit wird übernommen, aber der Server setzt die effektive Zeit und
prüft die Schichtzuordnung; Gerätezeit allein ist nicht verbindlich.

## Tests

Automatisiert (Unit, ohne Gerät):

- `SyncBatchProcessorTest` (bestehend): Bestätigung mit Receipt, Teilerfolg,
  deterministische Ablehnung, fehlende Ergebniszeile, leere Antwort,
  Gerätesperre, unbekannte IDs, 408/429, Receipt-Fallback.
- `SyncBatchProcessorRegressionTest` (neu): akzeptierte neue Operation ohne
  Receipt wird nicht bestätigt und wird wiederholt; Dublett ohne Receipt;
  späteres Dublett nach verlorener Antwort; wiederholte Ergebniszeilen
  erzeugen nur eine Bestätigung; unbekannte Operation-IDs; 202/204/ambig
  2xx; Statuscode-Matrix 400/404/409/422 (Ablehnung) vs. 408/429/5xx/202/204
  (Retry); gemischter Erfolg/Ablehnung/Retry; leere Ergebnismenge.

Instrumented (echt Room/Queue/WorkManager, Fake-Transport; auf Emulator
ausgeführt, nicht auf dem Samsung-Gerät):

- `SyncOfflineIntegrationTest`: online mit mehreren Buchungen und wiederholten
  Ergebniszeilen; Offline mit späterer Wiederherstellung; App-Neustart/Reopen
  der Datenbank mit automatischer Synchronisierung; teilweiser Batch, der
  nur den offenen Teil wiederholt; dauerhafte 422-Fehler werden abgelehnt und
  bleiben erhalten; Gerätewiderruf 403 hält alle als Konflikt ohne Löschung;
  Abbruch nach Server-Commit vor Antwort plus späteres Dublett ohne
  Doppelbuchung; unbekannte Ergebniszeilen werden ignoriert.

Ein echter 72-Stunden-Hardwaretest steht aus; der reproduzierbare Plan ist
in `docs/OFFLINE-72H-HARDWARE-TEST.md` dokumentiert. Die Automatisierung
ersetzt diesen Hardwaretest nicht.
