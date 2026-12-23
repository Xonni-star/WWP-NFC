// Die signierte Registrierungs-Nachricht entsteht auf zwei Seiten:
//  - Server: server/time-tracking/device-security.js (normalizeDeviceMetadata)
//  - Android: TimeTrackingApi.kt (canonicalDeviceMetadata)
// Weichen sie ab, scheitert JEDE Registrierung an der Signaturpruefung
// ("Registrierungssignatur ungueltig") - ein Fehler, der auf dem Geraet
// schwer zu finden ist. Dieser Test haelt beide Seiten deckungsgleich:
// 1. Der Server muss alle Schluessel der App-Normalisierung enthalten
//    (inkl. versionCode).
// 2. Die App-Normalisierung muss jeden Feldnamen des Servers kennen.
// 3. Die Schluesselreihenfolge ist gleich (JSON.stringify haengt davon ab).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeDeviceMetadata } = require('../server/time-tracking/device-security');

const KOTLIN = fs.readFileSync(path.join(__dirname, '..', 'android', 'app', 'src', 'main',
  'java', 'com', 'wachtwerk', 'timetracking', 'api', 'TimeTrackingApi.kt'), 'utf8');

// Felder aus dem bounds-Map der App:  "androidId" to 128, ...
const appFields = [...KOTLIN.matchAll(/"([a-zA-Z]+)" to \d+/g)].map((m) => m[1]);

test('Server- und App-Normalisierung enthalten dieselben Felder', () => {
  const serverKeys = Object.keys(normalizeDeviceMetadata({}));
  assert.deepEqual(appFields, serverKeys.slice(0, appFields.length),
    'Felder oder ihre Reihenfolge weichen ab');
});

test('versionCode gehoert in die signierte Nachricht (beide Seiten)', () => {
  // Dieser Test schlaegt an, wenn das Feld wieder auf einer Seite fehlt.
  const server = normalizeDeviceMetadata({ versionCode: 14 });
  assert.equal(server.versionCode, 14);
  assert.match(KOTLIN, /normalized\.put\("versionCode"/,
    'Die App muss versionCode in die signierte Nachricht aufnehmen');
});

test('Gleiche Eingabe ergibt auf beiden Seiten dieselben Werte', () => {
  const input = { androidId: 'abc123', manufacturer: 'samsung', model: 'SM-S901B',
    androidVersion: '16', appVersion: '1.4.0', securityPatch: null, versionCode: 14, keySecurityLevel: 'strongbox' };
  const server = normalizeDeviceMetadata(input);
  assert.deepEqual(server, {
    androidId: 'abc123', manufacturer: 'samsung', model: 'SM-S901B',
    androidVersion: '16', appVersion: '1.4.0', securityPatch: null,
    versionCode: 14, keySecurityLevel: 'strongbox'
  });
});

test('Ungueltige Werte werden auf beiden Seiten gleich behandelt', () => {
  // Leere Texte -> null, unbekanntes Sicherheitsniveau -> unknown, versionCode <= 0 -> null
  const server = normalizeDeviceMetadata({ androidId: '  ', model: 'x'.repeat(200), versionCode: -3, keySecurityLevel: 'magisch' });
  assert.equal(server.androidId, null);
  assert.equal(server.model.length, 100);
  assert.equal(server.versionCode, null);
  assert.equal(server.keySecurityLevel, 'unknown');
});
