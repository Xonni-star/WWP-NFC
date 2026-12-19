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

test('the time tracking view offers a print action for the current month', () => {
  assert.match(app, /data-action="print-time-report"/);
  assert.match(app, /case'print-time-report'/);
  assert.match(app, /window\.print\(\)/);
});

test('the printed time report is styled for paper', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');
  assert.match(css, /print-time-report/);
});

test('the PDF export writes a readable block per employee and day including the object', () => {
  const router = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  const pdf = router.slice(router.indexOf("router.get('/reports/export.pdf'"), router.indexOf("router.get('/reports/export.pdf'") + 5000);
  assert.match(pdf, /summary\.siteIds/);
  assert.match(pdf, /Gekommen/);
  assert.match(pdf, /Gegangen/);
});
