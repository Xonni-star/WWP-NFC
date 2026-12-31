'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  fingerprint,
  isValidTransition,
  determineTerminalNextAction,
  earlyCheckoutMinutes,
  isDuplicateTap,
  shiftContainsTime,
  summarizeEvents,
  timeRangeMinutes,
  encryptSecret,
  decryptSecret
} = require('../server/time-tracking/time-tracking-router');

test('early check-out is blocked more than 30 minutes before the shift end', () => {
  const shift = { date: '2026-12-18', start: '06:00', end: '14:00' };
  assert.equal(earlyCheckoutMinutes(shift, '2026-12-18T13:29:00+01:00'), 31);
  assert.equal(earlyCheckoutMinutes(shift, '2026-12-18T13:30:00+01:00'), 30);
  assert.equal(earlyCheckoutMinutes(shift, '2026-12-18T13:45:00+01:00'), 15);
  assert.equal(earlyCheckoutMinutes(shift, '2026-12-18T14:10:00+01:00'), 0);
});

test('the 30-minute early check-out window also works across midnight', () => {
  const shift = { date: '2026-12-18', start: '22:00', end: '06:00' };
  assert.equal(earlyCheckoutMinutes(shift, '2026-12-19T05:20:00+01:00'), 40);
  assert.equal(earlyCheckoutMinutes(shift, '2026-12-19T05:40:00+01:00'), 20);
  assert.equal(earlyCheckoutMinutes(shift, '2026-12-19T06:30:00+01:00'), 0);
});

test('device status is locked in the same transaction that checks a terminal booking', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'),
    'utf8'
  );
  assert.match(source, /SELECT \* FROM time_tracking_devices WHERE id=\$1 FOR UPDATE/i);
  const actions = source.slice(
    source.indexOf("router.post('/devices/:id/action'"),
    source.indexOf("router.get('/tags'")
  );
  assert.match(actions, /SELECT \* FROM time_tracking_devices WHERE id=\$1 FOR UPDATE/i);
  const terminal = source.slice(
    source.indexOf('async function processTerminalEvent'),
    source.indexOf("router.post('/terminal/events/book'")
  );
  assert.doesNotMatch(terminal, /pool\.query\(/);
});

test('terminal challenge replay consumption does not acquire a second pool connection inside an event transaction', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'),
    'utf8'
  );
  assert.match(source, /prepareSecureTagChallengeForOperation/);
  assert.match(source, /SAVEPOINT terminal_booking/);
  assert.match(source, /ROLLBACK TO SAVEPOINT terminal_booking/);
  const web = source.slice(
    source.indexOf('async function processEvent'),
    source.indexOf("router.post('/events/check-in'")
  );
  assert.doesNotMatch(web, /pool\.query\(/);
});

test('time-tracking state machine accepts only valid transitions', () => {
  assert.equal(isValidTransition(null, 'check_in'), true);
  assert.equal(isValidTransition(null, 'check_out'), false);
  assert.equal(isValidTransition('checked_in', 'break_start'), true);
  assert.equal(isValidTransition('checked_in', 'break_end'), false);
  assert.equal(isValidTransition('checked_in', 'check_out'), true);
  assert.equal(isValidTransition('on_break', 'break_end'), true);
  assert.equal(isValidTransition('on_break', 'check_out'), true);
  assert.equal(isValidTransition('checked_out', 'check_in'), false);
});

test('terminal next action is derived only from server state', () => {
  assert.deepEqual(determineTerminalNextAction(null), {
    nextAction: 'check_in',
    allowedActions: ['check_in'],
    state: 'checked_out'
  });
  assert.deepEqual(determineTerminalNextAction('checked_in'), {
    nextAction: 'break_start',
    allowedActions: ['break_start', 'check_out'],
    state: 'checked_in'
  });
  assert.deepEqual(determineTerminalNextAction('on_break'), {
    nextAction: 'break_end',
    allowedActions: ['break_end', 'check_out'],
    state: 'on_break'
  });
});

