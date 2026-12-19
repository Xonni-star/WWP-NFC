const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');

test('the schedule summary turns red when shifts are understaffed', () => {
  assert.match(app, /matrix-summary[^`]*\$\{totalOpen\?[^`]*understaffed/);
});

test('the red understaffed state is styled and overrides the neutral summary colour', () => {
  assert.match(css, /\.matrix-summary\.understaffed\s*\{[^}]*var\(--red\)/);
  assert.match(css, /\.matrix-summary\.understaffed b\s*\{[^}]*var\(--red\)/);
});
