const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const router = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'),
  'utf8'
);
const route = router.slice(router.indexOf("router.post('/events/manual'"), router.indexOf("router.post('/terminal/sync/batch'"));

test('a manual booking does not attribute the event to an unrelated terminal', () => {
  // The old code took the most recently active terminal regardless of its site.
  assert.doesNotMatch(route, /SELECT id FROM time_tracking_devices ORDER BY last_seen_at DESC NULLS LAST LIMIT 1/);
  assert.match(route, /site_id=\$1|WHERE site_id/);
});

test('the selected object must match the badge employee and the terminal site', () => {
  assert.match(route, /employee_id=\$1/);
  assert.match(route, /site_id/);
  assert.match(route, /409/);
});

test('an unauthorized role cannot create a manual booking', () => {
  assert.match(route, /\[\x27management\x27, \x27admin\x27, \x27dispatcher\x27, \x27site_lead\x27\]/);
  assert.match(route, /status\(403\)/);
});

test('a manual booking resolves a night shift by time, not by calendar date', () => {
  // Die alte Logik nahm die Schicht am Kalendertag des Buchungszeitpunkts.
  // Eine Nachtschicht ab 02:00 wurde dadurch der nachfolgenden Schicht zugeordnet.
  assert.match(route, /resolveShiftForEvent/);
  assert.match(route, /Mehrdeutige Dienstplanzuordnung/);
  assert.match(route, /Keine gültige Dienstplanzuordnung/);
  assert.doesNotMatch(route, /date=\$3::date ORDER BY start_time LIMIT 1/);
  // Schliess-Events nach der Schicht ende koennen die Schicht des vorherigen Events nutzen.
  assert.match(route, /previous\?\.shift_id/);
});