test('a requested check-in/check-out action is applied only when the server state allows it', () => {
  assert.deepEqual(determineTerminalNextAction(null, 'check_in'), {
    nextAction: 'check_in',
    allowedActions: ['check_in'],
    state: 'checked_out',
    requestedAction: 'check_in'
  });
  assert.deepEqual(determineTerminalNextAction('checked_in', 'check_out'), {
    nextAction: 'check_out',
    allowedActions: ['break_start', 'check_out'],
    state: 'checked_in',
    requestedAction: 'check_out'
  });
  // Already checked in: a second "Kommen" tap must not be accepted.
  const repeat = determineTerminalNextAction('checked_in', 'check_in');
  assert.equal(repeat.nextAction, 'break_start');
  assert.equal(repeat.requestedAction, null);
  assert.equal(repeat.requestedRejected, true);
  // Already checked out: "Gehen" is rejected.
  const repeatOut = determineTerminalNextAction('checked_out', 'check_out');
  assert.equal(repeatOut.nextAction, 'check_in');
  assert.equal(repeatOut.requestedRejected, true);
});

test('booking rejects a requested action the server state does not allow', () => {
  const router = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  const booking = router.slice(router.indexOf('async function processTerminalEvent'), router.indexOf("router.post('/terminal/events/book'"));
  assert.match(booking, /validateRequestedAction\(body\)/);
  assert.match(booking, /determineTerminalNextAction\(previous\?\.state_after \|\| null, requestedAction\)/);
  assert.match(booking, /requested_action_not_allowed/);
  assert.match(booking, /MAX_EARLY_CHECKOUT_MINUTES/);
  assert.match(booking, /checkout_too_early/);
  assert.match(booking, /isDuplicateTap\(previous, eventType, body\?\.clientTime\)/);
  assert.match(booking, /duplicate_scan/);
  // Die Unbekannt-/Fehlprüfung liegt in der gemeinsamen Validierung;
  // test/p1-offline-booking.test.js prüft deren Code und Fehlercode.
  assert.match(router, /function validateRequestedAction\(body\)/);
  assert.match(router, /invalid_requested_action/);
});

test('the pause button requests break start or end depending on the server state', () => {
  // Server state decides which break event is valid; the button only asks for it.
  assert.deepEqual(determineTerminalNextAction('checked_in', 'break'), {
    nextAction: 'break_start',
    allowedActions: ['break_start', 'check_out'],
    state: 'checked_in',
    requestedAction: 'break_start'
  });
  assert.deepEqual(determineTerminalNextAction('on_break', 'break'), {
    nextAction: 'break_end',
    allowedActions: ['break_end', 'check_out'],
    state: 'on_break',
    requestedAction: 'break_end'
  });
  // Pause while not checked in is rejected.
  const rejected = determineTerminalNextAction('checked_out', 'break');
  assert.equal(rejected.requestedRejected, true);
  assert.equal(rejected.requestedAction, null);
});

test('a repeated tap within the debounce window is not booked twice', () => {
  assert.equal(
    isDuplicateTap({ event_type: 'check_in', effective_time: '2026-12-19T08:00:00Z' }, 'check_in', '2026-12-19T08:00:04Z'),
    true
  );
  assert.equal(
    isDuplicateTap({ event_type: 'check_out', effective_time: '2026-12-19T08:00:00Z' }, 'check_out', '2026-12-19T08:00:11Z'),
    false
  );
  // A different event type is never a duplicate, and the same type after
  // the window is a genuine new booking.
  assert.equal(
    isDuplicateTap({ event_type: 'check_in', effective_time: '2026-12-19T08:00:00Z' }, 'check_out', '2026-12-19T08:00:02Z'),
    false
  );
  assert.equal(isDuplicateTap(null, 'check_in', '2026-12-19T08:00:00Z'), false);
});

