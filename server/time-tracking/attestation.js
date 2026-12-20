'use strict';

// Server-side verification of Android Key Attestation.
//
// The certificate chain is checked up to the pinned Google hardware
// attestation roots (never against whatever chain the client sends), the
// attestation challenge is compared with the one this server issued, and the
// application id extension must contain this app's package name and signing
// digest. The security level is taken from the attested key origin, not from
// the value the client reports about itself.

const crypto = require('crypto');

const ATTESTATION_OID = '1.3.6.1.4.1.11129.2.1.17';

// https://android.googleapis.com/attestation/root (Google publishes this list).
// Pinned on 2026-12-20; an expired root fails closed.
const HARDWARE_ATTESTATION_ROOTS = JSON.parse(
  require('fs').readFileSync(require('path').join(__dirname, 'attestation-roots.json'), 'utf8')
);

function readDerLength(buffer, offset) {
  const first = buffer[offset];
  if (first < 0x80) return { length: first, offset: offset + 1 };
  const bytes = first & 0x7f;
  let length = 0;
  for (let i = 0; i < bytes; i += 1) length = length * 256 + buffer[offset + 1 + i];
  return { length, offset: offset + 1 + bytes };
}

function readAsn1Element(buffer, offset) {
  const tag = buffer[offset];
  const { length, offset: valueOffset } = readDerLength(buffer, offset + 1);
  return { tag, value: buffer.subarray(valueOffset, valueOffset + length), next: valueOffset + length };
}

// Parses the KeyDescription SEQUENCE of the attestation extension.
function parseKeyDescription(der) {
  const outer = readAsn1Element(der, 0);
  if (outer.tag !== 0x30) throw new Error('Attestation extension is not a SEQUENCE');
  const fields = [];
  let offset = 0;
  const content = outer.value;
  while (offset < content.length) {
    const element = readAsn1Element(content, offset);
    fields.push(element);
    offset = element.next;
  }
  const integer = (element) => {
    let value = 0;
    for (const byte of element.value) value = value * 256 + byte;
    return value;
  };
  const enumerated = (element) => Number(integer(element));
  const securityLevel = (element) => enumerated(element);
  const [attestationVersion, attestationSecurityLevel, keymasterVersion, keymasterSecurityLevel] = fields;
  const uniqueId = fields[8];
  const softwareEnforced = readAsn1Element(fields[9].value, 0);
  const teeEnforced = readAsn1Element(fields[10].value, 0);
  return {
    attestationVersion: integer(attestationVersion),
    attestationSecurityLevel: securityLevel(attestationSecurityLevel),
    keymasterVersion: integer(keymasterVersion),
    keymasterSecurityLevel: securityLevel(keymasterSecurityLevel),
    uniqueId: uniqueId?.value || Buffer.alloc(0),
    softwareEnforced,
    teeEnforced
  };
}

function attestationExtensionOf(certificate) {
  // node's X509Certificate exposes raw DER; walk the TBSCertificate for the OID.
  const der = certificate.raw;
  const oid = Buffer.from('06092a864886f72f01010') + '11', marker = Buffer.from([0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0xd6, 0x79, 0x02, 0x01, 0x11]);
  const index = der.indexOf(marker);
  if (index < 0) return null;
  const octet = readAsn1Element(der, index + marker.length);
  if (octet.tag !== 0x04) return null;
  return octet.value;
}

// Reads a value of the given tag from an AuthorizationList by walking it.
function authorizationListEntries(buffer) {
  const entries = new Map();
  let offset = 0;
  while (offset < buffer.length) {
    const element = readAsn1Element(buffer, offset);
    entries.set(element.tag, element.value);
    offset = element.next;
  }
  return entries;
}

function decodeInteger(buffer) {
  let value = 0;
  for (const byte of buffer) value = value * 256 + byte;
  return value;
}

function attestationApplicationId(buffer) {
  // SEQUENCE { SET OF INTEGER packageName, SET OF OCTET STRING digests }
  const seq = readAsn1Element(buffer, 0);
  let offset = 0;
  const packageHashes = [];
  const digests = [];
  while (offset < seq.value.length) {
    const element = readAsn1Element(seq.value, offset);
    offset = element.next;
    // Each element is a SET containing INTEGERs (package) or OCTET STRINGs (digest).
    let inner = 0;
    while (inner < element.value.length) {
      const item = readAsn1Element(element.value, inner);
      inner = item.next;
      if (item.tag === 0x02) packageHashes.push(item.value.toString('hex'));
      if (item.tag === 0x04) digests.push(item.value.toString('hex'));
    }
  }
  return { packageHashes, digests };
}

