'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  DEVICE_STATUSES,
  canTransitionDeviceStatus,
  parseDevicePublicKey,
  verifyDeviceSignature,
  normalizeDeviceMetadata,
  enrollmentProofMessage,
  secureTagProofMessage
} = require('../server/time-tracking/device-security');

test('device status transitions require explicit approval and revoked is terminal', () => {
  assert.deepEqual(DEVICE_STATUSES, ['pending', 'approved', 'active', 'blocked', 'revoked']);
  assert.equal(canTransitionDeviceStatus('pending', 'approved'), true);
  assert.equal(canTransitionDeviceStatus('pending', 'active'), false);
  assert.equal(canTransitionDeviceStatus('approved', 'active'), true);
  assert.equal(canTransitionDeviceStatus('active', 'blocked'), true);
  assert.equal(canTransitionDeviceStatus('blocked', 'active'), true);
  assert.equal(canTransitionDeviceStatus('active', 'revoked'), true);
  assert.equal(canTransitionDeviceStatus('revoked', 'active'), false);
  assert.equal(canTransitionDeviceStatus('pending', 'unknown'), false);
});

test('registered device signature validates only for the exact challenge payload', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1'
  });
  const message = 'wwp-device-auth-v1\nchallenge-1\nPOST\n/api/time-tracking/terminal/status\nsha256:abc';
  const signature = crypto.sign('sha256', Buffer.from(message), privateKey).toString('base64url');

  assert.equal(verifyDeviceSignature(publicKey.export({ type: 'spki', format: 'pem' }), message, signature), true);
  assert.equal(verifyDeviceSignature(publicKey.export({ type: 'spki', format: 'pem' }), `${message}\nchanged`, signature), false);
  assert.equal(verifyDeviceSignature('not a public key', message, signature), false);
});

test('device metadata is bounded and excludes private material', () => {
  const normalized = normalizeDeviceMetadata({
    androidId: 'aa11bb22',
    manufacturer: 'ExampleMaker'.repeat(10),
    model: 'Phone-1',
    androidVersion: '15',
    appVersion: '1.2.3',
    securityPatch: '2026-10-05',
    privateKey: 'must-not-be-stored',
    serialNumber: 'must-not-be-stored'
  });
  assert.equal(normalized.androidId, 'aa11bb22');
  assert.equal(normalized.model, 'Phone-1');
  assert.equal(normalized.manufacturer.length, 100);
  assert.equal(Object.hasOwn(normalized, 'privateKey'), false);
  assert.equal(Object.hasOwn(normalized, 'serialNumber'), false);
});

test('DER public keys are accepted and enrollment signatures bind to device, key, and metadata', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const der = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const metadata = normalizeDeviceMetadata({ manufacturer: 'Acme', model: 'P1' });
  assert.ok(parseDevicePublicKey(der));
  const input = {
    deviceId: 'c71b1648-46ae-49eb-b6f4-5167e96b5980',
    challengeId: 'challenge-2',
    nonce: 'random-nonce',
    publicKey: der,
    metadata
  };
  const message = enrollmentProofMessage(input);
  const signature = crypto.sign('sha256', Buffer.from(message), privateKey).toString('base64url');
  assert.equal(verifyDeviceSignature(der, message, signature), true);
  assert.notEqual(enrollmentProofMessage({ ...input, metadata: { ...metadata, model: 'P2' } }), message);
});

test('secure NFC proof signature is bound to the exact device, tag, and one-time challenge', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const der = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const fields = {
    deviceId: 'c71b1648-46ae-49eb-b6f4-5167e96b5980',
    tagId: 'tag-1',
    challengeId: 'challenge-3',
    nonce: 'random-nonce'
  };
  const message = secureTagProofMessage(fields);
  const signature = crypto.sign('sha256', Buffer.from(message), privateKey).toString('base64url');
  assert.equal(verifyDeviceSignature(der, message, signature), true);
  assert.equal(verifyDeviceSignature(der, secureTagProofMessage({ ...fields, tagId: 'tag-2' }), signature), false);
  assert.equal(verifyDeviceSignature(der, secureTagProofMessage({ ...fields, deviceId: 'other-device' }), signature), false);
});
