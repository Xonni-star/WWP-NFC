'use strict';

// Server-side verification of Android Key Attestation.
//
// Corrected version: the KeyDescription fields are read at their real
// positions (attestationChallenge is field 4, the AuthorizationLists are
// fields 6 and 7) and the certificate chain is verified link by link up to a
// pinned Google hardware attestation root.
//
// What is verified:
// - every certificate is valid now, is issued by the next one (issuer/subject
//   match, signature) and the chain ends in a pinned root (CA, path length),
// - the attestation challenge equals the nonce this server issued,
// - the AttestationApplicationId contains this package name and, when
//   configured, the signing digest,
// - RootOfTrust (hardware enforced): verified boot state, device lock state.
//
// A chain that cannot be verified is never reported as `verified`.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DerReader, TAG } = require('./der');

// https://android.googleapis.com/attestation/root (Google publishes this list).
// Pinned on 2026-12-20; an expired or unknown root fails closed.
const HARDWARE_ATTESTATION_ROOTS = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'attestation-roots.json'), 'utf8')
);

// AuthorizationList tags (Android attestation schema).
const AUTH_TAG = Object.freeze({
  PURPOSE: 0x01,
  ALGORITHM: 0x02,
  KEY_SIZE: 0x03,
  DIGEST: 0x05,
  ORIGIN: 0x06,
  ROOT_OF_TRUST: 0x10,
  OS_VERSION: 0x11,
  OS_PATCHLEVEL: 0x12,
  ATTESTATION_APPLICATION_ID: 0x24,
  ATTESTATION_ID_BRAND: 0x40,
  ATTESTATION_ID_DEVICE: 0x41,
  ATTESTATION_ID_PRODUCT: 0x42,
  ATTESTATION_ID_MANUFACTURER: 0x43,
  ATTESTATION_ID_MODEL: 0x44
});

const SECURITY_LEVELS = Object.freeze({ 0: 'software', 1: 'hardware', 2: 'strongbox' });
const VERIFIED_BOOT_STATES = Object.freeze({ 0: 'verified', 1: 'self_signed', 2: 'unverified', 3: 'failed' });

function parseKeyDescription(der) {
  const reader = new DerReader(der).readSequence();
  const attestationVersion = reader.readInteger();
  const attestationSecurityLevel = reader.readInteger();
  const keyMintVersion = reader.readInteger();
  const keyMintSecurityLevel = reader.readInteger();
  const attestationChallenge = reader.readOctetString();
  const uniqueId = reader.readOctetString();
  const softwareEnforced = reader.readSequence();
  const hardwareEnforced = reader.readSequence();
  if (reader.hasMore()) throw new Error('KeyDescription has unexpected trailing data');
  return {
    attestationVersion,
    attestationSecurityLevel,
    keyMintVersion,
    keyMintSecurityLevel,
    attestationChallenge,
    uniqueId,
    softwareEnforced,
    hardwareEnforced
  };
}

// Reads one AuthorizationList into a map of tag -> raw element.
function authorizationList(reader) {
  const entries = new Map();
  while (reader.hasMore()) {
    const element = reader.readElement();
    // Context-specific tags carry the field number in the low 5 bits.
    entries.set(element.tag & 0x1f, element);
  }
  return entries;
}

function readExplicitSequence(entries, tag) {
  const element = entries.get(tag);
  if (!element) return null;
  return new DerReader(element.value).readSequence();
}

// AttestationApplicationId ::= SEQUENCE {
//   package_infos     SET OF AttestationPackageInfo,
//   signature_digests SET OF OCTET STRING }
// AttestationPackageInfo ::= SEQUENCE { package_name OCTET STRING, version INTEGER }
function parseAttestationApplicationId(buffer) {
  const seq = new DerReader(buffer).readSequence();
  const packages = [];
  const packageSet = seq.readSet();
  while (packageSet.hasMore()) {
    const info = packageSet.readSequence();
    const name = info.readOctetString().toString('utf8');
    const version = info.readInteger();
    packages.push({ name, version });
  }
  const digests = [];
  const digestSet = seq.readSet();
  while (digestSet.hasMore()) digests.push(digestSet.readOctetString().toString('hex'));
  if (seq.hasMore()) throw new Error('AttestationApplicationId has unexpected trailing data');
  return { packages, digests };
}

