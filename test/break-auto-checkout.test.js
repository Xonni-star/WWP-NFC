'use strict';

// Automatisches Ausbuchen nach zu langer Pause.
//
// Vom Betreiber gewünscht: Ist eine Pause länger als die eingestellte Zeit
// (Standard 30 Minuten), gilt der Mitarbeiter als ausgebucht. 0 schaltet die
// Funktion ab. Der Server entscheidet anhand servergestempelter Zeiten.

const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldAutoCheckOut } = require('../server/time-tracking/break-reminder');

test('nach Ablauf der Pausenzeit wird ausgebucht', () => {
  assert.equal(shouldAutoCheckOut('on_break', '2026-12-22T05:00:00Z', '2026-12-22T05:30:00Z', 30), true);
  assert.equal(shouldAutoCheckOut('on_break', '2026-12-22T05:00:00Z', '2026-12-22T05:45:00Z', 30), true);
});

test('vor Ablauf wird nicht ausgebucht', () => {
  assert.equal(shouldAutoCheckOut('on_break', '2026-12-22T05:00:00Z', '2026-12-22T05:29:00Z', 30), false);
});

test('0 oder leer schaltet die Funktion ab', () => {
  assert.equal(shouldAutoCheckOut('on_break', '2026-12-22T05:00:00Z', '2026-12-22T08:00:00Z', 0), false);
  assert.equal(shouldAutoCheckOut('on_break', '2026-12-22T05:00:00Z', '2026-12-22T08:00:00Z', null), false);
});

test('nur eine laufende Pause wird automatisch beendet', () => {
  // Bereits ausgebucht oder eingebucht: nichts tun.
  assert.equal(shouldAutoCheckOut('checked_out', '2026-12-22T05:00:00Z', '2026-12-22T06:00:00Z', 30), false);
  assert.equal(shouldAutoCheckOut('checked_in', '2026-12-22T05:00:00Z', '2026-12-22T06:00:00Z', 30), false);
  assert.equal(shouldAutoCheckOut('on_break', null, '2026-12-22T06:00:00Z', 30), false);
});

test('ungültige Zeitwerte führen nicht zu einer Ausbuchung', () => {
  assert.equal(shouldAutoCheckOut('on_break', 'kein-datum', '2026-12-22T06:00:00Z', 30), false);
});
