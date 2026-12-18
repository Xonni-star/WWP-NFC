const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('personal area shows the employee own monthly time evaluation', () => {
  assert.match(app, /Meine Zeiterfassung/);
  assert.match(app, /reports\/monthly/);
  assert.match(app, /workedMinutes/);
  assert.match(app, /checkIn/);
  assert.match(app, /checkOut/);
});

test('staff can open a per-employee time evaluation from the employee list', () => {
  assert.match(app, /data-action="employee-evaluation"/);
  assert.match(app, /Zeiterfassung · /);
});
