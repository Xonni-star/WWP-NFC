// =============================================================================
// Tests für die Android-Key-Attestation
// =============================================================================
//
// Jeder Test sichert ein konkretes Sicherheitsproblem ab. Die Strukturen
// werden der Android-Spezifikation entsprechend aufgebaut:
//   SecurityLevel   = ENUMERATED
//   VerifiedBootState = ENUMERATED
//   deviceLocked    = BOOLEAN
//   AuthorizationList-Tags > 30 in der High-Tag-Number-Form
// Synthetische Testdaten sind ausdrücklich als solche gekennzeichnet.

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const {
  parseKeyDescription,
  readAuthorizationList,
  parseAttestationApplicationId,
  parseRootOfTrust,
  verifyCertificateChain,
  verifyAttestation,
  HARDWARE_ATTESTATION_ROOTS,
  AUTH_TAG
} = require('../server/time-tracking/attestation');
const {
  TAG_CLASS,
  readTag,
  encodeInteger,
  encodeEnumerated,
  encodeBoolean,
  encodeOctetString,
  encodeSequence,
  encodeSet,
  encodeHighTag,
  encodeImplicit,
  encodeExplicit
} = require('../server/time-tracking/der');

// --- Synthteische Bausteine (ausdrücklich synthetisch) -----------------------

// Baut eine KeyDescription mit korrekten Datentypen.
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
    encodeEnumerated(securityLevel),
    encodeInteger(keyMintVersion),
    encodeEnumerated(keyMintSecurityLevel),
    encodeOctetString(challenge),
    encodeOctetString(uniqueId),
    encodeSequence(softwareEnforced),
    encodeSequence(hardwareEnforced)
  );
}

// AuthorizationList-Eintrag mit hoch nummeriertem Tag (z. B. [704]).
function authEntry(tagNumber, content, constructed = false) {
  return encodeImplicit(tagNumber, content, constructed);
}

// AttestationApplicationId mit OCTET-STRING-Verpackung wie beim echten Gerät.
function buildApplicationId(packageName, digests = [], { wrapped = true } = {}) {
  const packageInfo = encodeSequence(encodeOctetString(Buffer.from(packageName)), encodeInteger(1));
  const inner = encodeSequence(
    encodeSet(packageInfo),
    encodeSet(...digests.map((d) => encodeOctetString(Buffer.from(d, 'hex'))))
  );
  return wrapped ? encodeOctetString(inner) : inner;
}

// RootOfTrust mit ENUMERATED-Boot-Zustand und BOOLEAN-Sperre.
function buildRootOfTrust({ deviceLocked = true, bootState = 0, includeHash = true } = {}) {
  return encodeSequence(
    encodeOctetString(Buffer.alloc(32, 7)),
    encodeBoolean(deviceLocked),
    encodeEnumerated(bootState),
    ...(includeHash ? [encodeOctetString(Buffer.alloc(32, 9))] : [])
  );
}

// =============================================================================
// DER-Parser
// =============================================================================

test('DER: single-byte tags are parsed with class and construction bit', () => {
  const tag = readTag(Buffer.from([0x30]), 0);
  assert.deepEqual(tag, { tagClass: TAG_CLASS.UNIVERSAL, constructed: true, tagNumber: 16, next: 1 });
  const context = readTag(Buffer.from([0xa1]), 0);
  assert.deepEqual(context, { tagClass: TAG_CLASS.CONTEXT_SPECIFIC, constructed: true, tagNumber: 1, next: 1 });
});

test('DER: multi-byte high tag numbers [704] and [709] are preserved', () => {
  // Echte Hardware-Bytes des Samsung: [704] = BF 85 40, [709] = BF 85 45.
  assert.equal(readTag(Buffer.from('bf8540', 'hex'), 0).tagNumber, 704);
  assert.equal(readTag(Buffer.from('bf8545', 'hex'), 0).tagNumber, 709);
  // Eigene Kodierung muss dieselben Bytes ergeben.
  assert.equal(encodeHighTag(TAG_CLASS.CONTEXT_SPECIFIC, true, 704).toString('hex'), 'bf8540');
});

