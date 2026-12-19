const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');

test('the printed schedule hides the round name avatar', () => {
  assert.match(css, /body\.print-matrix[^{]*\.person-dot[^{]*\{[^}]*display:none!important/);
});

test('the printed schedule hides the role line below the name', () => {
  assert.match(css, /body\.print-matrix[^{]*\.matrix-person small[^{]*\{[^}]*display:none!important/);
});

test('the print rules stay inside the print media block', () => {
  const printBlock = css.slice(css.indexOf('@media print{'));
  assert.match(printBlock, /\.matrix-person small/);
});
