'use strict';
// Fixtures für die Quarantäne-Browsertests (nur Testdatenbank).
//
// Erzeugt synthetische Sites/Geräte/Datensätze über den echten
// Upload-Endpunkt mit Gerätesignatur/Challenge und belegt gezielt Zustände
// durch serverseitige Entscheidungen. Keine Produktionsdaten, keine
// echten Mitarbeiterdaten.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { totpCode } = require('../../server/totp');
const { authChallengeMessage } = require('../../server/time-tracking/device-security');

const KEY_FILE = '/tmp/p11-quarantine-device-keys.json';
const REASON = 'Prüfung über Inhalt, Sequenz und Zeitstempel konsistent';
const PASSWORD = process.env.EXPORT_PASSWORD || 'Quarantane-Export-2026!';

function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envFile = process.env.BROWSER_TEST_ENV || '/tmp/p11-browsertest.env';
  const raw = fs.readFileSync(envFile, 'utf8');
  const line = raw.split('\n').find((l) => l.startsWith('DATABASE_URL='));
  if (!line) throw new Error('DATABASE_URL fehlt');
  return line.slice('DATABASE_URL='.length).replace(/^'|'$/g, '');
}

function loadKeys() {
  if (fs.existsSync(KEY_FILE)) {
    try { return JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')); } catch (_) { /* neu erzeugen */ }
  }
  const keys = {};
  for (const site of ['s1', 's2']) {
    const key = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    keys[site] = {
      privateKey: key.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKeyPem: key.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    };
  }
  fs.writeFileSync(KEY_FILE, JSON.stringify(keys, null, 2), { mode: 0o600 });
  return keys;
}

function signMessage(privateKey, message) {
  return crypto.sign('sha256', Buffer.from(message), { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
}

function sha256(value) { return crypto.createHash('sha256').update(String(value)).digest('hex'); }

function deviceChallenge(baseUrl, device, method, targetPath, rawBody) {
  const bodyHash = sha256(rawBody);
  return fetch(`${baseUrl}/api/time-tracking/terminal/auth/challenge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-id': device.id },
    body: JSON.stringify({ method, path: targetPath, bodyHash })
  }).then(async (res) => {
    const challenge = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Challenge fehlgeschlagen: ${JSON.stringify(challenge)}`);
    const message = authChallengeMessage({
      challengeId: `${challenge.challengeId}:${challenge.nonce}`,
      method,
      path: targetPath,
      bodyHash
    });
    return {
      'x-device-id': device.id,
      'x-device-challenge': challenge.challengeId,
      'x-device-signature': signMessage(device.privateKey, message)
    };
  });
}

async function upload(baseUrl, device, records) {
  const rawBody = JSON.stringify({ records });
  const headers = await deviceChallenge(baseUrl, device, 'POST', '/api/time-tracking/terminal/quarantine/upload', rawBody);
  const res = await fetch(`${baseUrl}/api/time-tracking/terminal/quarantine/upload`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: rawBody
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

function quarantineRecord(operationId, deviceId, sequenceNo, overrides = {}) {
  const base = {
    operationId,
    deviceId,
    sequenceNo,
    status: 'pending',
    payload: {
      operationId,
      deviceId,
      sequenceNo,
      eventType: 'check_in',
      clientTime: '2026-12-01T06:00:00.000Z',
      note: `QUAR-TEST-MARKER-${operationId}`
    },
    createdAt: Date.parse('2026-12-01T06:00:00.000Z'),
    lastAttemptAt: Date.parse('2026-12-01T06:01:00.000Z'),
    serverStatus: 'rejected',
    errorCode: 'DEVICE_OFFLINE',
    verificationNotes: 'offline gesichert'
  };
  return { ...base, ...overrides, payload: { ...base.payload, ...(overrides.payload || {}) } };
}

function cookieFrom(res) {
  const cookies = res.headers.getSetCookie?.() || [];
  const sid = cookies.find((c) => c.startsWith('ww_sid='));
  if (!sid) throw new Error('Keine Sitzungscookie erhalten');
  return sid.split(';')[0];
}

async function login(baseUrl, email, password) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Login fehlgeschlagen (${res.status}): ${data.error || ''}`);
  let sessionRes = res;
  let sessionData = data;
  if (data.totpRequired === 'setup' || data.totpRequired === 'verify') {
    const csrf = data.csrfToken;
    if (data.totpRequired === 'setup') {
      const setup = await fetch(`${baseUrl}/api/auth/totp/setup`, { headers: { 'x-csrf-token': csrf, cookie: cookieFrom(res) } }).then((r) => r.json().catch(() => ({})));
      if (!setup.secret) throw new Error('TOTP-Setup fehlgeschlagen');
      const verify = await fetch(`${baseUrl}/api/auth/totp/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf, cookie: cookieFrom(res) },
        body: JSON.stringify({ code: totpCode(setup.secret) })
      });
      if (!verify.ok) throw new Error('TOTP-Verifizierung (Setup) fehlgeschlagen');
      sessionRes = verify;
    } else {
      const db = new Client({ connectionString: databaseUrl() });
      await db.connect();
      let secret = null;
      try {
        const { rows } = await db.query('SELECT totp_secret FROM users WHERE lower(email)=$1', [email.toLowerCase()]);
        secret = rows[0]?.totp_secret || null;
      } finally { await db.end(); }
      if (!secret) throw new Error('Kein TOTP-Secret für ' + email);
      let ok = false;
      for (let attempt = 0; attempt < 4 && !ok; attempt += 1) {
        const verify = await fetch(`${baseUrl}/api/auth/totp/verify`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrf, cookie: cookieFrom(res) },
          body: JSON.stringify({ code: totpCode(secret) })
        });
        if (verify.ok) { sessionRes = verify; ok = true; break; }
        await new Promise((r) => setTimeout(r, 31000));
      }
      if (!ok) throw new Error('TOTP-Verifizierung fehlgeschlagen');
    }
    // Nach TOTP liegt die Sitzung in der Sitzungscookie der Login-Antwort;
    // CSRF/User aus Bootstrap holen.
    let cookie;
    try { cookie = cookieFrom(sessionRes); } catch (_) { cookie = cookieFrom(res); }
    const boot = await fetch(`${baseUrl}/api/bootstrap`, { headers: { cookie } });
    const bootData = await boot.json().catch(() => ({}));
    if (!boot.ok || !bootData.csrfToken) throw new Error('Sitzung nach TOTP nicht angemeldet');
    return { cookie, csrf: bootData.csrfToken, user: bootData.user };
  }
  return { cookie: cookieFrom(res), csrf: data.csrfToken, user: data.user };
}

