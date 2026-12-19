const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');

test('printed matrix rows are compressed so a full object fits on one page', () => {
  const printBlock = css.slice(css.indexOf('body.print-matrix table.matrix.template-matrix{'));
  assert.match(printBlock, /\.person-row[^{]*\{[^}]*height:auto!important/);
  assert.match(printBlock, /\.person-row td[^{]*\{[^}]*padding:[^}!]*!important/);
  assert.match(printBlock, /\.coverage-row td[^{]*\{[^}]*height:auto!important/);
});