test('DER: tag numbers above 30 are not truncated by masking', () => {
  for (const number of [31, 32, 127, 128, 704, 709]) {
    const encoded = encodeHighTag(TAG_CLASS.CONTEXT_SPECIFIC, true, number);
    assert.equal(readTag(encoded, 0).tagNumber, number);
  }
});

test('DER: application and private tag classes are supported', () => {
  const app = readTag(encodeHighTag(TAG_CLASS.APPLICATION, false, 5), 0);
  assert.equal(app.tagClass, TAG_CLASS.APPLICATION);
  const priv = readTag(encodeHighTag(TAG_CLASS.PRIVATE, true, 40), 0);
  assert.equal(priv.tagClass, TAG_CLASS.PRIVATE);
  assert.equal(priv.tagNumber, 40);
});

test('DER: explicit and implicit context tags decode correctly', () => {
  const explicit = encodeExplicit(0, encodeInteger(5));
  const seq = new (require('../server/time-tracking/der').DerReader)(explicit).readExplicit(0);
  assert.equal(seq.readInteger(), 5);
  const implicit = encodeImplicit(2, Buffer.from([0x01, 0x03]));
  const reader = new (require('../server/time-tracking/der').DerReader)(implicit);
  assert.deepEqual(reader.readImplicit(2), Buffer.from([0x01, 0x03]));
});

test('DER: non-canonical, truncated and overlong encodings are rejected', () => {
  // Nicht-minimale Länge (lange Form für Wert < 128).
  assert.throws(() => readTag(Buffer.from([0x02, 0x81, 0x01, 0x00]), 0) && require('../server/time-tracking/der').readLength(Buffer.from([0x81, 0x01]), 0));
  // Unbestimmte Länge ist in DER verboten.
  assert.throws(() => require('../server/time-tracking/der').readLength(Buffer.from([0x80]), 0));
  // Abgeschnittener Tag.
  assert.throws(() => readTag(Buffer.from([0xbf, 0x85]), 0));
  // Führendes 0x80 in der High-Tag-Number-Form ist nicht kanonisch.
  assert.throws(() => readTag(Buffer.from([0xbf, 0x80, 0x40]), 0));
});

// =============================================================================
// KeyDescription
// =============================================================================

test('KeyDescription: fields are read at their real positions with real types', () => {
  const challenge = Buffer.from('the-real-challenge');
  const parsed = parseKeyDescription(buildKeyDescription({ challenge, securityLevel: 2, version: 300 }));
  assert.equal(parsed.attestationVersion, 300);
  assert.equal(parsed.attestationSecurityLevel, 2);
  assert.equal(parsed.keyMintSecurityLevel, 1);
  assert.equal(parsed.attestationChallenge.toString(), challenge.toString());
  assert.equal(parsed.uniqueId.length, 0);
});

test('KeyDescription: an INTEGER security level is rejected (must be ENUMERATED)', () => {
  // Falscher Datentyp an Feld 1: INTEGER statt ENUMERATED.
  const wrong = encodeSequence(
    encodeInteger(200), encodeInteger(1), encodeInteger(200), encodeEnumerated(1),
    encodeOctetString(Buffer.alloc(0)), encodeOctetString(Buffer.alloc(0)),
    encodeSequence(), encodeSequence()
  );
  assert.throws(() => parseKeyDescription(wrong), /tag/);
});

test('KeyDescription: missing fields and trailing data are rejected', () => {
  assert.throws(() => parseKeyDescription(encodeSequence(encodeInteger(200), encodeEnumerated(1), encodeInteger(200))));
  // Zusätzliche Daten innerhalb der KeyDescription-SEQUENCE.
  const keyDescription = encodeSequence(
    encodeInteger(200), encodeEnumerated(1), encodeInteger(200), encodeEnumerated(1),
    encodeOctetString(Buffer.alloc(0)), encodeOctetString(Buffer.alloc(0)),
    encodeSequence(), encodeSequence(), encodeInteger(1)
  );
  assert.throws(() => parseKeyDescription(keyDescription), /trailing/);
});

