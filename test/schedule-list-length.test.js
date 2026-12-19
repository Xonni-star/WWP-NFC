const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');

test('the long tables below the schedule are limited in height and scroll internally', () => {
  assert.match(css, /\.data-table-wrap\{[^}]*max-height/);
  assert.match(css, /\.data-table-wrap\{[^}]*overflow:auto/);
});

test('the single-shift list can be filtered by employee and status instead of rendering an endless list', () => {
  const single = app.slice(app.indexOf('Einzelschichten ·'), app.indexOf('Einzelschichten ·') + 2500);
  assert.match(single, /id="shift-list-filter"/);
  assert.match(single, /id="shift-status-filter"/);
  assert.match(single, /shiftListFilter/);
  assert.match(single, /shiftStatusFilter/);
});
