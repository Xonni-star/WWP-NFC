'use strict';

// Zeitkorrektur: Vorgesetzte (Objektleitung, Verwaltung) müssen eine Korrektur
// beantragen können – nicht nur der Mitarbeiter selbst. Sonst kann eine
// vergessene Ausbuchung nur von der betroffenen Person selbst gemeldet werden.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('der Zeitkorrektur-Knopf ist nicht auf die Mitarbeiterrolle beschränkt', () => {
  assert.doesNotMatch(source, /const ownActions=isEmployee\(\)\?/);
  const marker = source.match(/const canRequestCorrection=([^;]+);/);
  assert.ok(marker, 'canRequestCorrection fehlt');
  for (const role of ['management', 'admin', 'dispatcher', 'site_lead']) {
    assert.ok(marker[1].includes(role), `${role} darf keine Korrektur beantragen`);
  }
});

test('die Entscheidung über Korrekturen bleibt einer berechtigten Rolle vorbehalten', () => {
  // Freigeben/Ablehnen erscheint nur für Berechtigte; der Server prüft es zusätzlich.
  assert.match(source, /c\.status==='pending'&&staff&&\['management','admin','dispatcher','site_lead'\]\.includes\(currentRole\(\)\)/);
});
