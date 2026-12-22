'use strict';

// Krankheitstage je Mitarbeiter und Jahr – angezeigt in der Mitarbeiterkartei.
//
// Beispiel der Ausgabe in der Kartei:
//   Krankheitstage
//   2026 = 40 Tage
//   2027 = 3 Tage
//
// Gezählt werden nur Abwesenheiten vom Typ "Krank", jeder Tag genau einmal,
// gruppiert nach dem Jahr des Abwesenheitsdatums, neuestes Jahr zuerst.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('die Mitarbeiterkartei zeigt die Krankheitstage des Mitarbeiters', () => {
  assert.match(source, /employeeSicknessSummary\(emp\.id\)/);
  assert.match(source, /function employeeSicknessSummary\(/);
});

test('nur Krankheitstage werden gezählt', () => {
  const start = source.indexOf('function sicknessByEmployeeAndYear');
  const code = source.slice(start, start + 700);
  assert.match(code, /\/krank\/i\.test\(a\.type/);
});

test('die Tage werden nach Jahr gruppiert und als "Jahr = N Tage" angezeigt', () => {
  assert.match(source, /\$\{year\} = \$\{count\} Tag/);
  assert.match(source, /sort\(\(a, b\) => b\[0\]\.localeCompare\(a\[0\]\)\)/);
});

test('ohne Einträge erscheint ein Hinweis', () => {
  assert.match(source, /Krankheitstage: keine eingetragen\./);
});

test('die Auswertung steht nicht mehr in den Berichten', () => {
  assert.doesNotMatch(source, /<h3>Krankheitstage<\/h3>/);
});
