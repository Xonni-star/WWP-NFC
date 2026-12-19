const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
const router = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');

test('the web UI polls the server for new data without a manual reload', () => {
  assert.match(app, /setInterval\(/);
  assert.match(app, /function refreshLiveData|refreshLiveData\(/);
  // polling must pause while a modal is open, otherwise form input would be lost
  assert.match(app, /modalMode/);
  assert.match(app, /visibilityState/);
});

test('polling only re-renders when the server version changed', () => {
  const live = app.slice(app.indexOf('async function refreshLiveData'), app.indexOf('function render()'));
  assert.ok(live.length > 0, 'refreshLiveData should exist');
  assert.match(live, /appVersion/);
  assert.match(live, /version/);
  assert.match(live, /render\(\)/);
});

test('the time-tracking scan log is refreshed by the same poll', () => {
  const live = app.slice(app.indexOf('async function refreshLiveData'), app.indexOf('function render()'));
  assert.match(live, /refreshTimeTracking\(\)/);
});
