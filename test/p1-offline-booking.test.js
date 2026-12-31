const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  validateRequestedAction,
  determineTerminalNextAction
} = require('../server/time-tracking/time-tracking-router');

const routerSource = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'),
  'utf8'
);

// P1-02: Der Server darf eine Buchung nicht ohne ausdrückliche Aktion
// verarbeiten und darf aus dem aktuellen Zustand nicht still eine andere
// Aktion ableiten. Diese Prüfung ist derselbe Code-Pfad, den
// processTerminalEvent für /terminal/events/book und /terminal/sync/batch nutzt.

test('fehlende requestedAction wird abgewiesen, nicht still ersetzt', () => {
  const result = validateRequestedAction({ operationId: 'op-1' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'requested_action_required');
  assert.match(result.error, /ausdrückliche Buchungsaktion/i);
});

test('unbekannte requestedAction wird abgewiesen', () => {
  const result = validateRequestedAction({ requestedAction: 'pause' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'invalid_requested_action');
});

test('alle unterstützten Aktionen werden akzeptiert und unverändert zurückgegeben', () => {
  for (const action of ['check_in', 'check_out', 'break', 'break_start', 'break_end']) {
    const result = validateRequestedAction({ requestedAction: action });
    assert.equal(result.ok, true, action);
    assert.equal(result.requestedAction, action);
  }
});

test('break bleibt als Sammelaktion und wird nach Serverzustand normalisiert', () => {
  const start = determineTerminalNextAction('checked_in', 'break');
  assert.equal(start.nextAction, 'break_start');
  assert.equal(start.requestedAction, 'break_start');

  const end = determineTerminalNextAction('on_break', 'break');
  assert.equal(end.nextAction, 'break_end');
  assert.equal(end.requestedAction, 'break_end');

  const rejected = determineTerminalNextAction('checked_out', 'break');
  assert.equal(rejected.requestedRejected, true);
  assert.equal(rejected.requestedAction, null);
});

test('eine unzulässige konkrete Aktion wird nicht durch den Servervorschlag ersetzt', () => {
  const rejected = determineTerminalNextAction('checked_in', 'check_in');
  assert.equal(rejected.requestedRejected, true);
  assert.equal(rejected.requestedAction, null);
  // Der Vorschlag bleibt sichtbar, wird aber nicht gebucht.
  assert.equal(rejected.nextAction, 'break_start');
});

test('beide Buchungsrouten prüfen die Aktion vor der Tag-/Schichtverarbeitung', () => {
  const processFn = routerSource.slice(
    routerSource.indexOf('async function processTerminalEvent'),
    routerSource.indexOf("router.post('/terminal/events/book'")
  );
  const bookRoute = routerSource.slice(
    routerSource.indexOf("router.post('/terminal/events/book'"),
    routerSource.indexOf("router.post('/terminal/sync/batch'")
  );
  const batchRoute = routerSource.slice(
    routerSource.indexOf("router.post('/terminal/sync/batch'"),
    routerSource.indexOf("router.post('/events/check-in'")
  );

  const check = processFn.indexOf('validateRequestedAction(body)');
  const tag = processFn.indexOf('terminalTagAndShift(client, body, device)');
  assert.ok(check > -1 && tag > -1 && check < tag,
    'processTerminalEvent: Aktion muss vor der Tag-/Schichtprüfung geprüft werden');

  for (const [name, route] of [['book', bookRoute], ['sync/batch', batchRoute]]) {
    assert.ok(route.includes('processTerminalEvent(client, body, req.deviceAuth)'), `${name} ruft processTerminalEvent`);
    const bodySpread = name === 'book' ? '...req.body' : '...operation';
    assert.ok(route.includes(bodySpread), `${name} sendet den Operation-Body mit`);
  }
});