test('time-tracking fingerprint is stable and payload-sensitive', () => {
  const payload = {
    operationId: 'op-1',
    sequenceNo: 4,
    deviceId: 'dev-1',
    tagId: 'tag-1',
    eventType: 'check_in',
    clientTime: '2026-12-08T06:00:00.000Z'
  };
  const changed = { ...payload, eventType: 'check_out' };
  assert.equal(fingerprint(payload), fingerprint({ ...payload }));
  assert.notEqual(fingerprint(payload), fingerprint(changed));
});

test('time-tracking shift matcher handles normal and overnight shifts', () => {
  const normal = { date: '2026-12-08', start_time: '06:00:00', end_time: '14:00:00' };
  assert.equal(shiftContainsTime(normal, { day: '2026-12-08', minute: 6 * 60 }), true);
  assert.equal(shiftContainsTime(normal, { day: '2026-12-08', minute: 14 * 60 }), true);
  assert.equal(shiftContainsTime(normal, { day: '2026-12-08', minute: 14 * 60 + 1 }), false);

  const overnight = { date: '2026-12-08', start_time: '22:00:00', end_time: '06:00:00' };
  assert.equal(shiftContainsTime(overnight, { day: '2026-12-08', minute: 23 * 60 }), true);
  assert.equal(shiftContainsTime(overnight, { day: '2026-12-09', minute: 5 * 60 }), true);
  assert.equal(shiftContainsTime(overnight, { day: '2026-12-09', minute: 7 * 60 }), false);
});

test('device registration secret is encrypted and can be decrypted', () => {
  const secret = 'android-registration-secret';
  const encrypted = encryptSecret(secret, 'settings-secret-for-test-only');
  assert.notEqual(encrypted, secret);
  assert.equal(decryptSecret(encrypted, 'settings-secret-for-test-only'), secret);
  assert.equal(decryptSecret(encrypted, 'wrong-secret'), null);
});

test('time-tracking summary calculates break, worked, planned and balance minutes', () => {
  const events = [
    { employee_id: 'e1', site_id: 's2', event_type: 'check_in', effective_time: '2026-12-08T06:00:00.000Z', server_time: '2026-12-08T06:00:00.000Z', state_after: 'checked_in' },
    { employee_id: 'e1', site_id: 's2', event_type: 'break_start', effective_time: '2026-12-08T10:00:00.000Z', server_time: '2026-12-08T10:00:00.000Z', state_after: 'on_break' },
    { employee_id: 'e1', site_id: 's2', event_type: 'break_end', effective_time: '2026-12-08T10:30:00.000Z', server_time: '2026-12-08T10:30:00.000Z', state_after: 'checked_in' },
    { employee_id: 'e1', site_id: 's2', event_type: 'check_out', effective_time: '2026-12-08T14:00:00.000Z', server_time: '2026-12-08T14:00:00.000Z', state_after: 'checked_out' }
  ];
  const shifts = [{ employeeId: 'e1', date: '2026-12-08', start: '06:00', end: '14:00' }];
  const summary = summarizeEvents(events, shifts)[0];
  assert.equal(summary.breakMinutes, 30);
  assert.equal(summary.workedMinutes, 450);
  assert.equal(summary.plannedMinutes, 480);
  assert.equal(summary.balanceMinutes, -30);
  assert.equal(summary.status, 'closed');
  // The presence row keeps the object(s) the employee was booked at.
  assert.deepEqual(summary.siteIds, ['s2']);
  assert.equal(timeRangeMinutes('22:00', '06:00'), 480);
});