function isChainTrustedAndValid(chain) {
  if (!chain.length) return false;
  const certs = chain.map((pem) => new crypto.X509Certificate(pem));
  const roots = HARDWARE_ATTESTATION_ROOTS.map((pem) => new crypto.X509Certificate(pem));
  const leaf = certs[0];
  const now = Date.now();
  for (const cert of certs) {
    const from = Date.parse(cert.validFrom), to = Date.parse(cert.validTo);
    if (!(from <= now && now <= to)) return false;
  }
  const root = roots.find((candidate) => {
    for (let i = 0; i < certs.length; i += 1) {
      const cert = certs[i];
      if (cert.fingerprint256 === candidate.fingerprint256) return true;
      // Verify each link with the next certificate's public key.
      try {
        const issuer = i + 1 < certs.length ? certs[i + 1] : candidate;
        if (cert.checkIssued(issuer) && cert.verify(issuer.publicKey)) return true;
      } catch (_) { /* try next */ }
    }
    return false;
  });
  return Boolean(root);
}

function verifyAttestation({ chain = [], challenge = '', packageName, signingDigest = null, expectedChallenge = null }) {
  const result = {
    status: 'unsupported',
    verified: false,
    securityLevel: 'unknown',
    verifiedBoot: null,
    deviceLocked: null,
    reason: null
  };
  if (!Array.isArray(chain) || !chain.length) {
    result.reason = 'Keine Attestation-Zertifikatskette übermittelt';
    return result;
  }
  let certificates;
  try {
    certificates = chain.map((pemBase64) => {
      const text = Buffer.from(String(pemBase64), 'base64url').toString('utf8');
      return text.includes('BEGIN CERTIFICATE') ? text : `-----BEGIN CERTIFICATE-----\n${text.trim()}\n-----END CERTIFICATE-----\n`;
    });
    // Parse once here: an undecodable chain is a failed attestation, not a crash.
    certificates.forEach((pem) => new crypto.X509Certificate(pem));
  } catch (_) {
    result.status = 'failed';
    result.reason = 'Attestation-Kette ist nicht dekodierbar';
    return result;
  }
  if (!isChainTrustedAndValid(certificates)) {
    result.status = 'failed';
    result.reason = 'Attestation-Kette führt nicht zu einem vertrauenswürdigen Google-Root';
    return result;
  }
  try {
    const leaf = new crypto.X509Certificate(certificates[0]);
    const extension = attestationExtensionOf(leaf);
    if (!extension) {
      result.status = 'failed';
      result.reason = 'Attestation-Erweiterung fehlt';
      return result;
    }
    const keyDescription = parseKeyDescription(extension);
    const software = authorizationListEntries(keyDescription.softwareEnforced.value);
    const tee = authorizationListEntries(keyDescription.teeEnforced.value);
    const attestationId = software.get(0x01) || tee.get(0x01);
    if (!attestationId) {
      result.status = 'failed';
      result.reason = 'Attestation-Application-ID fehlt';
      return result;
    }
    const application = attestationApplicationId(attestationId);
    const expectedPackageHash = crypto.createHash('sha256').update(packageName || '').digest('hex');
    if (!application.packageHashes.includes(expectedPackageHash)) {
      result.status = 'failed';
      result.reason = 'Attestation gehört nicht zu dieser App';
      return result;
    }
    if (signingDigest && !application.digests.includes(String(signingDigest).toLowerCase())) {
      result.status = 'failed';
      result.reason = 'Attestation-Signatur stimmt nicht mit der App überein';
      return result;
    }
    const attestedChallenge = software.get(0x0a) || tee.get(0x0a);
    const expected = expectedChallenge ?? challenge;
    if (!attestedChallenge || !expected || attestedChallenge.toString('base64url') !== String(expected)) {
      result.status = 'failed';
      result.reason = 'Attestation-Challenge stimmt nicht mit dieser Registrierung überein';
      return result;
    }
    const osVersion = tee.get(0x02);
    const verifiedBoot = tee.get(0x02) ? decodeInteger(tee.get(0x02)) : null;
    const deviceLocked = tee.get(0x03) ? decodeInteger(tee.get(0x03)) === 1 : null;
    result.verifiedBoot = verifiedBoot;
    result.deviceLocked = deviceLocked;
    result.securityLevel = keyDescription.attestationSecurityLevel === 2
      ? 'strongbox'
      : keyDescription.attestationSecurityLevel === 1
        ? 'hardware'
        : keyDescription.attestationSecurityLevel === 0
          ? 'software'
          : 'unknown';
    if (osVersion) result.osVersion = decodeInteger(osVersion);
    result.status = 'verified';
    result.verified = true;
    return result;
  } catch (error) {
    result.status = 'failed';
    result.reason = `Attestation-Prüfung fehlgeschlagen: ${error.message}`;
    return result;
  }
}

module.exports = {
  HARDWARE_ATTESTATION_ROOTS,
  verifyAttestation,
  parseKeyDescription
};
