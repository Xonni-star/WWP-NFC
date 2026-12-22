'use strict';

// Alle Buchungswege müssen denselben Zustandsübergang kennen.
//
// checked_out ist kein Endzustand: an einem neuen Schichttag beginnt der
// Dienst wieder mit Kommen. Die Regel gilt am Terminal, beim Nachbuchen und
// bei der Web-Buchung – sonst scheitert ein Weg, während ein anderer
// funktioniert (genau das war der Fehler).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const router = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');

test('jede Zustandsprüfung übergibt den Tageswechsel-Kontext', () => {
  const calls = router.match(/isValidTransition\(previous\?\.state_after \|\| null, eventType[^)]*\)/g) || [];
  assert.ok(calls.length >= 3, `erwartet mindestens 3 Aufrufe, gefunden ${calls.length}`);
  for (const call of calls) {
    assert.match(call, /newShiftDay/, `Aufruf ohne Tageswechsel-Kontext: ${call}`);
  }
});

test('der Tageswechsel wird from gebuchten Zeitpunkt berechnet', () => {
  assert.match(router, /function startsNewShiftDay\(/);
  // Beim Nachbuchen und in der Web-Buchung zählt die gebuchte Zeit.
  assert.match(router, /startsNewShiftDay\(previous\?\.effective_time, eventTime\.iso\)/);
  assert.match(router, /startsNewShiftDay\(previous\?\.effective_time, body\?\.clientTime\)/);
});
