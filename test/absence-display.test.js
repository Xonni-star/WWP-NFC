'use strict';

// Abwesenheiten in der Monatsübersicht.
//
// Bisher wurden Urlaub und Krankheit unterschieden, ein genehmigter Frei- oder
// Wunschfrei-Tag erschien aber als "U" oder gar nicht - dadurch war nicht
// erkennbar, wer an einem Tag frei hat.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('Frei-Tage werden in der Monatsübersicht als F angezeigt', () => {
  // Persönliche Monatsansicht und große Matrix.
  const matches = source.match(/\/frei\/i\.test\(/g) || [];
  assert.ok(matches.length >= 2, `erwartet mindestens 2 Stellen, gefunden ${matches.length}`);
});

test('Krank und Wunschfrei bleiben unterscheidbar', () => {
  assert.match(source, /\/krank\/i\.test\([^)]*\)\?\'K\':/);
  assert.match(source, /\/wunsch\/i\.test\(/);
});
