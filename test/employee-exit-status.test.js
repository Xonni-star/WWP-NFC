'use strict';

// Mitarbeiterkartei: Ausscheiden eintragen.
//
// Ein ausgeschiedener Mitarbeiter soll nicht mehr in der Planung auftauchen
// (Dienst-Auswahl, Stammdienste, Monatsmatrix), aber in der Kartei und in den
// Auswertungen weiter erhalten bleiben – Personalakten und Stundenzettel
// dürfen nicht verschwinden.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('die Kartei bietet den Status "Ausgeschieden" und ein Austrittsdatum', () => {
  assert.match(source, /<option \$\{emp\.status==='Ausgeschieden'\?'selected':''\}>Ausgeschieden<\/option>/);
  assert.match(source, /formField\('Austrittsdatum \(bei Ausscheiden\)','exitDate'/);
});

test('es gibt eine zentrale Regel für planbare Mitarbeiter', () => {
  const rule = source.match(/const isPlanable=([^;]+);/);
  assert.ok(rule, 'isPlanable fehlt');
  assert.match(rule[1], /Ausgeschieden/);
  assert.match(rule[1], /Archiviert/);
});

test('die Dienst-Auswahl der Planung enthält keine Ausgeschiedenen', () => {
  const start = source.indexOf('const shiftEmployeeOptions=');
  const code = source.slice(start, start + 500);
  assert.match(code, /isPlanable\(e\)/);
});

test('die Stammdienst-Übernahme überspringt Ausgeschiedene', () => {
  assert.match(source, /\.filter\(isPlanable\)/);
});

test('die Monatsmatrix blendet Ausgeschiedene aus', () => {
  const start = source.indexOf('const people=state.employees.filter');
  const code = source.slice(start, start + 220);
  assert.match(code, /isPlanable\(e\)/);
});
