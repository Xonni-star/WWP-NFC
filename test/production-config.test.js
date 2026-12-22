'use strict';

// Produktionssicherheit: Signatur-Digest verbindlich, Versionen kontrolliert.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeDigest, isValidDigest, productionConfigError, checkAndroidVersion, MIN_ANDROID_VERSION_CODE
} = require('../server/time-tracking/production-config');

const DIGEST = '2e01701c6f215d88d25111cc51503adeddf512f99ac7d245c6bbf4f172df2943';

test('Digest wird normalisiert (Doppelpunkte, Groß-/Kleinschreibung)', () => {
  const withColons = '2E:01:70:1C:6F:21:5D:88:D2:51:11:CC:51:50:3A:DE:DD:F5:12:F9:9A:C7:D2:45:C6:BB:F4:F1:72:DF:29:43';
  assert.equal(normalizeDigest(withColons), DIGEST);
  assert.equal(isValidDigest(withColons), true);
  assert.equal(isValidDigest(DIGEST), true);
});

test('ungültige Digests werden erkannt', () => {
  for (const bad of ['', 'abc', DIGEST.slice(0, -1), DIGEST + '0', 'z'.repeat(64), null, undefined]) {
    assert.equal(isValidDigest(bad), false, String(bad));
  }
});

test('in der Produktion ist der Signatur-Digest Pflicht', () => {
  assert.match(productionConfigError({ NODE_ENV: 'production' }), /ANDROID_SIGNING_SHA256 fehlt/);
  assert.match(productionConfigError({ NODE_ENV: 'production', ANDROID_SIGNING_SHA256: '' }), /fehlt/);
  assert.match(productionConfigError({ NODE_ENV: 'production', ANDROID_SIGNING_SHA256: 'abc' }), /ungültig/);
  assert.equal(productionConfigError({ NODE_ENV: 'production', ANDROID_SIGNING_SHA256: DIGEST }), null);
});

test('außerhalb der Produktion ist der Digest optional (Testbetrieb)', () => {
  assert.equal(productionConfigError({ NODE_ENV: 'test' }), null);
  assert.equal(productionConfigError({}), null);
});

test('zu alte App-Versionen werden abgewiesen', () => {
  assert.equal(checkAndroidVersion(MIN_ANDROID_VERSION_CODE).ok, true);
  assert.equal(checkAndroidVersion(MIN_ANDROID_VERSION_CODE - 1).ok, false);
  assert.equal(checkAndroidVersion(MIN_ANDROID_VERSION_CODE - 1).code, 'app_version_too_old');
  assert.equal(checkAndroidVersion(undefined).code, 'app_version_unknown');
  assert.equal(checkAndroidVersion('14').ok, true);
});
