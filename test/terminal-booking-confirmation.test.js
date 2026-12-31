'use strict';

// Bestätigung vor der Buchung am Terminal.
//
// Ein versehentlicher Scan darf nichts buchen: Nach dem Ausweis-Scan zeigt das
// Terminal die Buchungsart und fragt ausdrücklich nach; erst „Ja, buchen“
// sendet die Buchung an den Server, „Abbrechen“ verwirft sie.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const activity = fs.readFileSync(
  path.join(repo, 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking', 'MainActivity.kt'),
  'utf8'
);
const layout = fs.readFileSync(
  path.join(repo, 'android', 'app', 'src', 'main', 'res', 'layout', 'activity_main.xml'),
  'utf8'
);

test('die Bestätigung steht vor dem Absenden der Buchung', () => {
  const handler = activity.slice(activity.indexOf('private fun handleTag'), activity.indexOf('private fun terminalActionLabel'));
  const ask = handler.indexOf('askConfirmation(');
  const submit = handler.indexOf('submitTerminalEvent');
  assert.ok(ask > 0, 'askConfirmation fehlt');
  assert.ok(submit > ask, 'die Bestätigung muss vor dem Absenden erfolgen');
  // Ohne Bestätigung wird nichts gebucht.
  assert.match(handler, /if \(!confirmed\) \{[\s\S]{0,1200}return@launch/);
});

test('Abbrechen bucht nichts und zeigt das an', () => {
  const handler = activity.slice(activity.indexOf('private fun handleTag'), activity.indexOf('private fun terminalActionLabel'));
  assert.match(handler, /Buchung abgebrochen – nichts wurde gebucht/);
});

test('die Bestätigung zeigt Buchungsart und Ausweis', () => {
  const start = activity.indexOf('private suspend fun askConfirmation');
  const end = activity.indexOf('private fun showTodayTimes', start);
  assert.ok(start > -1 && end > start, 'askConfirmation muss vor showTodayTimes liegen');
  const code = activity.slice(start, end);
  assert.match(code, /Buchung bestätigen:/);
  assert.match(code, /terminalActionLabel\(nextAction\)/);
  assert.match(code, /tagId\.takeLast\(6\)/);
  // Warten, bis der Mitarbeiter entschieden hat.
  assert.match(code, /suspendCancellableCoroutine/);
  assert.match(code, /yes\.setOnClickListener \{ finish\(true\) \}/);
  assert.match(code, /no\.setOnClickListener \{ finish\(false\) \}/);
  // Ein Activity-Abbruch darf die Sperre nicht offen lassen.
  assert.match(code, /continuation\.invokeOnCancellation \{ finish\(false\) \}/);
});

test('das Layout enthält den Bestätigungsbereich mit beiden Knöpfen', () => {
  assert.match(layout, /android:id="@\+id\/confirmPanel"[\s\S]*?android:visibility="gone"/);
  assert.match(layout, /android:id="@\+id\/confirmYesButton"/);
  assert.match(layout, /android:id="@\+id\/confirmNoButton"/);
});
