const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking');
const worker = fs.readFileSync(path.join(root, 'offline', 'SyncWorker.kt'), 'utf8');
const processor = fs.readFileSync(path.join(root, 'offline', 'SyncBatchProcessor.kt'), 'utf8');
const dao = fs.readFileSync(path.join(root, 'offline', 'OfflineDatabase.kt'), 'utf8');
const queue = fs.readFileSync(path.join(root, 'offline', 'SyncQueue.kt'), 'utf8');
const activity = fs.readFileSync(path.join(root, 'MainActivity.kt'), 'utf8');
const engine = fs.readFileSync(path.join(root, 'offline', 'OfflineSyncEngine.kt'), 'utf8');

test('a deterministic rejection leaves the pending queue instead of staying there forever', () => {
  // Die Entscheidung liegt seit der Refactorisierung in SyncBatchProcessor;
  // der Worker wendet die Planung auf die Datenbank an. Prueft wird daher
  // die neue Architektur mit denselben Invarianten: Retry nur fuer transiente
  // Fehler, deterministische Ablehnung wird archiviert und nicht geloescht.
  // Seit P1 delegiert der Worker an OfflineSyncEngine (unit-testbar ueber QueueStore).
  // P1.1: Quarantaene-Übertragung laeuft separat, nutzt aber dieselbe Queue-Store-Basis.
  assert.match(worker, /OfflineSyncEngine\((RoomQueueStore\(dao\)|store)\)/);
  assert.match(worker, /QuarantineSyncEngine\((RoomQueueStore\(dao\)|store)\)/);
  assert.match(engine, /processor\.plan\(/);
  assert.match(processor, /408|429|>= 500/);
  assert.match(processor, /rejected \+=/);
  assert.match(processor, /status = "pending"/);
  assert.match(dao, /status = 'rejected'/);
  assert.match(dao, /serverResponse/);
});

test('the rejection reason is recorded and shown on the terminal', () => {
  assert.match(queue, /recordLastError/);
  assert.match(queue, /lastError/);
  assert.match(activity, /lastError/);
});

test('conflicts and rejections are never pruned automatically (P1: no data loss)', () => {
  // Es gibt keine zeitgesteuerte Loeschung von Konflikten/Ablehnungen mehr.
  assert.doesNotMatch(dao, /deleteOldConflicts|deleteOldRejected|deleteConflicts/);
  assert.doesNotMatch(worker, /deleteOldConflicts|deleteOldRejected|deleteConflicts|cutoff/);
  assert.doesNotMatch(engine, /deleteOldConflicts|deleteOldRejected|deleteConflicts|cutoff/);
  assert.doesNotMatch(dao, /DELETE FROM pending_operations WHERE status = 'conflict'/);
  assert.doesNotMatch(dao, /DELETE FROM pending_operations WHERE status = 'rejected'/);
  assert.doesNotMatch(dao, /DELETE FROM pending_operations[^\n]*createdAt\s*</);
  // Einziger DELETE: bestaetigte Buchung mit Serverreceipt.
  assert.match(dao, /DELETE FROM pending_operations WHERE status = 'confirmed' AND serverStatus = 'accepted' AND receiptId IS NOT NULL AND receiptId != ''/);
});
