# Offline-Synchronisierung

## Lokale Speicherung (Android, Room)

Tabelle `pending_operations` (`OfflineDatabase.kt`, Schema-Version 3):

| Feld | Zweck |
|---|---|
| `operationId` | unveränderliche ID je Scan |
| `sequenceNo` | fortlaufende Nummer in Scan-Reihenfolge |
| `payloadJson` | ursprüngliche Anfrage (Ausweis, Zeit, Aktion …) |
| `status` | `pending`, `rejected` (kurz aufbewahrt), `confirmed` |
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

| Ergebnis | Verhalten |
|---|---|
| `accepted` / `duplicate` | Operation wird entfernt (Serverreceipt ist der Nachweis) |
| 408/429/5xx | bleibt `pending`, Retry mit Backoff |
| deterministische Ablehnung (400/403/409/422) | wird als `rejected` mit Serverantwort aufbewahrt (7 Tage), Grund wird am Terminal angezeigt, nicht erneut gesendet |
| Gerät gesperrt/widerrufen (401–403) | wird nicht eingereiht; Terminal zeigt den Status |

## Gerätewiderruf während Offline-Zeit

Der Server prüft bei jeder Synchronisierung die Gerätefreigabe. Ein widerrufenes
Gerät erhält 403 – seine Buchungen werden nicht stillschweigend akzeptiert.

## Zeitstempel

Die Client-Zeit wird übernommen, aber der Server setzt die effektive Zeit und
prüft die Schichtzuordnung; Gerätezeit allein ist nicht verbindlich.

## Tests

`test/android-offline-sync.test.js` und `test/android-sync-queue.test.js` prüfen
Reihenfolge, Aufbewahrung von Ablehnungen und Widerrufsverhalten im Quelltext.
Ein mehrtägiger Offline-Test auf Hardware steht aus.
