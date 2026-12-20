'use strict';

// Pausen-Erinnerung: Nach 30 Minuten offener Pause muss gewarnt werden.

const test = require('node:test');
const assert = require('node:assert/strict');
const { breakReminder, BREAK_REMINDER_MINUTES } = require('../server/time-tracking/break-reminder');

test('ohne offene Pause gibt es keine Erinnerung', () => {
  const info = breakReminder(null, null, '2026-12-20T10:00:00Z');
  assert.equal(info.onBreak, false);
  assert.equal(info.overdue, false);
});

test('Pause unter 30 Minuten ist noch nicht überfällig', () => {
  const info = breakReminder('on_break', '2026-12-20T10:00:00Z', '2026-12-20T10:29:00Z');
  assert.deepEqual(
    { onBreak: info.onBreak, minutes: info.minutes, overdue: info.overdue },
    { onBreak: true, minutes: 29, overdue: false }
  );
});

test('genau 30 Minuten erreicht die Erinnerungsgrenze', () => {
  const info = breakReminder('on_break', '2026-12-20T10:00:00Z', '2026-12-20T10:30:00Z');
  assert.equal(info.minutes, BREAK_REMINDER_MINUTES);
  assert.equal(info.overdue, true);
});

test('deutlich überzogene Pause bleibt überfällig gemeldet', () => {
  const info = breakReminder('on_break', '2026-12-20T10:00:00Z', '2026-12-20T11:05:00Z');
  assert.equal(info.minutes, 65);
  assert.equal(info.overdue, true);
});

test('beendete Pause (Zustand gewechselt) mahnt nicht mehr', () => {
  const info = breakReminder('checked_in', '2026-12-20T10:00:00Z', '2026-12-20T11:00:00Z');
  assert.equal(info.onBreak, false);
  assert.equal(info.overdue, false);
});

test('ungültige Zeitstempel führen nicht zu einer falschen Warnung', () => {
  const info = breakReminder('on_break', 'kein-datum', '2026-12-20T11:00:00Z');
  assert.equal(info.overdue, false);
});

test('sehr lange offene Pause gilt als vergessen und mahnt nicht endlos', () => {
  // 9 Stunden offene Pause: kein laufender Vorgang mehr, sondern ein
  // vergessener Abschluss – das Terminal soll nicht dauerhaft alarmieren.
  const info = breakReminder('on_break', '2026-12-20T00:00:00Z', '2026-12-20T09:00:00Z');
  assert.equal(info.overdue, false);
  assert.equal(info.stale, true);
});
