'use strict';

// Qualifikationen pflegen.
//
// Der Katalog war fest im Programm hinterlegt. Jetzt kommt er aus den
// Firmeneinstellungen (state.company.qualifications) und kann in der
// Mitarbeiterkartei bzw. den Einstellungen erweitert und gekürzt werden.
// Die eingebaute Liste bleibt der Anfangswert, solange nichts gepflegt ist.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('der Katalog kommt aus den Einstellungen, mit eingebautem Anfangswert', () => {
  assert.match(source, /const DEFAULT_QUALIFICATIONS=/);
  assert.match(source, /const QUALIFICATIONS=\(\)=>\{const list=state\.company\?\.qualifications/);
});

test('in der Mitarbeiterkartei lassen sich Qualifikationen anlegen', () => {
  assert.match(source, /data-action=\\"new-qualification\\"/);
  const start = source.indexOf("case'new-qualification'");
  assert.ok(start > 0, 'Aktion fehlt');
  const code = source.slice(start, start + 900);
  assert.match(code, /state\.company=\{\.\.\.\(state\.company\|\|\{\}\),qualifications:/);
  // Die offene Kartei wird neu aufgebaut, damit die Auswahl sofort aktuell ist.
  assert.match(code, /employeeForm\(openEmp\)/);
});

test('in den Einstellungen lassen sich Qualifikationen entfernen', () => {
  assert.match(source, /data-action=\\"remove-qualification\\"/);
  assert.match(source, /case'remove-qualification'/);
});

test('der Qualifikations-Picker nutzt den pflegbaren Katalog', () => {
  assert.match(source, /\$\{QUALIFICATIONS\(\)\.map\(q=>/);
});
