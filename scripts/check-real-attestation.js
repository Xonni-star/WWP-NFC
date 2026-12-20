// Prüft den neuen Parser gegen die echte, vom Samsung SM-S901B ausgestellte
// Attestation-Kette (gespeichert aus der Gerätedatenbank, nicht erfunden).
const fs = require('fs');
const crypto = require('crypto');
const {
  parseKeyDescription,
  readAuthorizationList,
  parseAttestationApplicationId,
  parseRootOfTrust,
  verifyCertificateChain,
  verifyAttestation,
  attestationExtensionOf,
  AUTH_TAG,
  HARDWARE_ATTESTATION_ROOTS
} = require('../server/time-tracking/attestation');

const chain = JSON.parse(fs.readFileSync('/home/xonni/.hermes/profiles/hompage/cache/scratch/real-attestation-chain.json', 'utf8'));
const ders = chain.map((v) => Buffer.from(v, 'base64url'));

// 1. Kettenprüfung gegen die echten Google-Roots.
console.log('chain:', JSON.stringify(verifyCertificateChain(ders)));

// 2. KeyDescription aus dem echten Leaf.
const leaf = new crypto.X509Certificate(ders[0]);
const extension = attestationExtensionOf(leaf);
console.log('extension bytes:', extension && extension.length);
const kd = parseKeyDescription(extension);
console.log('attestationVersion:', kd.attestationVersion, 'securityLevel:', kd.attestationSecurityLevel, 'keyMint:', kd.keyMintVersion, 'kmLevel:', kd.keyMintSecurityLevel);
console.log('challenge length:', kd.attestationChallenge.length, 'challenge:', kd.attestationChallenge.toString('hex').slice(0, 24) + '…');

// 3. AuthorizationLists: echte hoch nummerierte Tags.
const software = readAuthorizationList(kd.softwareEnforced);
const hardware = readAuthorizationList(kd.hardwareEnforced);
console.log('software tags:', [...software.keys()].join(', '));
console.log('hardware tags:', [...hardware.keys()].join(', '));

// 4. App-ID aus [709].
const appIdElement = software.get(AUTH_TAG.ATTESTATION_APPLICATION_ID) || hardware.get(AUTH_TAG.ATTESTATION_APPLICATION_ID);
console.log('application id:', JSON.stringify(parseAttestationApplicationId(appIdElement.value)));

// 5. RootOfTrust aus [704].
const rot = hardware.get(AUTH_TAG.ROOT_OF_TRUST);
console.log('rootOfTrust:', JSON.stringify(parseRootOfTrust(rot.value)));

// 6. Vollständige Prüfung mit der Challenge, die im echten Zertifikat steht.
const result = verifyAttestation({
  chain,
  challenge: kd.attestationChallenge.toString('base64url'),
  packageName: 'com.wachtwerk.timetracking',
  signingDigest: null
});
console.log('verifyAttestation (echte Kette, echte Challenge, ohne Digest):', JSON.stringify(result));

// 7. Negative Kontrolle: falsche Challenge muss scheitern.
const wrong = verifyAttestation({
  chain,
  challenge: Buffer.from('falsche-challenge').toString('base64url'),
  packageName: 'com.wachtwerk.timetracking'
});
console.log('wrong challenge ->', wrong.status, wrong.reason);

// 8. Negative Kontrolle: falscher Paketname muss scheitern.
const wrongPackage = verifyAttestation({
  chain,
  challenge: kd.attestationChallenge.toString('base64url'),
  packageName: 'com.angreifer.app'
});
console.log('wrong package ->', wrongPackage.status, wrongPackage.reason);