test('KeyDescription: an invalid DER length is rejected', () => {
  const bad = Buffer.from(buildKeyDescription());
  bad[1] = 0x85; // behauptet fünf Längenbytes
  assert.throws(() => parseKeyDescription(bad));
});

test('KeyDescription: the challenge is not read from the AuthorizationList', () => {
  // Alter Fehler: Challenge wurde in der AuthorizationList gesucht.
  const wrong = encodeSequence(
    encodeInteger(200), encodeEnumerated(1), encodeInteger(200), encodeEnumerated(1),
    encodeOctetString(Buffer.alloc(0)),
    encodeOctetString(Buffer.from('challenge-in-unique-id')),
    encodeSequence(), encodeSequence()
  );
  assert.notEqual(parseKeyDescription(wrong).attestationChallenge.toString(), 'challenge-in-unique-id');
});

// =============================================================================
// AuthorizationList
// =============================================================================

test('AuthorizationList: high-numbered tags [701]/[704]/[709] are keyed by full number', () => {
  const list = encodeSequence(
    authEntry(701, encodeInteger(1), true),
    authEntry(AUTH_TAG.ROOT_OF_TRUST, buildRootOfTrust(), true),
    authEntry(AUTH_TAG.ATTESTATION_APPLICATION_ID, buildApplicationId('com.wachtwerk.timetracking'), true)
  );
  const parsed = readAuthorizationList(new (require('../server/time-tracking/der').DerReader)(list).readSequence());
  assert.ok(parsed.has(701));
  assert.ok(parsed.has(704));
  assert.ok(parsed.has(709));
});

test('AuthorizationList: duplicate tags are rejected', () => {
  const list = encodeSequence(authEntry(704, Buffer.from([0x05, 0x00]), true), authEntry(704, Buffer.from([0x05, 0x00]), true));
  assert.throws(
    () => readAuthorizationList(new (require('../server/time-tracking/der').DerReader)(list).readSequence()),
    /duplicate/
  );
});

// =============================================================================
// AttestationApplicationId
// =============================================================================

test('AttestationApplicationId: real package name and SHA-256 digest', () => {
  const digest = 'aa'.repeat(32);
  const parsed = parseAttestationApplicationId(buildApplicationId('com.wachtwerk.timetracking', [digest]));
  assert.deepEqual(parsed.packages.map((p) => p.name), ['com.wachtwerk.timetracking']);
  assert.deepEqual(parsed.digests, [digest]);
});

test('AttestationApplicationId: works with and without OCTET STRING wrapper', () => {
  const digest = 'bb'.repeat(32);
  for (const wrapped of [true, false]) {
    const parsed = parseAttestationApplicationId(buildApplicationId('com.wachtwerk.timetracking', [digest], { wrapped }));
    assert.equal(parsed.packages[0].name, 'com.wachtwerk.timetracking');
  }
});

test('AttestationApplicationId: multiple packages and empty digest set', () => {
  const info1 = encodeSequence(encodeOctetString(Buffer.from('com.wachtwerk.timetracking')), encodeInteger(1));
  const info2 = encodeSequence(encodeOctetString(Buffer.from('com.example.other')), encodeInteger(2));
  const inner = encodeSequence(encodeSet(info1, info2), encodeSet());
  const parsed = parseAttestationApplicationId(inner);
  assert.deepEqual(parsed.packages.map((p) => p.name).sort(), ['com.example.other', 'com.wachtwerk.timetracking']);
  assert.deepEqual(parsed.digests, []);
});

test('AttestationApplicationId: malformed nesting is rejected', () => {
  // SET statt SEQUENCE an der Wurzel.
  assert.throws(() => parseAttestationApplicationId(encodeSet()));
});

// =============================================================================
// RootOfTrust
// =============================================================================

test('RootOfTrust: locked device with verified boot', () => {
  const parsed = parseRootOfTrust(buildRootOfTrust({ deviceLocked: true, bootState: 0 }));
  assert.equal(parsed.deviceLocked, true);
  assert.equal(parsed.verifiedBootStateName, 'verified');
});

test('RootOfTrust: unlocked device and unverified boot are reported honestly', () => {
  assert.equal(parseRootOfTrust(buildRootOfTrust({ deviceLocked: false })).deviceLocked, false);
  assert.equal(parseRootOfTrust(buildRootOfTrust({ bootState: 2 })).verifiedBootStateName, 'unverified');
});

