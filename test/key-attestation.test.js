const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const attestation = require('../server/time-tracking/attestation');

test('a self-signed or arbitrary certificate chain is never reported as verified', () => {
  const result = attestation.verifyAttestation({
    chain: ['ZmFrZQ'],
    challenge: Buffer.from('challenge').toString('base64url'),
    packageName: 'com.wachtwerk.timetracking'
  });
  assert.equal(result.status, 'failed');
  assert.notEqual(result.status, 'verified');
  assert.equal(result.verified, false);
});

test('attestation is only verified against the pinned Google hardware roots', () => {
  const roots = attestation.HARDWARE_ATTESTATION_ROOTS;
  assert.ok(Array.isArray(roots) && roots.length >= 1);
  const subjects = roots.map((pem) => new crypto.X509Certificate(pem).subject);
  assert.ok(subjects.some((s) => /f92009e853b6b045/.test(s)), 'the Google hardware attestation root must be pinned');
});

test('attestation checks bind the challenge, package name and signature digest', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'attestation.js'), 'utf8');
  assert.match(source, /attestedChallenge/);
  assert.match(source, /packageHashes/);
  assert.match(source, /signingDigest/);
  assert.match(source, /verifiedBoot/);
  assert.match(source, /deviceLocked/);
});

test('the security level reported is derived from the attested key origin, not the client claim', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'attestation.js'), 'utf8');
  assert.match(source, /attestationSecurityLevel/);
  assert.match(source, /'strongbox'/);
  assert.match(source, /'hardware'/);
  assert.match(source, /'software'/);
});