async function authed(baseUrl, client, method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { cookie: client.cookie, 'x-csrf-token': client.csrf, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) { json = text; }
  return { status: res.status, body: json, headers: res.headers };
}

async function decide(baseUrl, client, id, action, reason = REASON) {
  return authed(baseUrl, client, 'POST', `/api/time-tracking/quarantine/${id}/decision`, { action, reason });
}

async function ensureFixtures({ baseUrl, runId }) {
  const db = new Client({ connectionString: databaseUrl() });
  await db.connect();
  const keys = loadKeys();
  const admin = await login(baseUrl, process.env.ADMIN_EMAIL || 'admin@wwp-test.local', process.env.TEST_BROWSER_PASSWORD || process.env.ADMIN_PASSWORD || process.env.TEST_DATA_PASSWORD || 'Wachtwerk-Test-2026!');

  // Objekt-Bereich der Objektleitung (Server liest die Scope aus den Coverages).
  await db.query(
    `INSERT INTO coverages (id,user_id,site_id,from_date,to_date,data)
     VALUES ('cov-p11-lead-s1','u3','s1',DATE '2000-01-01',DATE '2100-12-31',$1::jsonb)
     ON CONFLICT (id) DO UPDATE SET user_id=EXCLUDED.user_id, site_id=EXCLUDED.site_id`,
    [JSON.stringify({ userId: 'u3', siteId: 's1', from: '2000-01-01', to: '2100-12-31' })]
  );

  const devices = {};
  for (const site of ['s1', 's2']) {
    const id = `dev-p11-${site}-${runId}`;
    await db.query(
      `INSERT INTO time_tracking_devices
         (id,name,site_id,status,activation_status,security_status,public_key_pem,legacy_auth_allowed,registered_at,approved_at,created_at,updated_at)
       VALUES ($1,$2,$3,'active','active','active',$4,false,now(),now(),now(),now())
       ON CONFLICT (id) DO UPDATE SET public_key_pem=EXCLUDED.public_key_pem, site_id=EXCLUDED.site_id, security_status='active'`,
      [id, `Quarantäne-Testterminal ${site}`, site, keys[site].publicKeyPem]
    );
    devices[site] = { id, privateKey: crypto.createPrivateKey(keys[site].privateKey) };
  }

  const make = (operationId, site) => quarantineRecord(operationId, devices[site].id, 1);

  const op = (name) => `${runId}-${name}`;
  // Neue Datensätze (Status nach Upload: "validated").
  const uploads = {};
  for (const name of [
    'ui', 'ui-reject', 'noreason', 'review', 'approved',
    'completed', 'failed', 's2-fresh'
  ]) {
    const operationId = op(name);
    const site = name === 's2-fresh' ? 's2' : 's1';
    const res = await upload(baseUrl, devices[site], [make(operationId, site)]);
    if (res.status !== 200) throw new Error(`Upload ${operationId} fehlgeschlagen: ${res.status} ${JSON.stringify(res.body)}`);
    uploads[name] = res.body.receipts[0];
  }

  // Integritätskonflikt: gleiche Operation-ID, abweichender Inhalt.
  const conflictOriginal = make(op('conflict'), 's1');
  const conflictRes = await upload(baseUrl, devices.s1, [conflictOriginal]);
  if (conflictRes.status !== 200) throw new Error('Conflict-Upload fehlgeschlagen');
  const altered = quarantineRecord(op('conflict'), devices.s1.id, 1, {
    payload: { ...conflictOriginal.payload, eventType: 'break_start', note: `QUAR-TEST-MARKER-ALTERED-${runId}` }
  });
  const conflict = await upload(baseUrl, devices.s1, [altered]);
  if (conflict.status !== 200) throw new Error('Conflict-Upload fehlgeschlagen');
  uploads['conflict'] = conflict.body.receipts[0];

  const id = (name) => uploads[name]?.quarantineId;

  // Zustände serverseitig vorbelegen (admin).
  const step = async (name, action, expected) => {
    const res = await decide(baseUrl, admin, id(name), action);
    if (res.status !== 200) throw new Error(`Entscheidung ${action} auf ${name} fehlgeschlagen: ${res.status} ${JSON.stringify(res.body)}`);
    if (expected && res.body.quarantineStatus !== expected) {
      throw new Error(`Unerwarteter Zustand für ${name}: ${res.body.quarantineStatus} (erwartet ${expected})`);
    }
    return res.body;
  };

  await step('review', 'start_review', 'in_review');
  await step('approved', 'start_review', 'in_review');
  await step('approved', 'approve', 'approved_for_manual_processing');
  await step('completed', 'start_review', 'in_review');
  await step('completed', 'approve', 'approved_for_manual_processing');
  await step('completed', 'complete', 'completed');
  await step('failed', 'start_review', 'in_review');
  await step('failed', 'approve', 'approved_for_manual_processing');
  await step('failed', 'fail', 'failed');
  await step('s2-fresh', 'start_review', 'in_review');
  await step('s2-fresh', 'reject', 'rejected');

  const records = [
    { key: 'ui', operationId: op('ui'), siteId: 's1', id: id('ui'), status: 'validated', label: 'Prüfen / Freigeben (UI-Test)' },
    { key: 'uiReject', operationId: op('ui-reject'), siteId: 's1', id: id('ui-reject'), status: 'validated', label: 'Ablehnen (UI-Test)' },
    { key: 'noReason', operationId: op('noreason'), siteId: 's1', id: id('noreason'), status: 'validated', label: 'Ohne Begründung (UI-Test)' },
    { key: 'review', operationId: op('review'), siteId: 's1', id: id('review'), status: 'in_review', label: 'In Prüfung' },
    { key: 'approved', operationId: op('approved'), siteId: 's1', id: id('approved'), status: 'approved_for_manual_processing', label: 'Freigegeben (UI-Abschluss)' },
    { key: 'completed', operationId: op('completed'), siteId: 's1', id: id('completed'), status: 'completed', label: 'Abgeschlossen' },
    { key: 'failed', operationId: op('failed'), siteId: 's1', id: id('failed'), status: 'failed', label: 'Fehlgeschlagen' },
    { key: 'conflict', operationId: op('conflict'), siteId: 's1', id: id('conflict'), status: 'integrity_conflict', label: 'Integritätskonflikt' },
    { key: 's2', operationId: op('s2-fresh'), siteId: 's2', id: id('s2-fresh'), status: 'rejected', label: 'fremdes Objekt (s2)' }
  ];

  await db.end();
  return { runId, records, admin, exportPassword: PASSWORD, devices };
}

module.exports = { ensureFixtures, databaseUrl, upload, quarantineRecord, REASON, PASSWORD };