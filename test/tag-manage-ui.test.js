const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
const router = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');

test('NFC badges can be suspended and re-activated from the tag table', () => {
  assert.match(app, /data-action="toggle-time-tag"/);
  assert.match(app, /case'toggle-time-tag'/);
  assert.match(app, /status:\s*['"]suspended['"]|'suspended'/);
});

test('NFC badges can be deleted with a confirmation', () => {
  assert.match(app, /data-action="delete-time-tag"/);
  assert.match(app, /case'delete-time-tag'/);
  assert.match(app, /confirm\(/);
  assert.match(router, /router\.delete\('\/tags\/:id'/);
});

test('deleting a badge that terminals still reference is refused with a clear message', () => {
  const route = router.slice(router.indexOf("router.delete('/tags/:id'"), router.indexOf("router.delete('/tags/:id'") + 1800);
  assert.match(route, /23503|ON DELETE RESTRICT|referenced|verwendet/);
  assert.match(route, /status\(409\)/);
});
