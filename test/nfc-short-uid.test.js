const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const router = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'),
  'utf8'
);

test('the scan log accepts short NFC UIDs (down to one byte) from real tags', () => {
  const discover = router.slice(router.indexOf("router.post('/terminal/nfc/discover'"), router.indexOf("router.post('/terminal/resolve'"));
  assert.match(discover, /\{1,32\}/, 'UID validation must allow 1-32 bytes');
  assert.doesNotMatch(discover, /\{4,32\}/);
});

test('recording a tag sighting uses the same permissive UID validation', () => {
  const helper = router.slice(router.indexOf('async function recordTagSighting'), router.indexOf("router.post('/terminal/resolve'"));
  assert.match(helper, /\{1,32\}/);
});
