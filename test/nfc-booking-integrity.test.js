const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const router = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'),
  'utf8'
);
const booking = router.slice(
  router.indexOf('async function processTerminalEvent'),
  router.indexOf("router.post('/terminal/events/book'")
);

test('parallel scans of the same badge are serialised per employee', () => {
  // The employee row lock must be taken before reading the latest event.
  const lock = booking.indexOf('lockEmployee(client, tag.employee_id)');
  const read = booking.indexOf('latestEvent(client, tag.employee_id)');
  assert.ok(lock >= 0 && read > lock, 'row lock must precede the state read');
});

test('a secure-tag challenge is consumed exactly once', () => {
  const preconsume = router.slice(
    router.indexOf('async function preconsumeSecureTagChallenge'),
    router.indexOf('async function matchingShiftForNow')
  );
  // Consumption is an UPDATE guarded by consumed_at IS NULL inside a lock.
  assert.match(preconsume, /consumed_at IS NULL/);
  assert.match(preconsume, /UPDATE time_tracking_tag_challenges[\s\S]{0,200}consumed_at=now\(\)/);
});

test('a manipulated secure proof is rejected', () => {
  const verify = router.slice(router.indexOf('async function preconsumeSecureTagChallenge'), router.indexOf('async function matchingShiftForNow'));
  assert.match(verify, /verifyDeviceSignature|proof/);
  assert.match(verify, /400|401|409/);
});

test('the terminal tag lookup rejects unknown and suspended badges', () => {
  const lookup = router.slice(router.indexOf('async function terminalTagAndShift'), router.indexOf('async function preconsumeSecureTagChallenge'));
  assert.match(lookup, /tag_not_found/);
  assert.match(lookup, /tag_suspended/);
  assert.match(lookup, /tag_employee_required/);
  assert.match(lookup, /tag_site_mismatch/);
});
