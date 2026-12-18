const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'),
  'utf8'
);

test('device connection status is derived from the last contact at response time', () => {
  const helper = source.slice(source.indexOf('function publicDevice'), source.indexOf('function timeToMinute'));
  assert.match(helper, /connection_status/);
  assert.match(helper, /Date\.now\(\) - lastSeen <= 5 \* 60 \* 1000/);
  assert.match(helper, /'online'/);
  assert.match(helper, /'offline'/);
});

test('the connection label is computed at response time, not by the database clock', () => {
  const labels = source.match(/THEN 'online' ELSE 'offline' END AS connection_status/g) || [];
  assert.equal(labels.length, 3, 'device lists may still return a raw SQL label, but publicDevice must recompute it');
  const helper = source.slice(source.indexOf('function publicDevice'), source.indexOf('function timeToMinute'));
  assert.match(helper, /device\.connection_status =/);
});
