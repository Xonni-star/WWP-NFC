'use strict';

// Schlüsselrotation: Ein registriertes Terminal erneuert seinen Keystore-
// Schlüssel, ohne Geräte-ID, Objektzuordnung oder Freigabe zu verlieren.
//
// Regeln:
//  - Der Wechsel wird vom BESTEHENDEN Geräteschlüssel autorisiert (Signatur der
//    Anfrage über terminalDeviceAuth).
//  - Die neue Attestation wird gegen eine frische, gerätegebundene Challenge
//    geprüft (bytegenau), samt Signatur-Digest und App-Version.
//  - Erst dann wird der öffentliche Schlüssel atomar ersetzt und die Challenge
//    verbraucht. Ein Fehlschlag lässt den alten Schlüssel gültig.
//  - Jede Rotation landet im Audit-Log; eine Challenge ist nur einmal nutzbar.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const router = fs.readFileSync(path.join(repo, 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
const api = fs.readFileSync(path.join(repo, 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking', 'api', 'TimeTrackingApi.kt'), 'utf8');
const identity = fs.readFileSync(path.join(repo, 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking', 'auth', 'DeviceIdentity.kt'), 'utf8');

function rotationRoute() {
  const start = router.indexOf("router.post('/terminal/key/rotate'");
  assert.ok(start > 0, 'Rotationsroute fehlt');
  return router.slice(start, start + 6000);
}

test('Server: Rotation nur für aktive Geräte mit bestehendem Schlüssel', () => {
  const code = rotationRoute();
  assert.match(code, /terminalDeviceAuth/);
  assert.match(code, /security_status !== 'active'/);
  assert.match(code, /device_not_active/);
});

test('Server: neue Attestation wird bytegenau gegen die Rotations-Challenge geprüft', () => {
  const code = rotationRoute();
  assert.match(code, /purpose='attestation'/);
  assert.match(code, /challenge: challenge\.nonce/);
  assert.match(code, /expectedChallenge: challenge\.nonce/);
  assert.match(code, /rotation_attestation_failed/);
});

test('Server: Signatur-Digest und App-Version werden geprüft', () => {
  const code = rotationRoute();
  assert.match(code, /signingDigest: process\.env\.ANDROID_SIGNING_SHA256/);
  assert.match(code, /checkAndroidVersion/);
});

test('Server: Wechsel ist atomar, die Challenge wird verbraucht und protokolliert', () => {
  const code = rotationRoute();
  assert.match(code, /UPDATE time_tracking_devices SET public_key_pem=\$2/);
  assert.match(code, /UPDATE time_tracking_device_auth_challenges SET consumed_at=now\(\)/);
  assert.match(code, /time_tracking_device_key_rotated/);
  assert.match(code, /ROLLBACK/);
});

test('Server: Geräte-ID und Freigabe bleiben erhalten (nur der Schlüssel ändert sich)', () => {
  const code = rotationRoute();
  // Keine Löschung oder Neuanlage des Geräts, kein Wechsel von ID/Freigabe.
  assert.doesNotMatch(code, /DELETE FROM time_tracking_devices/);
  assert.doesNotMatch(code, /INSERT INTO time_tracking_devices/);
  assert.doesNotMatch(code, /security_status=\$/);
});

test('Android: neuer Schlüssel unter eigenem Alias, alter bleibt bis zur Bestätigung', () => {
  assert.match(identity, /rotationAlias/);
  assert.match(identity, /fun createRotationKey/);
  assert.match(identity, /fun finishRotation/);
  assert.match(identity, /fun abortRotation/);
  // Erst nach Serverantwort wird der neue Schlüssel übernommen.
  const start = api.indexOf('fun rotateDeviceKey');
  // Bis zur naechsten oeffentlichen Funktion lesen; die interne
  // rotateDeviceKeyInternal muess mit einbezogen sein, weil dort die
  // finish/abort-Aufrufe stehen.
  const next = api.indexOf('fun terminalStatus', start);
  const code = api.slice(start, next === -1 ? api.length : next);
  assert.match(code, /identity\.finishRotation\(\)/);
  assert.match(code, /identity\.abortRotation\(\)/);
});

// --- Echter Ablauf statt Quellcode-Suche -------------------------------------
// Die folgenden Tests pruefen das Verhalten mit echten Funktionen. Der alte
// Quellcode-Test oben haette den Fehler "App-Version ist unbekannt" bei der
// Rotation NICHT entdeckt (er prueft nur, dass checkAndroidVersion vorkommt).

test('Verhalten: attestierte App-Version wird aus der Attestation uebernommen', () => {
  // Die ApplicationId enthaelt den versionCode - attestation.js muss ihn als
  // appVersionCode zurueckgeben, sonst faellt die Pruefung auf Client-Angaben zurueck.
  const { parseAttestationApplicationId } = require('../server/time-tracking/attestation');
  const derLen = (n) => (n < 128 ? Buffer.from([n]) : Buffer.from([0x81, n]));
  const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
  const seq = (...p) => tlv(0x30, Buffer.concat(p));
  const set = (...p) => tlv(0x31, Buffer.concat(p));
  const octet = (s) => tlv(0x04, Buffer.from(s, 'utf8'));
  const integer = (n) => tlv(0x02, Buffer.from([n]));
  const app = seq(set(seq(octet('com.wachtwerk.timetracking'), integer(14))), set(octet('ab'.repeat(32))));
  const parsed = parseAttestationApplicationId(app);
  assert.equal(parsed.packages.find((p) => p.name === 'com.wachtwerk.timetracking').version, 14);
  // Und der Code in attestation.js uebernimmt diesen Wert in das Ergebnis.
  const attestation = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'attestation.js'), 'utf8');
  assert.match(attestation, /result\.appVersionCode\s*=/);
});

test('Verhalten: Versionspruefung mit attestierter Version besteht', () => {
  const { checkAndroidVersion } = require('../server/time-tracking/production-config');
  assert.equal(checkAndroidVersion(undefined).ok, false);
  assert.equal(checkAndroidVersion(undefined).code, 'app_version_unknown');
  // Mindestversion des Servers (MIN_ANDROID_VERSION_CODE) ist 13.
  assert.equal(checkAndroidVersion(12).ok, false);
  assert.equal(checkAndroidVersion(13).ok, true);
});

test('Verhalten: Rotation sendet die App-Version mit', () => {
  // Bei der Rotation gibt es keine Attestation-Auswertung im Klienten, also
  // muss die App den versionCode selbst mitsenden - sonst scheitert die Rotation.
  const kt = fs.readFileSync(path.join(__dirname, '..', 'android', 'app', 'src', 'main',
    'java', 'com', 'wachtwerk', 'timetracking', 'api', 'TimeTrackingApi.kt'), 'utf8');
  const rotation = kt.slice(kt.indexOf('fun rotateDeviceKey'), kt.indexOf('fun terminalStatus'));
  assert.match(rotation, /versionCode/, 'Rotation muss versionCode mitsenden');
});

test('Verhalten: Kein Rueckfall auf Client-Angaben bei geprueffter Attestation', () => {
  // Die Versionspruefung darf die Client-Angabe nur bei status 'unsupported'
  // verwenden. Ein Client, der eine alte Version als aktuell ausgibt, darf
  // nicht durchkommen, wenn die Attestation geprueft wurde.
  const router = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  // Registrierung und Rotation duerfen die Client-Angabe nur bei status
  // 'unsupported' verwenden. Je nach Debug-Freigabe kann die Auswertung unter
  // einem anderen Variablennamen liegen; beide Namen muessen ausschliesslich
  // den expliziten Unsupported-Fall pruefen.
  const unsupportedChecks = [...router.matchAll(/(?:attestationResult|attestationForVersion)\.status === 'unsupported'/g)];
  assert.ok(unsupportedChecks.length >= 2, `Registrierung und Rotation muessen den Rueckfall ausdruecklich begrenzen (gefunden: ${unsupportedChecks.length})`);
  assert.equal(/checkAndroidVersion\((?:attestationResult|attestationForVersion)\.appVersionCode \?\? /.test(router), false,
    'Kein ??-Rueckfall auf Client-Angaben mehr');
  assert.match(router, /app_version_unattested/);
});
