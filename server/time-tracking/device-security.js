'use strict';

const crypto = require('crypto');

const DEVICE_STATUSES = Object.freeze(['pending', 'approved', 'active', 'blocked', 'revoked']);
const DEVICE_STATUS_TRANSITIONS = Object.freeze({
  pending: new Set(['approved', 'blocked', 'revoked']),
  approved: new Set(['active', 'blocked', 'revoked']),
  active: new Set(['blocked', 'revoked']),
  blocked: new Set(['active', 'revoked']),
  revoked: new Set()
});

function canTransitionDeviceStatus(from, to) {
  return DEVICE_STATUS_TRANSITIONS[from]?.has(to) === true;
}

function parseDevicePublicKey(publicKeyValue) {
  if (typeof publicKeyValue !== 'string' || publicKeyValue.length > 8192) return null;
  try {
    const key = publicKeyValue.includes('BEGIN PUBLIC KEY')
      ? crypto.createPublicKey(publicKeyValue)
      : crypto.createPublicKey({
          key: Buffer.from(publicKeyValue, 'base64url'),
          format: 'der',
          type: 'spki'
        });
    if (key.type !== 'public') return null;
    if (key.asymmetricKeyType === 'ec') {
      if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
      return key;
    }
    if (key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength || 0) >= 2048) return key;
    return null;
  } catch (_) {
    return null;
  }
}

function verifyDeviceSignature(publicKeyPem, message, signatureBase64Url) {
  if (typeof signatureBase64Url !== 'string' || signatureBase64Url.length > 2048 ||
      !/^[A-Za-z0-9_-]+$/.test(signatureBase64Url)) return false;
  const key = parseDevicePublicKey(publicKeyPem);
  if (!key) return false;
  try {
    return crypto.verify('sha256', Buffer.from(String(message), 'utf8'), key,
      Buffer.from(signatureBase64Url, 'base64url'));
  } catch (_) {
    return false;
  }
}

// Quarantäne-Upload verlangt kryptografisch eine ECDSA P-256-Schlüssel-
// Identität. RSA-Schlüssel und andere Kurven werden abgelehnt, um einen
// Bypass über einen anderen Schlüsseltyp zu verhindern.
function parseEcQuarantinePublicKey(publicKeyPem) {
  const key = parseDevicePublicKey(publicKeyPem);
  if (!key) return null;
  if (key.asymmetricKeyType !== 'ec') return null;
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
  return key;
}

function verifyQuarantineDeviceSignature(publicKeyPem, message, signatureBase64Url) {
  if (typeof signatureBase64Url !== 'string' || signatureBase64Url.length > 2048 ||
      !/^[A-Za-z0-9_-]+$/.test(signatureBase64Url)) return false;
  const key = parseEcQuarantinePublicKey(publicKeyPem);
  if (!key) return false;
  try {
    return crypto.verify('sha256', Buffer.from(String(message), 'utf8'), key,
      Buffer.from(signatureBase64Url, 'base64url'));
  } catch (_) {
    return false;
  }
}

function normalizeDeviceMetadata(input = {}) {
  const text = (value, max) => String(value ?? '').trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) || null;
  return {
    androidId: text(input.androidId, 128),
    manufacturer: text(input.manufacturer, 100),
    model: text(input.model, 100),
    androidVersion: text(input.androidVersion, 40),
    appVersion: text(input.appVersion, 40),
    securityPatch: text(input.securityPatch, 20),
    // versionCode dient der Versionskontrolle (nur freigegebene Versionen
    // dürfen sich registrieren). Er kommt aus der attestierten App-ID, wenn
    // vorhanden, sonst aus dem Client - und wird serverseitig gegen die
    // Mindestversion geprüft.
    versionCode: Number.isFinite(Number(input.versionCode)) && Number(input.versionCode) > 0
      ? Number(input.versionCode)
      : null,
    keySecurityLevel: ['software', 'hardware', 'strongbox', 'unknown'].includes(input.keySecurityLevel)
      ? input.keySecurityLevel
      : 'unknown'
  };
}

function enrollmentProofMessage({ deviceId, challengeId, nonce, publicKey, metadata }) {
  const canonicalMetadata = JSON.stringify(normalizeDeviceMetadata(metadata));
  const publicKeyHash = crypto.createHash('sha256').update(String(publicKey)).digest('hex');
  const metadataHash = crypto.createHash('sha256').update(canonicalMetadata).digest('hex');
  return [
    'wwp-device-enrollment-v1',
    String(deviceId),
    String(challengeId),
    String(nonce),
    `key-sha256:${publicKeyHash}`,
    `metadata-sha256:${metadataHash}`
  ].join('\n');
}

function secureTagProofMessage({ deviceId, tagId, challengeId, nonce }) {
  return [
    'wwp-secure-tag-v1',
    String(deviceId),
    String(tagId),
    String(challengeId),
    String(nonce)
  ].join('\n');
}

function authChallengeMessage({ challengeId, method, path, bodyHash }) {
  return [
    'wwp-device-auth-v1',
    String(challengeId),
    String(method).toUpperCase(),
    String(path),
    `sha256:${String(bodyHash)}`
  ].join('\n');
}

module.exports = {
  DEVICE_STATUSES,
  canTransitionDeviceStatus,
  parseDevicePublicKey,
  verifyDeviceSignature,
  normalizeDeviceMetadata,
  enrollmentProofMessage,
  secureTagProofMessage,
  authChallengeMessage,
  parseEcQuarantinePublicKey,
  verifyQuarantineDeviceSignature
};
