const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking');
const activity = fs.readFileSync(path.join(root, 'MainActivity.kt'), 'utf8');
const policy = fs.readFileSync(path.join(root, 'BookingFlowPolicy.kt'), 'utf8');
const worker = fs.readFileSync(path.join(root, 'offline', 'SyncWorker.kt'), 'utf8');
const queue = fs.readFileSync(path.join(root, 'offline', 'SyncQueue.kt'), 'utf8');
const dao = fs.readFileSync(path.join(root, 'offline', 'OfflineDatabase.kt'), 'utf8');
const engine = fs.readFileSync(path.join(root, 'offline', 'OfflineSyncEngine.kt'), 'utf8');

// Nur die beiden catch-Blöcke, nicht der hilfsmethoden folgende Bereich.
const catchBlock = activity.slice(
  activity.indexOf('catch (error: TimeTrackingApi.ApiException)'),
  activity.indexOf('private enum class OfflineFallbackOutcome')
);

test('offline-Buchung erfolgt nur nach ausdrücklicher Bestätigung, nie automatisch', () => {
  // Kein direktes queueOfflineBooking im Fehlerfall; der Fallback läuft
  // über die Policy und die Bestätigungsdialoge.
  assert.doesNotMatch(catchBlock, /queueOfflineBooking\(/);
  assert.match(catchBlock, /offerOfflineFallback\(/);

  // Die Policy entscheidet zuerst: Standard-Ausweis + transiente Fehler.
  assert.match(policy, /tagType == "standard"/);
  assert.match(policy, /httpStatus == 408 \|\| api.httpStatus == 429 \|\| api.httpStatus >= 500/);
  assert.match(policy, /SSLException/);
  assert.match(policy, /CancellationException/);

  // Der Offline-Dialog ist eindeutig: keine Serverbuchung, nur lokal.
  assert.match(activity, /askConfirmation\([^)]*offline = true\)/);
  assert.match(activity, /Ja, offline speichern/);
  assert.match(activity, /Keine Serverbuchung/);
  assert.match(activity, /Serverprüfung und der Serverreceipt erfolgen später/);

  // 401/403 bleiben ohne Queue-Eintrag.
  const revoked = catchBlock.slice(catchBlock.indexOf('httpStatus in 401..403'));
  assert.doesNotMatch(revoked.slice(0, 400), /SyncQueue\.enqueue/);
  // Unbekannte/gesperrte Ausweise laden ebenfalls keinen Offline-Fallback.
  assert.match(catchBlock, /tag_not_found/);
  assert.match(catchBlock, /tag_employee_required/);
});

test('Offline-Payload enthält requestedAction vor dem ersten Netzwerkaufruf', () => {
  assert.match(activity, /BookingFlowPolicy\.buildBookingPayload\(/);
  assert.match(activity, /requestedAction = requestedAction/);
  assert.match(activity, /submitTerminalEvent\(payload, requestedAction\)/);
  assert.match(policy, /\.put\("requestedAction", requestedAction\)/);
  // Der Payload wird vor resolveTag/submit erzeugt, nicht erst im Fehlerfall.
  const payloadIndex = activity.indexOf('val payload = withContext');
  const resolveIndex = activity.indexOf('TimeTrackingApi(this@MainActivity).resolveTag(tagId)');
  assert.ok(payloadIndex > -1 && resolveIndex > -1 && payloadIndex < resolveIndex);
});

test('nicht erlaubte Aktion wird nicht durch den Servervorschlag ersetzt', () => {
  assert.match(activity, /if \(!allowed\.contains\(requestedAction\)/);
  assert.doesNotMatch(activity, /!allowed\.contains\(pendingRequestedAction\) && !allowed\.contains\(nextAction\)/);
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
  // archiviert (store.reject -> dao.reject), nichts gelöscht.
  assert.match(engine, /store\.reject\(/);
  assert.match(dao, /serverResponse/);
  assert.match(dao, /status = 'rejected'/);
  assert.match(dao, /conflictReason = :conflictReason/);
});