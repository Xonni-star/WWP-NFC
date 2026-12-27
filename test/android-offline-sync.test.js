const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking');
const activity = fs.readFileSync(path.join(root, 'MainActivity.kt'), 'utf8');
const worker = fs.readFileSync(path.join(root, 'offline', 'SyncWorker.kt'), 'utf8');
const queue = fs.readFileSync(path.join(root, 'offline', 'SyncQueue.kt'), 'utf8');
const dao = fs.readFileSync(path.join(root, 'offline', 'OfflineDatabase.kt'), 'utf8');
const engine = fs.readFileSync(path.join(root, 'offline', 'OfflineSyncEngine.kt'), 'utf8');

// The booking catch block starts at the receipt handling and ends before the
// last closing braces of handleTag.
const catchBlock = activity.slice(
  activity.indexOf('catch (error: TimeTrackingApi.ApiException)'),
  activity.indexOf('private fun terminalActionLabel')
);

test('a booking is queued on any server/network failure, not only on HTTP 5xx', () => {
  assert.match(catchBlock, /httpStatus >= 500/);
  // The general catch queues IOExceptions (no connection, timeout, DNS).
  // Seit P1 laeuft das ueber queueOfflineBooking -> SyncQueue.enqueue (mit Speicher-/
  // Nachweis-Pruefung; Erfolgsmeldung nur wenn tatsaechlich gespeichert).
  assert.match(catchBlock, /catch \(error: Exception\)[\s\S]*queueOfflineBooking\(/);
  assert.match(activity, /SyncQueue\.enqueue\(this@MainActivity, operationId, payload, auth\.deviceId\(\)\)/);
  assert.match(activity, /EnqueueResult\.StorageCritical/);
  assert.match(activity, /EnqueueResult\.Failed/);
});

test('queued operations carry an incrementing sequence number and keep their order', () => {
  assert.match(queue, /sequenceNo|insertWithNextSequence/);
  // Die Sequenz wird atomar in der Datenbank vergeben (MAX+1 in einer Anweisung),
  // damit zwei parallele Scans nie dieselbe Nummer erhalten.
  assert.match(dao, /COALESCE\(MAX\(sequenceNo\), 0\) \+ 1/);
  assert.match(dao, /ORDER BY sequenceNo/);
});

test('a device revocation during an offline period does not silently accept queued bookings', () => {
  assert.match(catchBlock, /httpStatus in 401\.\.403/);
  const revoked = catchBlock.slice(catchBlock.indexOf('httpStatus in 401..403'));
  assert.doesNotMatch(revoked.slice(0, 400), /SyncQueue\.enqueue/);
});

test('rejected operations stay auditable instead of being deleted', () => {
  // Die Engine wendet den Plan an: Ablehnung wird mit Code/Serverantwort/Grund
  // archiviert (store.reject -> dao.reject), nichts geloescht.
  assert.match(engine, /store\.reject\(/);
  assert.match(dao, /serverResponse/);
  assert.match(dao, /status = 'rejected'/);
  assert.match(dao, /conflictReason = :conflictReason/);
});
