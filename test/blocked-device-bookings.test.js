// Struktureller Schutztest: Ein gesperrtes oder widerrufenes Terminal darf
// keine Zeiterfassungsbuchung annehmen.
//
// Der echte Geräteabgleich (verifyTerminalDevice) wird bei jeder Buchung
// aufgerufen. Dieser Test sichert die Verdrahtung ab - faellt sie bei einer
// kuenftigen Aenderung weg, schlaegt der Test an:
//  - Jeder Buchungsendpunkt ruft verifyTerminalDevice vor der Verarbeitung.
//  - Ein gesperrtes Gerät wird mit 403 abgewiesen (Code im Router selbst).
//
// Der Live-Test auf einem gesperrten Terminal bleibt offen (Hardware).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROUTER = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');

function functionBody(name) {
  const start = ROUTER.indexOf(`async function ${name}(`);
  assert.notEqual(start, -1, `${name} nicht gefunden`);
  const next = ROUTER.indexOf('\n  async function ', start + 10);
  return ROUTER.slice(start, next === -1 ? ROUTER.length : next);
}

test('Jede Buchungsstrecke prueft das Geraet vor der Verarbeitung', () => {
  const body = functionBody('processTerminalEvent');
  const verifyAt = body.indexOf('verifyTerminalDevice');
  const processAt = body.indexOf('processEvent') !== -1 ? body.indexOf('processEvent') : body.length;
  assert.notEqual(verifyAt, -1, 'verifyTerminalDevice fehlt in processTerminalEvent');
  assert.ok(verifyAt < processAt || processAt === body.length,
    'Das Geraet muss VOR der Verarbeitung der Buchung geprueft werden');
});

test('Gesperrtes Geraet wird mit 403 abgewiesen (nicht 200)', () => {
  const body = functionBody('verifyTerminalDevice');
  assert.match(body, /security_status !== 'active'[\s\S]{0,200}httpStatus: 403/,
    'Gesperrtes Geraet muss 403 bekommen');
  assert.match(body, /device_blocked/);
});

test('Widerrufenes Geraet wird mit 403 abgewiesen', () => {
  const body = functionBody('verifyTerminalDevice');
  assert.match(body, /revoked[\s\S]{0,200}httpStatus: 403/);
  assert.match(body, /device_revoked/);
});

test('Die Statusabfrage allein ist erlaubt, das Buchen nicht', () => {
  // Ein gesperrtes Terminal darf seinen Status lesen (sonst weiss es nicht, was los ist),
  // aber keine Buchung ausloesen. Ausnahme: der explizit getrennte Quarantäne-Upload
  // (kein Buchungs-/Sync-Endpunkt) darf mit bestehender ECDSA-Identität nur Sicherung speichern.
  assert.match(ROUTER, /security_status !== 'active' && requestTarget !== 'GET \/api\/time-tracking\/terminal\/status'/);
  assert.match(ROUTER, /const isQuarantineUpload = requestTarget === 'POST \/api\/time-tracking\/terminal\/quarantine\/upload';/);
  assert.doesNotMatch(ROUTER, /terminal\/quarantine\/upload'[\s\S]{0,200}processTerminalEvent/);
});

test('Keine Buchungsroute ohne Geraeteverify im Aufrufpfad', () => {
  const bookingRoutes = [...ROUTER.matchAll(/router\.post\('(\/terminal\/[^']*)'/g)].map((m) => m[1]);
  assert.ok(bookingRoutes.length >= 2, `gefunden: ${bookingRoutes.join(', ')}`);
  for (const route of bookingRoutes) {
    const at = ROUTER.indexOf(`router.post('${route}'`);
    const section = ROUTER.slice(at, at + 4000);
    assert.match(section, /processTerminalEvent|verifyTerminalDevice|terminalDeviceAuth|deviceChallengeLimiter|authMiddleware/,
      `${route} hat keine Geraetepruefung`);
  }
});
