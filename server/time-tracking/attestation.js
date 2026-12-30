'use strict';

// =============================================================================
// Serverseitige Prüfung der Android-Key-Attestation
// =============================================================================
//
// Diese Datei prüft die Zertifikatskette eines Terminals und die darin
// enthaltene Attestation-Erweiterung. Grundlage sind die echten Daten eines
// Samsung SM-S901B sowie das offizielle Android-Schema
// (https://source.android.com/docs/security/features/keystore/attestation).
//
// Was geprüft wird (jede Prüfung ist ein Muss-Kriterium):
// 1. Zertifikatskette: jedes Zertifikat gültig, jede Verbindung signiert,
//    Aussteller ist CA, Kette endet in einem gepinnten Google-Root.
// 2. KeyDescription: Feldpositionen und Datentypen nach Schema.
// 3. AttestationChallenge (Feld 4) bytegenau gleich der Server-Nonce.
// 4. AttestationApplicationId: echter Paketname und optional Signatur-Digest.
// 5. RootOfTrust im Hardware-Bereich: Gerät gesperrt, Verified Boot = verified.
//
// Vertrauensmodell:
// - Vertrauenswürdig ist ausschließlich die lokale, gepinnte Root-Liste.
// - Nicht vertrauenswürdig sind Client-Zertifikate, Client-Metadaten und die
//   vom Client gemeldete Sicherheitsstufe. Die Sicherheitsstufe wird daher
//   aus der attestierten KeyDescription übernommen.
// - Nicht prüfbare Ketten werden als `failed` oder `unsupported` gespeichert,
//   niemals als `verified`.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DerReader, TAG_CLASS, UNIVERSAL_TAG } = require('./der');

// Vertrauenswürdige Google-Hardware-Attestation-Roots.
// Quelle: https://android.googleapis.com/attestation/root (Google veröffentlicht
// diese Liste). Gepinnt am 2026-12-20. Ein abgelaufener oder unbekannter Root
// führt zum Fehlschlag (fail closed). Bei Rotation der Roots muss die Datei
// bewusst aktualisiert werden.
const HARDWARE_ATTESTATION_ROOTS = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'attestation-roots.json'), 'utf8')
);

// OID der Attestation-Erweiterung: 1.3.6.1.4.1.11129.2.1.17
const ATTESTATION_OID_DER = Buffer.from('2b06010401d679020111', 'hex');

/**
 * Tag-Nummern der AuthorizationList des Android-Schemas.
 * Wichtig: Viele Felder sind Kontext-Tags mit Nummern > 30 und werden in der
 * High-Tag-Number-Form kodiert (echtes Beispiel: [704] = BF 85 40). Die
 * vollständige Nummer wird ausgewertet, niemals mit 0x1f maskiert.
 */
const AUTH_TAG = Object.freeze({
  PURPOSE: 1,
  ALGORITHM: 2,
  KEY_SIZE: 3,
  DIGEST: 5,
  ORIGIN: 6,
  OS_VERSION: 705,
  OS_PATCHLEVEL: 706,
  ATTESTATION_APPLICATION_ID: 709,
  ROOT_OF_TRUST: 704,
  VENDOR_PATCHLEVEL: 718,
  BOOT_PATCHLEVEL: 719
});

// SecurityLevel ::= ENUMERATED { Software(0), TrustedEnvironment(1), StrongBox(2) }
const SECURITY_LEVELS = Object.freeze({ 0: 'software', 1: 'hardware', 2: 'strongbox' });

// VerifiedBootState ::= ENUMERATED { Verified(0), SelfSigned(1), Unverified(2), Failed(3) }
const VERIFIED_BOOT_STATES = Object.freeze({ 0: 'verified', 1: 'self_signed', 2: 'unverified', 3: 'failed' });

