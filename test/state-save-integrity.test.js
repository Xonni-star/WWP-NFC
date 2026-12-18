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