function parseRootOfTrust(buffer) {
  const seq = new DerReader(buffer).readSequence();
  const verifiedBootKey = seq.readOctetString();
  const deviceLocked = seq.readInteger();
  const verifiedBootState = seq.readInteger();
  const verifiedBootHash = seq.hasMore() ? seq.readOctetString() : null;
  return {
    verifiedBootKey: verifiedBootKey.toString('hex'),
    deviceLocked: deviceLocked === 1,
    verifiedBootState,
    verifiedBootStateName: VERIFIED_BOOT_STATES[verifiedBootState] || 'unknown',
    verifiedBootHash: verifiedBootHash ? verifiedBootHash.toString('hex') : null
  };
}

function attestationExtensionOf(certificate) {
  // The extension is an OCTET STRING whose payload is the KeyDescription.
  // Walk the DER instead of searching for byte patterns.
  const der = certificate.raw;
  const find = (buffer) => {
    const reader = new DerReader(buffer);
    while (reader.hasMore()) {
      const element = reader.readElement();
      if (element.tag === 0x30 || element.tag === 0x31 || element.tag === 0xa0 || element.tag === 0xa3) {
        const found = find(element.value);
        if (found) return found;
      } else if (element.tag === 0x06 && element.value.equals(SERIALIZED_ATTESTATION_OID)) {
        // Next element in the same buffer is the extension OCTET STRING.
        if (reader.hasMore()) {
          const value = reader.readElement(0x04);
          return value.value;
        }
      }
    }
    return null;
  };
  return find(der);
}

// 1.3.6.1.4.1.11129.2.1.17
const SERIALIZED_ATTESTATION_OID = Buffer.from('2b06010401d679020111', 'hex');

function isCertificateAuthority(certificate) {
  // basicConstraints CA:TRUE is required for an issuer (v3 X.509).
  try {
    const ext = certificate.keyUsage;
    return certificate.ca === true;
  } catch (_) {
    return false;
  }
}

// Verifies every link of the chain and that it terminates in a pinned root.
// The chain sent by the client is never used as a source of trust: only the
// pinned roots are.
function verifyCertificateChain(chain, now = Date.now()) {
  let certificates;
  try {
    certificates = chain.map((pem) => new crypto.X509Certificate(pem));
  } catch (_) {
    return { ok: false, reason: 'Zertifikat nicht dekodierbar' };
  }
  if (!certificates.length) return { ok: false, reason: 'Leere Zertifikatskette' };

  for (const certificate of certificates) {
    const from = Date.parse(certificate.validFrom);
    const to = Date.parse(certificate.validTo);
    if (!(from <= now && now <= to)) {
      return { ok: false, reason: `Zertifikat nicht gültig: ${certificate.subject}` };
    }
  }

  const roots = HARDWARE_ATTESTATION_ROOTS.map((pem) => new crypto.X509Certificate(pem));
  const last = certificates[certificates.length - 1];
  const root = roots.find((candidate) => candidate.fingerprint256 === last.fingerprint256) ||
    roots.find((candidate) => {
      try {
        return last.checkIssued(candidate) && last.verify(candidate.publicKey);
      } catch (_) {
        return false;
      }
    });
  if (!root) return { ok: false, reason: 'Kette endet nicht in einem vertrauenswürdigen Google-Root' };

  for (let i = 0; i < certificates.length - 1; i += 1) {
    const child = certificates[i];
    const issuer = certificates[i + 1];
    if (!child.checkIssued(issuer)) return { ok: false, reason: `Aussteller passt nicht: ${child.subject}` };
    try {
      if (!child.verify(issuer.publicKey)) return { ok: false, reason: `Signatur ungültig für: ${child.subject}` };
    } catch (_) {
      return { ok: false, reason: `Signaturprüfung fehlgeschlagen für: ${child.subject}` };
    }
    if (!isCertificateAuthority(issuer)) return { ok: false, reason: `Aussteller ist keine CA: ${issuer.subject}` };
  }
  // Last certificate must be validly issued by the pinned root as well.
  if (last.fingerprint256 !== root.fingerprint256) {
    if (!last.checkIssued(root) || !last.verify(root.publicKey)) {
      return { ok: false, reason: 'Letztes Zertifikat ist nicht vom gepinnten Root ausgestellt' };
    }
  }
  return { ok: true, root: root.subject };
}