/**
 * Liest die KeyDescription aus dem Inhalt der Attestation-Erweiterung.
 *
 * KeyDescription ::= SEQUENCE {
 *   attestationVersion       INTEGER,
 *   attestationSecurityLevel SecurityLevel,   -- ENUMERATED
 *   keyMintVersion           INTEGER,
 *   keyMintSecurityLevel     SecurityLevel,   -- ENUMERATED
 *   attestationChallenge     OCTET STRING,
 *   uniqueId                 OCTET STRING,
 *   softwareEnforced         AuthorizationList,
 *   hardwareEnforced         AuthorizationList
 * }
 *
 * @param {Buffer} der Inhalt (KeyDescription)
 * @returns {object} ausgelesene Felder; AuthorizationLists als DerReader.
 * @throws {Error} bei falscher Struktur, falschen Datentypen oder Restdaten.
 */
function parseKeyDescription(der) {
  const reader = new DerReader(der).readSequence();
  const attestationVersion = reader.readInteger();
  // SecurityLevel ist laut Schema ENUMERATED (Tag 0x0A), nicht INTEGER.
  const attestationSecurityLevel = reader.readEnumerated();
  const keyMintVersion = reader.readInteger();
  const keyMintSecurityLevel = reader.readEnumerated();
  // Die Challenge steht an Feldposition 4 – nicht in der AuthorizationList.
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

/**
 * Liest eine AuthorizationList in eine Map Tag-Nummer -> Element.
 * Die Map-Schlüssel sind die vollständigen Tag-Nummern (z. B. 704, 709).
 *
 * @param {DerReader} reader Leser über dem AuthorizationList-Inhalt
 * @returns {Map<number, {tagClass:number, constructed:boolean, value:Buffer}>}
 */
function readAuthorizationList(reader) {
  const entries = new Map();
  while (reader.hasMore()) {
    const element = reader.readElement();
    if (element.tagClass !== TAG_CLASS.CONTEXT_SPECIFIC) {
      throw new Error(`unexpected ASN.1 class in AuthorizationList: ${element.tagClass}`);
    }
    if (entries.has(element.tagNumber)) {
      throw new Error(`duplicate AuthorizationList tag ${element.tagNumber}`);
    }
    entries.set(element.tagNumber, element);
  }
  return entries;
}

/**
 * Liest eine AuthorizationList aus ihrem SEQUENCE-Inhalt.
 * @param {Buffer} buffer Inhalt der AuthorizationList-SEQUENCE
 */
function parseAuthorizationList(buffer) {
  const reader = new DerReader(buffer).readSequence();
  return readAuthorizationList(reader);
}

/**
 * AttestationApplicationId ::= SEQUENCE {
 *   package_infos     SET OF AttestationPackageInfo,
 *   signature_digests SET OF OCTET STRING }
 * AttestationPackageInfo ::= SEQUENCE { package_name OCTET STRING, version INTEGER }
 *
 * Der Paketname ist der tatsächliche Name (kein Hash).
 *
 * @param {Buffer} buffer Inhalt des ApplicationId-Elements
 * @returns {{packages: Array<{name:string, version:number}>, digests: string[]}}
 * @throws {Error} bei falscher Verschachtelung oder Restdaten.
 */
function parseAttestationApplicationId(buffer) {
  // Das Element [709] ist implizit getaggt. In der echten Kette ist sein
  // Inhalt ein OCTET STRING, der die ApplicationId-SEQUENCE umschließt
  // (Schema-Eigenheit; andere Geräte liefern die SEQUENCE direkt). Beide
  // Varianten werden akzeptiert, alles andere wird abgelehnt.
  // Aufbau der SEQUENCE:
  //   SET OF AttestationPackageInfo  (je SEQUENCE { OCTET STRING Name, INTEGER Version })
  //   SET OF OCTET STRING            (Signatur-Digests)
  let inner = buffer;
  if (inner.length && inner[0] === 0x04) {
    inner = new DerReader(buffer).readOctetString();
  }
  const seq = new DerReader(inner).readSequence();
  const packages = [];
  const packageSet = seq.readSet();
  while (packageSet.hasMore()) {
    const info = packageSet.readSequence();
    const name = info.readOctetString().toString('utf8');
    const version = info.readInteger();
    if (info.hasMore()) throw new Error('AttestationPackageInfo has unexpected trailing data');
    packages.push({ name, version });
  }
  const digests = [];
  const digestSet = seq.readSet();
  while (digestSet.hasMore()) digests.push(digestSet.readOctetString().toString('hex'));
  if (seq.hasMore()) throw new Error('AttestationApplicationId has unexpected trailing data');
  return { packages, digests };
}

/**
 * RootOfTrust ::= SEQUENCE {
 *   verifiedBootKey   OCTET STRING,
 *   deviceLocked      BOOLEAN,
 *   verifiedBootState VerifiedBootState,   -- ENUMERATED
 *   verifiedBootHash  OCTET STRING OPTIONAL }
 *
 * @param {Buffer} buffer Inhalt des RootOfTrust-Elements
 * @returns {{verifiedBootKey:string, deviceLocked:boolean,
 *   verifiedBootState:number, verifiedBootStateName:string,
 *   verifiedBootHash:string|null}}
 * @throws {Error} bei falschen Datentypen.
 */
function parseRootOfTrust(buffer) {
  const seq = new DerReader(buffer).readSequence();
  const verifiedBootKey = seq.readOctetString();
  // deviceLocked ist laut Schema BOOLEAN, nicht INTEGER.
  const deviceLocked = seq.readBoolean();
  // verifiedBootState ist laut Schema ENUMERATED.
  const verifiedBootState = seq.readEnumerated();
  const verifiedBootHash = seq.hasMore() ? seq.readOctetString() : null;
  if (seq.hasMore()) throw new Error('RootOfTrust has unexpected trailing data');
  return {
    verifiedBootKey: verifiedBootKey.toString('hex'),
    deviceLocked,
    verifiedBootState,
    verifiedBootStateName: VERIFIED_BOOT_STATES[verifiedBootState] || 'unknown',
    verifiedBootHash: verifiedBootHash ? verifiedBootHash.toString('hex') : null
  };
}

/**
 * Sucht die Attestation-Erweiterung rekursiv im DER des Zertifikats.
 * @param {crypto.X509Certificate} certificate
 * @returns {Buffer|null} Inhalt der Erweiterung (KeyDescription)
 */
function attestationExtensionOf(certificate) {
  const find = (buffer) => {
    const reader = new DerReader(buffer);
    while (reader.hasMore()) {
      const element = reader.readElement();
      if (element.tagClass === TAG_CLASS.UNIVERSAL &&
          (element.tagNumber === UNIVERSAL_TAG.SEQUENCE || element.tagNumber === UNIVERSAL_TAG.SET)) {
        const found = find(element.value);
        if (found) return found;
      } else if (element.tagClass === TAG_CLASS.CONTEXT_SPECIFIC && element.constructed) {
        const found = find(element.value);
        if (found) return found;
      } else if (element.tagClass === TAG_CLASS.UNIVERSAL &&
                 element.tagNumber === UNIVERSAL_TAG.OBJECT_IDENTIFIER &&
                 element.value.equals(ATTESTATION_OID_DER)) {
        // Nach der OID folgt der Erweiterungswert als OCTET STRING.
        if (!reader.hasMore()) throw new Error('attestation extension has no value');
        return reader.readElement({
          tagClass: TAG_CLASS.UNIVERSAL, tagNumber: UNIVERSAL_TAG.OCTET_STRING
        }).value;
      }
    }
    return null;
  };
  return find(certificate.raw);
}

/**
 * Prüft alle Verbindungen einer Zertifikatskette und den Abschluss in einem
 * gepinnten Root.
 *
 * @param {Array<string|Buffer>} chain Zertifikate (Leaf zuerst), PEM oder DER
 * @param {number} [now] Prüfzeitpunkt (Millisekunden seit Epoche)
 * @returns {{ok:boolean, reason?:string, root?:string}}
 */
function verifyCertificateChain(chain, now = Date.now()) {
  let certificates;
  try {
    certificates = chain.map((input) => new crypto.X509Certificate(input));
  } catch (_) {
    return { ok: false, reason: 'Zertifikat nicht dekodierbar' };
  }
  if (!certificates.length) return { ok: false, reason: 'Leere Zertifikatskette' };

  for (const certificate of certificates) {
    const from = Date.parse(certificate.validFrom);
    const to = Date.parse(certificate.validTo);
    if (!(from <= now && now <= to)) {
      return { ok: false, reason: `Zertifikat nicht gültig: ${certificate.subject.replace(/\n/g, ', ')}` };
    }
  }

  const roots = HARDWARE_ATTESTATION_ROOTS.map((pem) => new crypto.X509Certificate(pem));
  const last = certificates[certificates.length - 1];
  // Der Root muss aus der lokalen, gepinnten Liste stammen. Client-Zertifikate
  // ersetzen die Liste niemals.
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
    if (!child.checkIssued(issuer)) {
      return { ok: false, reason: `Aussteller passt nicht: ${child.subject.replace(/\n/g, ', ')}` };
    }
    try {
      if (!child.verify(issuer.publicKey)) {
        return { ok: false, reason: `Signatur ungültig für: ${child.subject.replace(/\n/g, ', ')}` };
      }
    } catch (_) {
      return { ok: false, reason: `Signaturprüfung fehlgeschlagen für: ${child.subject.replace(/\n/g, ', ')}` };
    }
    if (!issuer.ca) {
      return { ok: false, reason: `Aussteller ist keine CA: ${issuer.subject.replace(/\n/g, ', ')}` };
    }
  }
  // Das letzte Zertifikat muss ebenfalls vom gepinnten Root ausgestellt sein.
  if (last.fingerprint256 !== root.fingerprint256) {
    try {
      if (!last.checkIssued(root) || !last.verify(root.publicKey)) {
        return { ok: false, reason: 'Letztes Zertifikat ist nicht vom gepinnten Root ausgestellt' };
      }
    } catch (_) {
      return { ok: false, reason: 'Letztes Zertifikat ist nicht vom gepinnten Root ausgestellt' };
    }
  }
  return { ok: true, root: root.subject.replace(/\n/g, ', ') };
}

