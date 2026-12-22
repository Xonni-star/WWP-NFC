'use strict';

// Klare Rückmeldung, wenn eine Buchungsart nicht zum Zustand passt.
//
// Beispiel: Der Mitarbeiter ist schon eingebucht und drückt "Kommen".
// Früher kam nur eine Ablehnung mit dem Vorschlag "Pause beginnen", was so
// aussah, als würde eine Pause gebucht. Jetzt steht dort, was möglich ist.

const test = require('node:test');
const assert = require('node:assert/strict');
const { determineTerminalNextAction } = require('../server/time-tracking/time-tracking-router');

function message(state, requested) {
  const action = determineTerminalNextAction(state, requested);
  if (!action.requestedRejected) return null;
  const possible = action.allowedActions
    .map((a) => ({ check_in: 'Kommen', break_start: 'Pause beginnen', break_end: 'Pause beenden', check_out: 'Gehen' }[a] || a))
    .join(' oder ');
  const reason = requested === 'check_in'
    ? (state === 'on_break' ? 'Sie sind in der Pause' : 'Sie sind bereits eingebucht')
    : 'Sie sind nicht eingebucht';
  return `${reason} – möglich ist: ${possible}.`;
}

test('schon eingebucht: nennt Pause und Gehen als Möglichkeiten', () => {
  assert.equal(message('checked_in', 'check_in'),
    'Sie sind bereits eingebucht – möglich ist: Pause beginnen oder Gehen.');
});

test('in der Pause: nennt Pause beenden und Gehen', () => {
  assert.equal(message('on_break', 'check_in'),
    'Sie sind in der Pause – möglich ist: Pause beenden oder Gehen.');
});

test('nicht eingebucht: nennt Kommen', () => {
  assert.equal(message('checked_out', 'break'), 'Sie sind nicht eingebucht – möglich ist: Kommen.');
  assert.equal(message('checked_out', 'check_out'), 'Sie sind nicht eingebucht – möglich ist: Kommen.');
});

test('gültige Buchungen werden weiterhin nicht abgelehnt', () => {
  assert.equal(message('checked_in', 'break'), null);
  assert.equal(message('checked_in', 'check_out'), null);
  assert.equal(message(null, 'check_in'), null);
});
