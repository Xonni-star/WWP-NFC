const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('existing NFC tags expose a per-tag employee assignment action', () => {
  assert.match(source, /data-action="assign-time-tag"/);
  assert.match(source, /Mitarbeiter zuweisen/);
});

test('assigning an existing NFC tag persists the selected employee through the tag update API', () => {
  assert.match(source, /case'assign-time-tag'/);
  assert.match(source, /modalMode\?\.type==='time-tag-assign'/);
  assert.match(source, /method:'PATCH'[\s\S]*?employeeId:v\.employeeId\|\|null/);
});