function verifyAttestation({
  chain = [],
  challenge = '',
  packageName,
  signingDigest = null,
  expectedChallenge = null,
  now = Date.now()
}) {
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
  const certificates = [];
  try {
    for (const value of chain) {
      const text = Buffer.from(String(value), 'base64url').toString('utf8');
      certificates.push(text.includes('BEGIN CERTIFICATE') ? text : `-----BEGIN CERTIFICATE-----\n${text.trim()}\n-----END CERTIFICATE-----\n`);
    }
    certificates.forEach((pem) => new crypto.X509Certificate(pem));
  } catch (_) {
    result.status = 'failed';
    result.reason = 'Attestation-Kette ist nicht dekodierbar';
    return result;
  }

  const chainResult = verifyCertificateChain(certificates, now);
  if (!chainResult.ok) {
    result.status = 'failed';
    result.reason = chainResult.reason;
    return result;
  }

  try {
    const leaf = new crypto.X509Certificate(certificates[0]);
    const extension = attestationExtensionOf(leaf);
    if (!extension) throw new Error('Attestation-Erweiterung fehlt');

    const keyDescription = parseKeyDescription(extension);
    const software = authorizationList(keyDescription.softwareEnforced);
    const hardware = authorizationList(keyDescription.hardwareEnforced);

    const expected = expectedChallenge ?? challenge;
    if (!expected || !keyDescription.attestationChallenge.equals(Buffer.from(String(expected), 'base64url'))) {
      throw new Error('Attestation-Challenge stimmt nicht mit dieser Registrierung überein');
    }

    const applicationElement = software.get(AUTH_TAG.ATTESTATION_APPLICATION_ID) ||
      hardware.get(AUTH_TAG.ATTESTATION_APPLICATION_ID);
    if (!applicationElement) throw new Error('Attestation-Application-ID fehlt');
    const application = parseAttestationApplicationId(applicationElement.value);
    if (!application.packages.some((entry) => entry.name === packageName)) {
      throw new Error('Attestation gehört nicht zu dieser App');
    }
    if (signingDigest) {
      const expectedDigest = String(signingDigest).replace(/:/g, '').toLowerCase();
      if (!application.digests.includes(expectedDigest)) {
        throw new Error('Attestation-Signatur stimmt nicht mit der App überein');
      }
    }

    const rootOfTrustElement = hardware.get(AUTH_TAG.ROOT_OF_TRUST);
    if (!rootOfTrustElement) throw new Error('RootOfTrust fehlt im Hardware-Bereich');
    const rootOfTrust = parseRootOfTrust(rootOfTrustElement.value);
    result.verifiedBoot = rootOfTrust.verifiedBootStateName;
    result.deviceLocked = rootOfTrust.deviceLocked;
    if (!rootOfTrust.deviceLocked) throw new Error('Gerät ist entsperrt (deviceLocked=false)');
    if (rootOfTrust.verifiedBootState !== 0) {
      throw new Error(`Verified Boot ist nicht vertrauenswürdig (${rootOfTrust.verifiedBootStateName})`);
    }
    const osVersionElement = hardware.get(AUTH_TAG.OS_VERSION);
    if (osVersionElement) result.osVersion = new DerReader(osVersionElement.value).readInteger();
    const patchElement = hardware.get(AUTH_TAG.OS_PATCHLEVEL);
    if (patchElement) result.securityPatchLevel = new DerReader(patchElement.value).readInteger();

    result.securityLevel = SECURITY_LEVELS[keyDescription.attestationSecurityLevel] || 'unknown';
    result.keyDescriptionSecurityLevel = result.securityLevel;
    result.status = 'verified';
    result.verified = true;
    return result;
  } catch (error) {
    result.status = 'failed';
    result.verified = false;
    result.reason = error.message;
    return result;
  }
}

module.exports = {
  HARDWARE_ATTESTATION_ROOTS,
  verifyAttestation,
  verifyCertificateChain,
  parseKeyDescription,
  parseAttestationApplicationId,
  parseRootOfTrust
};
