'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const stateSource = fs.readFileSync(path.join(__dirname, '..', 'server', 'state.js'), 'utf8');

test('a normal admin state save updates employee and site rows in place instead of deleting them', () => {
  // Terminals, tags, events and time accounts reference employees/sites with
  // ON DELETE RESTRICT: a full DELETE would make every normal save fail as
  // soon as one of those rows exists.
  const block = stateSource.slice(
    stateSource.indexOf('async function syncReferencedTable'),
    stateSource.indexOf("await replaceTable(client, 'shifts'")
  );
  assert.match(block, /ON CONFLICT \(id\) DO UPDATE SET number=EXCLUDED\.number, data=EXCLUDED\.data/);
  assert.match(block, /ON CONFLICT \(id\) DO UPDATE SET customer_id=EXCLUDED\.customer_id, data=EXCLUDED\.data/);
  assert.match(block, /DELETE FROM \$\{table\} WHERE id=\$1/);
  assert.match(block, /error\.code !== '23503'/);
});

test('ein Teil-PATCH (z. B. nur Schichten) laesst nicht uebermittelte Bereiche unangetastet', () => {
  // Ein PATCH mit nur { shifts } hat frueher alle Mitarbeiter, Kunden, Objekte,
  // Abwesenheiten, Antraege und Vertretungen geloescht, weil fehlende Listen
  // als leere Liste behandelt wurden (der Browser-Test "scheduling" patcht so).
  const block = stateSource.slice(
    stateSource.indexOf('Full business scope'),
    stateSource.indexOf('UPDATE meta SET version = version + 1')
  );
  for (const table of ['employees', 'customers', 'sites', 'shifts', 'absences', 'requests', 'users', 'coverages']) {
    assert.match(block, new RegExp(`if \\(Array\\.isArray\\(incomingState\\.${table}\\)\\)`),
      `${table} muss nur bei uebermitteltem Bereich geschrieben werden`);
  }
  assert.doesNotMatch(block, /incomingState\.(employees|customers|sites|shifts|absences|requests|coverages) \|\| \[\]/,
    'fehlende Listen duerfen nicht als leer gelten (Datenverlust bei Teil-PATCH)');
});

test('a normal admin state save never deletes shifts that terminal bookings reference', () => {
  // time_tracking_events.shift_id references shifts ON DELETE RESTRICT, so a
  // full DELETE of shifts made every save fail once a booking existed.
  const shiftsBlock = stateSource.slice(
    stateSource.indexOf("await syncReferencedTable(client, 'shifts'"),
    stateSource.indexOf("await replaceTable(client, 'absences'")
  );
  assert.match(shiftsBlock, /syncReferencedTable/);
  assert.doesNotMatch(shiftsBlock, /replaceTable\(client, 'shifts', incomingState\.shifts \|\| \[\], \{ sql: 'INSERT INTO shifts/);
});
