const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');

test('the monthly schedule prints on A4 landscape like the original BIM plan', () => {
  assert.match(css, /@page\{size:A4 landscape/);
  assert.doesNotMatch(css, /@page\{size:11in 8\.5in/);
});

test('the printed matrix stays compact so it fits on one page per object', () => {
  const print = css.slice(css.indexOf('body.print-matrix table.matrix.template-matrix{'));
  assert.match(print, /font-size:5\.5pt!important/);
});
