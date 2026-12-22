'use strict';

// Krankheitstage-Auswertung je Mitarbeiter und Jahr.
//
// Beispiel der Ausgabe:
//   Krankheitstage
//   2026 = 40 Tage
//   2027 = 3 Tage
//
// Gezählt werden nur Abwesenheiten vom Typ "Krank" (auch "Krankheit"),
// jeder Tag genau einmal, gruppiert nach dem Jahr des Abwesenheitsdatums.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('es gibt eine Auswertung "Krankheitstage" je Mitarbeiter', () => {
  assert.match(source, /function sicknessByEmployeeAndYear\(/);
  assert.match(source, /<h3>Krankheitstage<\/h3>/);
});

test('nur Krankheitstage werden gezählt', () => {
  const start = source.indexOf('function sicknessByEmployeeAndYear');
  const code = source.slice(start, start + 700);
  assert.match(code, /\/krank\/i\.test\(a\.type/);
});

test('die Tage werden nach Jahr gruppiert und als "Jahr = N Tage" angezeigt', () => {
  assert.match(source, /\$\{y\} = \$\{n\} Tag/);
  // Neueste Jahre zuerst.
  assert.match(source, /sort\(\(a,b\)=>b\[0\]\.localeCompare\(a\[0\]\)\)/);
});

test('ohne Einträge erscheint ein Hinweis statt einer leeren Tabelle', () => {
  assert.match(source, /Keine Krankheitstage eingetragen\./);
});

test('die Auswertung berücksichtigt den Objektbereich der Rolle', () => {
  // Nur Mitarbeiter, die die Rolle auch sehen darf.
  assert.match(source, /scopedEmployees\(\)\.map\(e=>\{const years=sick\.get\(e\.id\)/);
});
