const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
const router = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');

test('the employee time evaluation offers a printable Stundenzettel', () => {
  assert.match(app, /data-action="print-employee-timesheet"/);
  assert.match(app, /case'print-employee-timesheet'/);
});

test('the Stundenzettel opens visibly in a new tab instead of a silent download', () => {
  const block = app.slice(app.indexOf("case'print-employee-timesheet'"), app.indexOf("case'print-employee-timesheet'") + 600);
  assert.match(block, /window\.open\(/);
  assert.match(block, /_blank/);
  assert.match(block, /employeeId/);
  // The employee PDF is served inline so the browser can show it.
  const router = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  assert.match(router, /employeeId \? 'inline' : 'attachment'/);
});

test('the PDF export supports an employee filter and prints signature lines', () => {
  const pdf = router.slice(router.indexOf("router.get('/reports/export.pdf'"), router.indexOf("router.get('/reports/export.pdf'") + 6000);
  assert.match(pdf, /req\.query\.employeeId/);
  assert.match(pdf, /Stundenzettel/);
  assert.match(pdf, /Unterschrift/);
  assert.match(pdf, /summary\.siteIds/);
});
