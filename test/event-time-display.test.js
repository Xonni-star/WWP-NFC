'use strict';

// Anzeige von Buchungszeiten: Eine Nachbuchung (z. B. gestern vergessenes
// Ausbuchen, heute nachgetragen) muss mit der GEBUCHTEN Zeit erscheinen, nicht
// mit der Aufnahmezeit – sonst wirkt sie wie eine Buchung von heute.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('Ereignislisten zeigen effective_time mit Rückfall auf server_time', () => {
  const helper = source.match(/const fmtEventChangeTime=([^;]+);/);
  assert.ok(helper, 'Hilfsfunktion fmtEventChangeTime fehlt');
  assert.match(helper[1], /effective_time/);
  assert.match(helper[1], /server_time/);
});

test('keine Ereignisliste formatiert noch direkt server_time', () => {
  // Diese Muster sind genau die Stellen, an denen eine Buchung bisher mit der
  // Aufnahmezeit angezeigt wurde (Nachbuchung, Korrektur, Gerätedetails).
  assert.doesNotMatch(source, /fmtChangeTime\((ev|e)\.server_time\)/);
});