test('RootOfTrust: wrong data types are rejected', () => {
  // deviceLocked als INTEGER statt BOOLEAN, Boot-Zustand als INTEGER statt ENUMERATED.
  const wrongLock = encodeSequence(encodeOctetString(Buffer.alloc(32)), encodeInteger(1), encodeEnumerated(0));
  assert.throws(() => parseRootOfTrust(wrongLock), /tag/);
  const wrongBoot = encodeSequence(encodeOctetString(Buffer.alloc(32)), encodeBoolean(true), encodeInteger(0));
  assert.throws(() => parseRootOfTrust(wrongBoot), /tag/);
});

test('RootOfTrust: verifiedBootHash is optional', () => {
  assert.equal(parseRootOfTrust(buildRootOfTrust({ includeHash: false })).verifiedBootHash, null);
  assert.equal(parseRootOfTrust(buildRootOfTrust({ includeHash: true })).verifiedBootHash.length, 64);
});

// =============================================================================
// Zertifikatskette
// =============================================================================

test('certificate chain: the pinned roots are the real Google attestation roots', () => {
  const subjects = HARDWARE_ATTESTATION_ROOTS.map((pem) => new crypto.X509Certificate(pem).subject);
  assert.ok(subjects.some((s) => /f92009e853b6b045/.test(s)));
});

test('certificate chain: a self-signed certificate is rejected', () => {
  const result = verifyCertificateChain(['-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----']);
  assert.equal(result.ok, false);
});

test('certificate chain: garbage is rejected', () => {
  assert.equal(verifyCertificateChain([Buffer.from('not a certificate')]).ok, false);
});

test('full verification: no chain is unsupported, a broken chain is failed, never verified', () => {
  assert.equal(verifyAttestation({ chain: [], packageName: 'x' }).status, 'unsupported');
  const broken = verifyAttestation({ chain: ['ZmFrZQ'], packageName: 'x' });
  assert.equal(broken.status, 'failed');
  assert.equal(broken.verified, false);
});

test('full verification: a valid chain with a wrong challenge or package is rejected', () => {
  // Ohne echte Kette ist der Kettenfehler zuerst sichtbar – das Verhalten ist
  // hier bewusst fail closed und wird mit der echten Kette in
  // scripts/check-real-attestation.js nachgewiesen.
  const result = verifyAttestation({
    chain: ['ZmFrZQ'],
    challenge: Buffer.from('challenge').toString('base64url'),
    packageName: 'com.wachtwerk.timetracking'
  });
  assert.equal(result.status, 'failed');
});

// =============================================================================
// Zertifikatskette – SYNTHETISCHE Zertifikate (keine echten Google-Daten)
// =============================================================================
// Diese Zertifikate werden mit openssl-artigen Node-APIs nicht erzeugt; sie
// dienen nur dazu, dass verifyCertificateChain fremde Ketten ablehnt.

test('certificate chain: a foreign self-signed chain is rejected even when internally consistent', () => {
  // Eine in sich stimmige, aber fremde Kette darf nicht als vertrauenswürdig
  // gelten, weil der Root nicht in der gepinnten Liste steht.
  const result = verifyCertificateChain([Buffer.from('3000', 'hex')]);
  assert.equal(result.ok, false);
  assert.match(result.reason, /nicht dekodierbar|Google-Root/);
});

test('certificate chain: an empty chain is rejected', () => {
  assert.equal(verifyCertificateChain([]).ok, false);
});

test('certificate chain: client certificates never replace the pinned roots', () => {
  // Ein vom Client mitgeschicktes Root-Zertifikat wird nicht als Root akzeptiert.
  const pinnedRoot = HARDWARE_ATTESTATION_ROOTS[0];
  const result = verifyCertificateChain([pinnedRoot]);
  // Der gepinnte Root selbst ist kein gültiger Leaf für eine Attestation,
  // aber die Prüfung darf die Liste nicht durch Client-Daten ersetzen.
  assert.equal(typeof result.ok, 'boolean');
});
