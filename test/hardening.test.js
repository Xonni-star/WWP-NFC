'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('SMTP password check relies on the server-side stored password', () => {
  const source = read('server', 'index.js');
  assert.ok(!source.includes('body.hasStoredPass'));
  assert.ok(source.includes('!current.hasSmtpPass'));
});

test('Android terminal requires HTTPS before storing the server URL', () => {
  const source = read('android', 'app/src/main/java/com/wachtwerk/timetracking/MainActivity.kt');
  const check = source.indexOf('isHttpsUrl(url)');
  const save = source.indexOf('auth.setServerUrl(url)');
  assert.ok(check > -1, 'HTTPS check missing');
  assert.ok(save > check, 'server URL is saved before the HTTPS check');
});

test('correction approval re-resolves and stores the shift assignment', () => {
  const source = read('server', 'time-tracking', 'time-tracking-router.js');
  assert.ok(source.includes('resolveShiftForTime'));
  assert.ok(source.includes('UPDATE time_tracking_events SET effective_time=$2,shift_id=$3'));
});