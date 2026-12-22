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
  const code = api.slice(start, start + 1800);
  assert.match(code, /identity\.finishRotation\(\)/);
  assert.match(code, /identity\.abortRotation\(\)/);
});
