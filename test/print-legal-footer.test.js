const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');

test('the legal footer is hidden when printing the schedule', () => {
  assert.match(css, /body\.print-matrix[^{]*\.legal-footer[^{]*\{[^}]*display:none!important/);
});

test('the legal footer is also hidden on the printed time report', () => {
  assert.match(css, /body\.print-time-report[^{]*\.legal-footer[^{]*\{[^}]*display:none!important/);
});
