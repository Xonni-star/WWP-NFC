'use strict';

// Einbuchen bis zu 30 Minuten vor Schichtbeginn.
//
// Bisher akzeptierte der Server ein Kommen erst, wenn die Schicht schon lief.
// Jetzt ist ein Einbuchen bis 30 Minuten vorher möglich - aber nicht früher.

const test = require('node:test');
const assert = require('node:assert/strict');
const { CHECK_IN_LEAD_MINUTES, minutesBeforeShiftStart, isEarlyCheckInAllowed, shiftStartIso }
  = require('../server/time-tracking/shift-window');

test('die Vorlaufzeit beträgt 30 Minuten', () => {
  assert.equal(CHECK_IN_LEAD_MINUTES, 30);
});

test('Einbuchen 30, 10 und 0 Minuten vor Schichtbeginn ist erlaubt', () => {
  const start = '2026-12-22T06:00:00+01:00';
  for (const minutes of [30, 10, 0]) {
    const ref = new Date(Date.parse(start) - minutes * 60000).toISOString();
    const diff = minutesBeforeShiftStart(start, ref);
    assert.equal(diff, minutes);
    assert.equal(isEarlyCheckInAllowed(diff), true, `${minutes} Minuten vorher muss erlaubt sein`);
  }
});

test('Einbuchen 31 oder 90 Minuten vorher und mitten in der Schicht', () => {
  const start = '2026-12-22T06:00:00+01:00';
  const tooEarly = new Date(Date.parse(start) - 31 * 60000).toISOString();
  assert.equal(isEarlyCheckInAllowed(minutesBeforeShiftStart(start, tooEarly)), false);
  const muchEarlier = new Date(Date.parse(start) - 90 * 60000).toISOString();
  assert.equal(isEarlyCheckInAllowed(minutesBeforeShiftStart(start, muchEarlier)), false);
  // Während der Schicht (Schichtbeginn liegt in der Vergangenheit) ist es erlaubt.
  const during = new Date(Date.parse(start) + 60 * 60000).toISOString();
  assert.equal(isEarlyCheckInAllowed(minutesBeforeShiftStart(start, during)), true);
});

test('der Schichtbeginn wird in der Firmenzeitzone berechnet (Winter und Sommer)', () => {
  // 06:00 Berliner Zeit im Winter ist 05:00 UTC, im Sommer 04:00 UTC.
  assert.equal(shiftStartIso('2026-12-22', '06:00:00'), '2026-12-22T05:00:00.000Z');
  assert.equal(shiftStartIso('2026-06-15', '06:00:00'), '2026-06-15T04:00:00.000Z');
});

test('ungültige Werte ergeben keine falsche Erlaubnis', () => {
  assert.equal(isEarlyCheckInAllowed(minutesBeforeShiftStart('kein-datum', new Date().toISOString())), false);
  assert.equal(shiftStartIso('2026-12-22', 'keine-zeit'), null);
});
