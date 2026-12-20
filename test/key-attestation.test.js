const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const {
  parseKeyDescription,
  parseAttestationApplicationId,
  parseRootOfTrust,
  verifyCertificateChain,
  verifyAttestation,
  HARDWARE_ATTESTATION_ROOTS
} = require('../server/time-tracking/attestation');
const {
  encodeInteger,
  encodeOctetString,
  encodeSequence,
  encodeSet
} = require('../server/time-tracking/der');

// Builds a KeyDescription exactly like Android does (field order per schema).
function buildKeyDescription({
  version = 200,
  securityLevel = 1,
  keyMintVersion = 200,
  keyMintSecurityLevel = 1,
  challenge = Buffer.from('challenge-value'),
  uniqueId = Buffer.alloc(0),
  softwareEnforced = Buffer.alloc(0),
  hardwareEnforced = Buffer.alloc(0)
} = {}) {
  return encodeSequence(
    encodeInteger(version),
    encodeInteger(securityLevel),
    encodeInteger(keyMintVersion),
    encodeInteger(keyMintSecurityLevel),
    encodeOctetString(challenge),
    encodeOctetString(uniqueId),
    encodeSequence(softwareEnforced),
    encodeSequence(hardwareEnforced)
  );
}

function buildApplicationId(packageName, digests = []) {
  const packageInfo = encodeSequence(encodeOctetString(Buffer.from(packageName)), encodeInteger(1));
  return encodeSequence(
    encodeSet(packageInfo),
    encodeSet(...digests.map((d) => encodeOctetString(Buffer.from(d, 'hex'))))
  );
}

function buildRootOfTrust({ deviceLocked = 1, bootState = 0 } = {}) {
  return encodeSequence(
    encodeOctetString(Buffer.alloc(32, 7)),
    encodeInteger(deviceLocked),
    encodeInteger(bootState),
    encodeOctetString(Buffer.alloc(32, 9))
  );
}

test('KeyDescription fields are read at their real positions', () => {
  const challenge = Buffer.from('the-real-challenge');
  const parsed = parseKeyDescription(buildKeyDescription({ challenge, securityLevel: 2, version: 300 }));
  assert.equal(parsed.attestationVersion, 300);
  assert.equal(parsed.attestationSecurityLevel, 2);
  assert.equal(parsed.keyMintSecurityLevel, 1);
  // The challenge is field 4, not inside the AuthorizationList.
  assert.equal(parsed.attestationChallenge.toString(), challenge.toString());
  assert.equal(parsed.uniqueId.length, 0);
});

test('a KeyDescription with a swapped challenge field is not misread', () => {
  // Old buggy assumption: challenge inside the AuthorizationList. Build a
  // document where uniqueId carries the challenge instead.
  const wrong = encodeSequence(
    encodeInteger(200), encodeInteger(1), encodeInteger(200), encodeInteger(1),
    encodeOctetString(Buffer.alloc(0)),
    encodeOctetString(Buffer.from('challenge-in-unique-id')),
    encodeSequence(), encodeSequence()
  );
  const parsed = parseKeyDescription(wrong);
  assert.equal(parsed.attestationChallenge.length, 0);
  assert.notEqual(parsed.attestationChallenge.toString(), 'challenge-in-unique-id');
});

test('an incomplete KeyDescription is rejected', () => {
  assert.throws(() => parseKeyDescription(encodeSequence(encodeInteger(200), encodeInteger(1), encodeInteger(200))));
});

test('an invalid DER length is rejected', () => {
  const bad = Buffer.from(buildKeyDescription());
  bad[1] = 0x85; // claims a five-byte length
  assert.throws(() => parseKeyDescription(bad));
});

test('AttestationApplicationId yields the real package name and SHA-256 digests', () => {
  const digest = 'aa'.repeat(32);
  const parsed = parseAttestationApplicationId(buildApplicationId('com.wachtwerk.timetracking', [digest]));
  assert.deepEqual(parsed.packages.map((p) => p.name), ['com.wachtwerk.timetracking']);
  assert.deepEqual(parsed.digests, [digest]);
});

test('RootOfTrust reports lock state and verified boot state', () => {
  const locked = parseRootOfTrust(buildRootOfTrust({ deviceLocked: 1, bootState: 0 }));
  assert.equal(locked.deviceLocked, true);
  assert.equal(locked.verifiedBootStateName, 'verified');
  assert.equal(parseRootOfTrust(buildRootOfTrust({ deviceLocked: 0 })).deviceLocked, false);
  assert.equal(parseRootOfTrust(buildRootOfTrust({ bootState: 2 })).verifiedBootStateName, 'unverified');
});

test('attestation is only verified against the pinned Google hardware roots', () => {
  const subjects = HARDWARE_ATTESTATION_ROOTS.map((pem) => new crypto.X509Certificate(pem).subject);
  assert.ok(subjects.some((s) => /f92009e853b6b045/.test(s)), 'the Google hardware attestation root must be pinned');
});

test('a self-signed or arbitrary certificate chain is never reported as verified', () => {
  const result = verifyAttestation({
    chain: ['ZmFrZQ'],
    challenge: Buffer.from('challenge').toString('base64url'),
    packageName: 'com.wachtwerk.timetracking'
  });
  assert.equal(result.status, 'failed');
  assert.notEqual(result.status, 'verified');
  assert.equal(result.verified, false);
});

test('a chain that does not end in a pinned root is rejected', () => {
  const result = verifyCertificateChain(['-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----']);
  assert.equal(result.ok, false);
});

test('missing chain is unsupported, broken chain is failed, never verified', () => {
  assert.equal(verifyAttestation({ chain: [], packageName: 'x' }).status, 'unsupported');
  const broken = verifyAttestation({ chain: ['ZmFrZQ'], packageName: 'x' });
  assert.equal(broken.status, 'failed');
  assert.equal(broken.verified, false);
});
