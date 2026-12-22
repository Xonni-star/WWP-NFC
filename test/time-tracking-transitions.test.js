'use strict';

// Zustandsübergänge der Zeiterfassung.
//
// Nach einem abgeschlossenen Dienst (checked_out) ist ein erneutes Einbuchen
// am selben Dienst gesperrt (Schutz vor versehentlichem Doppel-Einbuchen).
// Beginnt jedoch ein neuer Schichttag, startet der Dienst wieder mit Kommen.

const test = require('node:test');
const assert = require('node:assert/strict');
const { isValidTransition } = require('../server/time-tracking/time-tracking-router');

test('erster Dienst: Kommen ist erlaubt', () => {
  assert.equal(isValidTransition(null, 'check_in'), true);
  assert.equal(isValidTransition(null, 'check_out'), false);
});

test('nach abgeschlossenem Dienst am selben Tag bleibt Kommen gesperrt', () => {
  assert.equal(isValidTransition('checked_out', 'check_in', { newShiftDay: false }), false);
  assert.equal(isValidTransition('checked_out', 'check_in'), false);
});

test('an einem neuen Schichttag ist Kommen nach dem Gehen wieder erlaubt', () => {
  assert.equal(isValidTransition('checked_out', 'check_in', { newShiftDay: true }), true);
  // Auch an einem neuen Tag gibt es keine Pause oder ein zweites Gehen ohne Einbuchen.
  assert.equal(isValidTransition('checked_out', 'break_start', { newShiftDay: true }), false);
  assert.equal(isValidTransition('checked_out', 'check_out', { newShiftDay: true }), false);
});

test('während des Dienstes bleibt die bisherige Reihenfolge', () => {
  assert.equal(isValidTransition('checked_in', 'break_start'), true);
  assert.equal(isValidTransition('checked_in', 'check_out'), true);
  assert.equal(isValidTransition('checked_in', 'check_in'), false);
  assert.equal(isValidTransition('on_break', 'break_end'), true);
  assert.equal(isValidTransition('on_break', 'check_out'), true);
  assert.equal(isValidTransition('on_break', 'check_in'), false);
});