test('time-tracking migration is additive and defines core tables', () => {
  const migrationPath = path.join(__dirname, '..', 'db', 'migrations', '003_time_tracking_core.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.doesNotMatch(sql, /\b(DROP TABLE|DROP COLUMN|TRUNCATE|DELETE\s+FROM)\b/i);
  for (const table of [
    'time_tracking_devices',
    'time_tracking_tags',
    'time_tracking_tag_challenges',
    'time_tracking_events',
    'time_tracking_event_corrections',
    'time_tracking_sync_receipts'
  ]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`, 'i'));
  }
});

test('time-account migration is additive and defines account tables', () => {
  const migrationPath = path.join(__dirname, '..', 'db', 'migrations', '004_time_tracking_accounts.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.doesNotMatch(sql, /\b(DROP TABLE|DROP COLUMN|TRUNCATE|DELETE\s+FROM)\b/i);
  assert.doesNotMatch(sql, /\bNOT\s+NOT\b/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS effective_time TIMESTAMPTZ/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS time_tracking_time_accounts/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS time_tracking_time_account_entries/i);
});

test('terminal migration is additive and extends device and receipt states', () => {
  const migrationPath = path.join(__dirname, '..', 'db', 'migrations', '005_time_tracking_terminal.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.doesNotMatch(sql, /\b(DROP TABLE|DROP COLUMN|TRUNCATE|DELETE\s+FROM)\b/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS activation_status TEXT/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS server_status TEXT/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS employee_id TEXT/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS time_tracking_device_events/i);
});

test('employee event API requires a registered device token and cannot use browser-only manual state', () => {
  const routerPath = path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js');
  const source = fs.readFileSync(routerPath, 'utf8');
  assert.match(source, /device_token_required/);
  assert.match(source, /Gerätefreischaltung erforderlich/);
  assert.doesNotMatch(source, /state_after\s*=\s*req\.body/i);
});

test('terminal API derives employee and object from server bindings', () => {
  const routerPath = path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js');
  const source = fs.readFileSync(routerPath, 'utf8');
  assert.match(source, /\/terminal\/status/);
  assert.match(source, /\/terminal\/resolve/);
  assert.match(source, /tag\.employee_id/);
  assert.match(source, /device\.site_id/);
});

test('Android terminal UI contains no personal login fields', () => {
  const mainActivityPath = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking', 'MainActivity.kt');
  const layoutPath = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'res', 'layout', 'activity_main.xml');
  const main = fs.readFileSync(mainActivityPath, 'utf8');
  const layout = fs.readFileSync(layoutPath, 'utf8');
  assert.doesNotMatch(main, /\b(login|password|totp|email)\b/i);
  assert.doesNotMatch(layout, /TOTP|Passwort|E-Mail/i);
  assert.match(layout, /NFC-Ausweis anhalten/);
  assert.match(layout, /deviceIdText/);
  assert.doesNotMatch(layout, /deviceToken|android:id="@\+id\/deviceId"/);
  assert.match(layout, /Android Keystore/);
  assert.match(main, /registerDevice\(\)/);
  assert.match(main, /Freischaltung durch die Verwaltung erforderlich/);
});

test('central device management exposes real status and actions', () => {
  const routerPath = path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js');
  const uiPath = path.join(__dirname, '..', 'public', 'main-app.js');
  const router = fs.readFileSync(routerPath, 'utf8');
  const ui = fs.readFileSync(uiPath, 'utf8');
  assert.match(router, /connection_status/);
  assert.match(router, /last_sync_at/);
  assert.match(router, /\/devices\/:id\/action/);
  assert.match(router, /\/devices\/enrollment\/challenge/);
  assert.match(router, /\/terminal\/auth\/challenge/);
  assert.match(router, /\/terminal\/device\/info/);
  assert.match(router, /invalid_device_status_transition/);
  assert.match(router, /time_tracking_device_events/);
  assert.match(ui, /Freigeben & Objekt/);
  assert.match(ui, /Sperren/);
  assert.match(ui, /Widerrufen/);
  assert.match(ui, /Objekt ändern/);
  assert.match(ui, /Details/);
  assert.match(ui, /Verlauf/);
});
