const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');

test('an unstaffed coverage cell (0/1) is marked red, a fully staffed one (1/1) neutral', () => {
  const coverage = app.slice(app.indexOf('const coverageRow='), app.indexOf('const coverageRow=') + 1600);
  assert.match(coverage, /filled<matching\.length\?'coverage-cell-open'/);
  assert.match(coverage, /filled\}\/\$\{matching\.length\}/);
});

test('the red coverage cell style wins over the neutral coverage row background', () => {
  assert.match(css, /\.coverage-row td\.coverage-cell-open\s*\{[^}]*var\(--red/);
});
