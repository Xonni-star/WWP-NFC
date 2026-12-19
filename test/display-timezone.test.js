const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('event timestamps are formatted in the company time zone, not the viewer device zone', () => {
  const match = app.match(/const fmtChangeTime=iso=>new Intl\.DateTimeFormat\('de-DE',\{[^}]*\}\)/);
  assert.ok(match, 'fmtChangeTime must exist');
  assert.match(match[0], /timeZone:DISPLAY_TIME_ZONE/);
});

test('the display time zone is defined once and reused', () => {
  assert.match(app, /const DISPLAY_TIME_ZONE='Europe\/Berlin'/);
});