/**
 * Vollständige Prüfung einer Attestation-Kette.
 *
 * @param {object} options
 * @param {string[]} [options.chain] base64url-kodierte Zertifikate (Leaf zuerst)
 * @param {string} [options.challenge] base64url-kodierte Server-Nonce
 * @param {string} options.packageName erwarteter Android-Paketname
 * @param {string|null} [options.signingDigest] erwarteter SHA-256-Digest (hex)
 * @param {string|null} [options.extraSigningDigest] optional zweiter erlaubter Digest
 * @param {string|null} [options.expectedChallenge] Alias für challenge
 * @param {number} [options.now] Prüfzeitpunkt
 * @returns {{status:'verified'|'failed'|'unsupported', verified:boolean,
 *   securityLevel:string, verifiedBoot:string|null, deviceLocked:boolean|null,
 *   reason:string|null}}
 */
function verifyAttestation({
  chain = [],
  challenge = '',
  packageName,
  signingDigest = null,
  extraSigningDigest = null,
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

  // 1. Dekodierbarkeit der Kette.
  let certificates;
  try {
    certificates = chain.map((value) => Buffer.from(String(value), 'base64url'));
    certificates.forEach((der) => new crypto.X509Certificate(der));
  } catch (_) {
    result.status = 'failed';
    result.reason = 'Attestation-Kette ist nicht dekodierbar';
    return result;
  }

  // 2. Kettenprüfung bis zum gepinnten Root.
  const chainResult = verifyCertificateChain(certificates, now);
  if (!chainResult.ok) {
    result.status = 'failed';
    result.reason = chainResult.reason;
    return result;
  }
  result.root = chainResult.root;

  // 3. Inhaltliche Prüfung der Attestation (fail closed).
  try {
    const leaf = new crypto.X509Certificate(certificates[0]);
    const extension = attestationExtensionOf(leaf);
    if (!extension) throw new Error('Attestation-Erweiterung fehlt');

    const keyDescription = parseKeyDescription(extension);
    const software = readAuthorizationList(keyDescription.softwareEnforced);
    const hardware = readAuthorizationList(keyDescription.hardwareEnforced);

    // 3a. Challenge-Bindung an die Registrierung.
    const expected = expectedChallenge ?? challenge;
    if (!expected) throw new Error('Keine erwartete Challenge angegeben');
    const expectedBytes = Buffer.from(String(expected), 'base64url');
    if (!expectedBytes.length || !keyDescription.attestationChallenge.equals(expectedBytes)) {
      throw new Error('Attestation-Challenge stimmt nicht mit dieser Registrierung überein');
    }

    // 3b. App-Bindung: Paketname und optional Signatur-Digest.
    const applicationElement = software.get(AUTH_TAG.ATTESTATION_APPLICATION_ID) ||
      hardware.get(AUTH_TAG.ATTESTATION_APPLICATION_ID);
    if (!applicationElement) throw new Error('Attestation-Application-ID fehlt');
    const application = parseAttestationApplicationId(applicationElement.value);
    if (!application.packages.some((entry) => entry.name === packageName)) {
      throw new Error('Attestation gehört nicht zu dieser App');
    }
    const allowedDigests = [signingDigest, extraSigningDigest]
      .filter(Boolean)
      .map((value) => String(value).replace(/:/g, '').toLowerCase());
    if (allowedDigests.length && !allowedDigests.some((digest) => application.digests.includes(digest))) {
      throw new Error('Attestation-Signatur stimmt nicht mit der App überein');
    }

    // 3c. RootOfTrust ausschließlich aus dem Hardware-Bereich.
    const rootOfTrustElement = hardware.get(AUTH_TAG.ROOT_OF_TRUST);
    if (!rootOfTrustElement) throw new Error('RootOfTrust fehlt im Hardware-Bereich');
    const rootOfTrust = parseRootOfTrust(rootOfTrustElement.value);
    result.verifiedBoot = rootOfTrust.verifiedBootStateName;
    result.deviceLocked = rootOfTrust.deviceLocked;
    if (!rootOfTrust.deviceLocked) throw new Error('Gerät ist entsperrt (deviceLocked=false)');
    if (rootOfTrust.verifiedBootState !== 0) {
      throw new Error(`Verified Boot ist nicht vertrauenswürdig (${rootOfTrust.verifiedBootStateName})`);
    }
    result.verifiedBootHash = rootOfTrust.verifiedBootHash;

    // 3d. Betriebssystemstand (optional, nur informativ).
    const osVersionElement = hardware.get(AUTH_TAG.OS_VERSION);
    if (osVersionElement) {
      result.osVersion = new DerReader(osVersionElement.value).readInteger();
    }
    const patchElement = hardware.get(AUTH_TAG.OS_PATCHLEVEL);
    if (patchElement) {
      result.securityPatchLevel = new DerReader(patchElement.value).readInteger();
    }

    // 3e. Sicherheitsstufe ausschließlich aus der attestierten KeyDescription.
    result.securityLevel = SECURITY_LEVELS[keyDescription.attestationSecurityLevel] || 'unknown';
    // 3f. App-Version aus der ATTESTIERTEN Application-ID übernehmen (nicht aus
    // den Client-Metadaten): Sie ist der einzige unabhaengig bestaetigte Wert.
    // Ohne dieses Feld faellt die Versionspruefung auf metadata.versionCode
    // zurueck bzw. scheitert bei der Rotation mit "App-Version ist unbekannt".
    const attestedPackage = application.packages.find((entry) => entry.name === packageName);
    if (attestedPackage) result.appVersionCode = attestedPackage.version;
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
  AUTH_TAG,
  SECURITY_LEVELS,
  VERIFIED_BOOT_STATES,
  verifyAttestation,
  verifyCertificateChain,
  parseKeyDescription,
  readAuthorizationList,
  parseAuthorizationList,
  parseAttestationApplicationId,
  parseRootOfTrust,
  attestationExtensionOf
};
