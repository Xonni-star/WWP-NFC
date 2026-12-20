'use strict';

// Mitarbeiterkartei: Buchungen direkt korrigieren.
//
// Die Korrektur muss über den Korrekturweg des Servers laufen (Zeit + Pflicht-
// Grund, Protokoll im Audit-Log), damit Auswertung und Stundenzettel die neue
// Zeit übernehmen. Ein direktes Überschreiben der Datenbank wäre nicht
// nachvollziehbar.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('die Mitarbeiterkartei enthält die Buchungen des Mitarbeiters', () => {
  assert.match(source, /employeeEventRows\(emp\.id\)/);
  assert.match(source, /function employeeEventRows\(/);
});

test('Korrekturen verlangen eine Zeit und einen Grund', () => {
  const caseStart = source.indexOf("case'save-event-correction'");
  assert.ok(caseStart > 0, 'Aktion save-event-correction fehlt');
  const caseCode = source.slice(caseStart, caseStart + 1800);
  assert.match(caseCode, /requestedTime/);
  assert.match(caseCode, /reason/);
  assert.match(caseCode, /toast\('Bitte einen Grund/);
});

test('die Korrektur läuft über den Serverweg, nicht über direktes Schreiben', () => {
  const caseStart = source.indexOf("case'save-event-correction'");
  const caseCode = source.slice(caseStart, caseStart + 1800);
  assert.match(caseCode, /\/api\/time-tracking\/corrections'/);
  assert.match(caseCode, /\/decision/);
  assert.match(caseCode, /decision:'approved'/);
});

test('die Bearbeitungszeiten verwenden die gebuchte Zeit', () => {
  assert.match(source, /function correctionTimeValue\(event\)/);
  assert.match(source, /event\.effective_time\|\|event\.server_time/);
});
