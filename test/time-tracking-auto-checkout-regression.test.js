'use strict';

// Regressionstests für zwei Serverfixes aus dem 2026-12-30:
// 1) Auto-Checkout nach langer Pause: device_id darf nicht das eventuelle
//    Null-Feld des letzten Ereignisses verwenden (NOT NULL-Fehler).
// 2) Pause-Erinnerung: maßgeblich ist der letzte Zustand des aktuellen
//    Mitarbeiters des Terminals, nicht eine beliebige Person am Standort.
//
// Die Logik inline im Router; diese Prüfung hält die betroffenen Stellen
// gegen eine Rücknahme der Fixes fest. Verhaltensprüfungen liegen in
// test/break-auto-checkout.test.js und den Time-Tracking-Integrationstests.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const routerPath = path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js');
const source = fs.readFileSync(routerPath, 'utf8');

function autoCheckoutBlock() {
  const start = source.indexOf('Automatisches Ausbuchen nach zu langer Pause');
  assert.notEqual(start, -1, 'Auto-Checkout-Block nicht gefunden');
  const end = source.indexOf('autoCheckedOutAt = at;', start);
  assert.notEqual(end, -1, 'Auto-Checkout-Insert nicht gefunden');
  return source.slice(start, end + 'autoCheckedOutAt = at;'.length);
}

function openBreakBlock() {
  const start = source.indexOf('Pausen-Erinnerung:');
  assert.notEqual(start, -1, 'Pausen-Erinnerung nicht gefunden');
  const end = source.indexOf('let breakInfo', start);
  assert.notEqual(end, -1, 'breakInfo nicht gefunden');
  return source.slice(start, end);
}

test('Auto-Checkout: device_id kommt vom anfragenden Terminal, nicht vom Null-Feld', () => {
  const block = autoCheckoutBlock();

  // Der alte Insert übernomm latestForEmployee.device_id; konnte null sein
  // und resulting in "null value in column device_id ... violates not-null".
  assert.doesNotMatch(block, /latestForEmployee\.device_id/);

  // Der Insert verwendet die ID des Terminals, dessen Statusabfrage ihn auslöste.
  assert.match(block, /device\.id, latestForEmployee\.tag_id/);
  assert.match(block, /'auto_break_limit'/);
});

test('Pause-Erinnerung: nur der aktuelle Mitarbeiter des Terminals', () => {
  const block = openBreakBlock();

  // Der alte Standortquery war nicht mitarbeiterbezogen und mahnte fälschlich
  // Pausen anderer Mitarbeiter am Standort an.
  assert.match(block, /WITH current_employee/);
  assert.match(block, /employee_id=\(SELECT employee_id FROM current_employee\)/);
  assert.match(block, /WHERE site_id=\$2/);
  assert.match(block, /\[device\.id, device\.site_id\]/);
});