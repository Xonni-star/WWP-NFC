const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking');
const worker = fs.readFileSync(path.join(root, 'offline', 'SyncWorker.kt'), 'utf8');
const dao = fs.readFileSync(path.join(root, 'offline', 'OfflineDatabase.kt'), 'utf8');
const queue = fs.readFileSync(path.join(root, 'offline', 'SyncQueue.kt'), 'utf8');
const activity = fs.readFileSync(path.join(root, 'MainActivity.kt'), 'utf8');

test('a deterministic rejection leaves the pending queue instead of staying there forever', () => {
  // Rejected operations must not be counted as waiting any more. They are kept
  // as "rejected" (auditable) and pruned after a while, never retried.
  assert.match(worker, /if \(retryable\)[\s\S]{0,400}?dao\.update\(/);
  assert.match(worker, /else\s*\{[\s\S]{0,400}?dao\.reject\(operationId/);
  assert.match(dao, /status = 'rejected'/);
});

test('the rejection reason is recorded and shown on the terminal', () => {
  assert.match(queue, /recordLastError/);
  assert.match(queue, /lastError/);
  assert.match(activity, /lastError/);
});

test('old conflicts are pruned so they do not accumulate', () => {
  assert.match(dao, /DELETE FROM pending_operations WHERE status = 'conflict'/);
  assert.match(worker, /deleteConflicts|deleteOldConflicts/);
});
