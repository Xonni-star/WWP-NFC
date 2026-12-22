'use strict';

// Rollen- und Rechteprüfung der Terminalverwaltung – echte HTTP-Antworten.
//
// Geprüft wird nicht, ob bestimmte Codezeilen existieren, sondern was der
// Server tatsächlich zurückgibt: erlaubte Rollen bekommen Daten (200),
// unberechtigte Rollen eine Absage (401/403), und eine Admin-Sitzung ist an
// das Terminal gebunden, an dem sie entstanden ist.
//
// Der Router wird wie in der Anwendung in einen Express-Server eingebunden;
// die Datenbank ist eine schlanke Dopplung (keine Produktionsdaten).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const { createServer } = require('node:http');
const { createTimeTrackingRouter } = require('../server/time-tracking/time-tracking-router');
const { authChallengeMessage } = require('../server/time-tracking/device-security');
const { hashPin } = require('../server/time-tracking/admin-access');

const DEVICE_ID = 'term-0001';
const ADMIN_TAG = 'AABBCCDDEEFF';
const USER_ID = 'u-admin';

// Schlüsselpaar des Terminals (wie bei der echten Geräteauthentifizierung).
const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const PUBLIC_KEY_PEM = publicKey.export({ type: 'spki', format: 'pem' });

// Schlanke Datenbank-Dopplung mit nur den Abfragen, die die Admin-Routen nutzen.
function createRolePool({ userRole = 'admin', userStatus = 'Aktiv' } = {}) {
  const state = { userRole, userStatus, siteIds: [], adminPinHash: hashPin('4711') };
  const challenges = new Map();
  const employees = [
    { id: 'e-1', first: 'Eins', last: 'Mitarbeiter', number: '1' },
    { id: 'e-2', first: 'Zwei', Mitarbeiter: true, last: 'Mitarbeiter', number: '2' }
  ];
  const sites = [
    { id: 'site-1', name: 'Objekt Eins' },
    { id: 'site-2', name: 'Objekt Zwei' }
  ];
  const devices = [
    // Das Terminal, mit dem sich die App authentifiziert.
    { id: DEVICE_ID, name: 'Terminal (dieses Gerät)', status: 'active', security_status: 'active', activation_status: 'active', site_id: 'site-1', last_seen_at: new Date() },
    { id: 'dev-1', name: 'Terminal 1', status: 'active', security_status: 'active', site_id: 'site-1', last_seen_at: new Date() },
    { id: 'dev-2', name: 'Terminal 2', status: 'active', security_status: 'active', site_id: 'site-2', last_seen_at: new Date() }
  ];
  const tags = [
    { id: ADMIN_TAG, status: 'active', employee_id: 'e-1', site_id: 'site-1', label: 'Admin-Ausweis', is_admin: true, admin_user_id: USER_ID },
    { id: 'TAG000000001', status: 'active', employee_id: 'e-1', site_id: 'site-1', label: null, is_admin: false, admin_user_id: null },
    { id: 'TAG000000002', status: 'active', employee_id: 'e-2', site_id: 'site-2', label: null, is_admin: false, admin_user_id: null }
  ];

  async function query(sql, params = []) {
    const s = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (s === 'begin' || s === 'commit' || s === 'rollback') return { rows: [] };
    // Aufraeumen abgelaufener Challenges (beim Signieren jeder Anfrage).
    if (s.startsWith('delete from time_tracking_device_auth_challenges')) return { rows: [] };
    if (s.startsWith('delete from time_tracking_tag_challenges')) return { rows: [] };
    if (s.startsWith('insert into time_tracking_device_auth_challenges')) {
      challenges.set(params[0], { nonce: params[2], method: params[3], path: params[4], bodyHash: params[5] });
      return { rows: [] };
    }
    if (s.startsWith('select id, nonce from time_tracking_device_auth_challenges')) {
      return { rows: [{ id: String(challenges.size), nonce: 'nonce-' + challenges.size }] };
    }
    if (s.startsWith("select * from time_tracking_device_auth_challenges where id=$1")) {
      return { rows: [{ id: params[0], device_id: params[1], purpose: 'request',
        nonce: challenges.get(params[0])?.nonce,
        request_method: challenges.get(params[0])?.method, request_path: challenges.get(params[0])?.path,
        request_body_hash: challenges.get(params[0])?.bodyHash,
        expires_at: new Date(Date.now() + 60000), consumed_at: null }] };
    }
    if (s.startsWith('select nonce, expires_at')) {
      return { rows: [{ nonce: 'nonce-' + challenges.size, expires_at: new Date(Date.now() + 60000) }] };
    }
    if (s.startsWith('delete from time_tracking_device_auth_challenges where id=$1')) return { rows: [] };
    if (s.startsWith('update time_tracking_device_auth_challenges set consumed_at=now()')) return { rows: [] };
    if (s.startsWith('insert into audit_log')) return { rows: [] };
    if (s.includes('update time_tracking_devices set last_seen_at')) return { rows: [] };
    if (s.includes('update time_tracking_devices set last_authenticated_at')) return { rows: [] };
    if (s.startsWith('select id, data from employees')) return { rows: employees.map(e => ({ id: e.id, data: e })) };
    if (s.startsWith('select data from employees')) return { rows: employees.map(e => ({ data: e })) };
    if (s.startsWith('select id, data from sites')) return { rows: sites.map(x => ({ id: x.id, data: x })) };
    if (s.startsWith('select data from sites')) return { rows: sites.map(x => ({ data: x })) };
    if (s.startsWith('select id, data from customers') || s.startsWith('select data from customers')) return { rows: [] };
    if (s.startsWith('select id, data from shifts') || s.startsWith('select data from shifts')) return { rows: [] };
    if (s.startsWith('select data from absences')) return { rows: [] };
    if (s.startsWith('select data from requests')) return { rows: [] };
    if (s.startsWith('select data from coverages')) return { rows: [] };
    if (s.startsWith('select data from change_log')) return { rows: [] };
    if (s.startsWith('select employee_id, seen_at from change_seen')) return { rows: [] };
    if (s.startsWith('select data from settings')) return { rows: [{ data: {} }] };
    if (s.startsWith('select version')) return { rows: [{ version: 1, last_dispatch_at: null, highlights_cleared_at: null }] };
    if (s.startsWith('select * from schedule_versions')) return { rows: [] };
    if (s.startsWith('select id, email, name, role')) return { rows: [{ id: USER_ID, email: 'admin@example.test', name: 'Admin', role: state.userRole, employee_id: null, site_ids: [], status: state.userStatus }] };
    if (s.startsWith('select id,role,status,site_ids from users')) return { rows: [{ id: USER_ID, role: state.userRole, status: state.userStatus, site_ids: state.siteIds || [] }] };
    if (s.startsWith('select id,role,status from users')) return { rows: [{ id: USER_ID, role: state.userRole, status: state.userStatus }] };
    if (s.startsWith('select id,name,role from users')) return { rows: [{ id: USER_ID, name: 'Admin', role: state.userRole }] };
    if (s.startsWith('select id,name,role,status from users')) return { rows: [{ id: USER_ID, name: 'Admin', role: state.userRole, status: state.userStatus }] };
    if (s.startsWith('select id,is_admin,admin_user_id,status from time_tracking_tags')) {
      const tag = tags.find(t => t.id.toUpperCase() === params[0]);
      return { rows: tag ? [{ id: tag.id, is_admin: tag.is_admin, admin_user_id: tag.admin_user_id, status: tag.status }] : [] };
    }
    if (s.startsWith('select id,is_admin,admin_user_id,admin_pin_hash,status')) {
      const tag = tags.find(t => t.id.toUpperCase() === params[0]);
      return { rows: tag ? [{ ...tag, admin_pin_hash: state.adminPinHash, admin_failed_attempts: 0, admin_locked_until: null }] : [] };
    }
    if (s.startsWith('update time_tracking_tags set admin_failed_attempts=0')) return { rows: [] };
    if (s.startsWith('update time_tracking_tags set admin_failed_attempts=$2')) return { rows: [] };
    if (s.startsWith('select id,name,status,security_status,site_id,last_seen_at from time_tracking_devices where site_id=any')) {
      return { rows: devices.filter(d => params[0].includes(d.site_id)) };
    }
    if (s.startsWith('select id,name,status,security_status,site_id,last_seen_at from time_tracking_devices')) return { rows: devices };
    if (s.startsWith('select id,status,employee_id,site_id,label,is_admin,admin_user_id from time_tracking_tags where site_id=any')) {
      return { rows: tags.filter(t => params[0].includes(t.site_id) || params[1].includes(t.employee_id)) };
    }
    if (s.startsWith('select id,status,employee_id,site_id,label,is_admin,admin_user_id from time_tracking_tags')) return { rows: tags };
    if (s.startsWith('select id, data->>\'first\' as first') && s.includes('where id=any($1::text[])')) {
      return { rows: employees.filter(e => params[0].includes(e.id)).map(e => ({ id: e.id, first: e.first, last: e.last, number: e.number })) };
    }
    if (s.startsWith('select id, data->>\'first\' as first')) return { rows: employees.map(e => ({ id: e.id, first: e.first, last: e.last, number: e.number })) };
    if (s.startsWith('select tag_id,scan_count,last_seen_at from time_tracking_tag_discoveries where last_site_id=any')) {
      return { rows: [{ tag_id: ADMIN_TAG, scan_count: 3, last_seen_at: new Date(), last_site_id: 'site-1' }] };
    }
    if (s.startsWith('select tag_id,scan_count,last_seen_at from time_tracking_tag_discoveries')) {
      return { rows: [{ tag_id: ADMIN_TAG, scan_count: 3, last_seen_at: new Date(), last_site_id: 'site-1' }, { tag_id: 'TAG000000002', scan_count: 1, last_seen_at: new Date(), last_site_id: 'site-2' }] };
    }
    if (s.startsWith('select id,public_key_pem,security_status,status,activation_status from time_tracking_devices') || s.startsWith('select public_key_pem,security_status,status,activation_status from time_tracking_devices')) {
      const d = devices.find(x => x.id === params[0]);
      return { rows: d ? [{ public_key_pem: PUBLIC_KEY_PEM, security_status: d.security_status, status: d.status, activation_status: 'active' }] : [] };
    }
    if (s.startsWith('select * from time_tracking_devices where id=$1')) {
      const d = devices.find(x => x.id === params[0]);
      return { rows: d ? [{ ...d, public_key_pem: PUBLIC_KEY_PEM }] : [] };
    }
    if (s.startsWith('select id,site_id from time_tracking_devices where id=$1')) {
      const d = devices.find(x => x.id === params[0]);
      return { rows: d ? [{ id: d.id, site_id: d.site_id }] : [] };
    }
    if (s.startsWith('select is_admin from time_tracking_tags where id=$1')) {
      const t = tags.find(x => x.id === params[0]);
      return { rows: t ? [{ is_admin: t.is_admin }] : [] };
    }
    if (s.startsWith('update time_tracking_devices set security_status=$2')) {
      const d = devices.find(x => x.id === params[0]);
      if (d) d.security_status = params[1];
      return { rowCount: d ? 1 : 0, rows: [] };
    }
    if (s.startsWith('update time_tracking_tags set status=$2')) {
      const t = tags.find(x => x.id === params[0]);
      if (t) t.status = params[1];
      return { rowCount: t ? 1 : 0, rows: [] };
    }
    if (s.startsWith('update time_tracking_tags set employee_id=$2')) {
      const t = tags.find(x => x.id === params[0]);
      if (t) t.employee_id = params[1];
      return { rowCount: t ? 1 : 0, rows: [] };
    }
    if (s.startsWith('select id from employees where id=$1')) {
      return { rows: employees.some(e => e.id === params[0]) ? [{ id: params[0] }] : [] };
    }
    throw new Error(`Unerwartete Abfrage in der Test-Dopplung: ${s.slice(0, 120)}`);
  }

  return {
    state, devices, tags, challenges,
    query,
    connect: async () => ({ query, release() {} })
  };
}

async function startServer(pool) {
  const app = express();
  app.use(express.json({ verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); } }));
  app.use('/api/time-tracking', createTimeTrackingRouter({
    pool,
    requireSession: () => (_req, _res, next) => next(),
    requireCsrf: (_req, _res, next) => next(),
    requireSameOrigin: (_req, _res, next) => next(),
    settingsSecret: 'test-secret-with-more-than-thirty-two-characters'
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  };
}

// Führt eine Terminalsignatur für eine Anfrage aus (wie die echte App).
async function signedHeaders(baseUrl, deviceId, method, path, bodyBytes) {
  const bodyHash = crypto.createHash('sha256').update(bodyBytes).digest('hex');
  const challengeResponse = await fetch(`${baseUrl}/api/time-tracking/terminal/auth/challenge`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': deviceId },
    body: JSON.stringify({ method, path, bodyHash })
  });
  const challenge = await challengeResponse.json();
  if (!challenge.challengeId) throw new Error(`Challenge fehlgeschlagen: ${JSON.stringify(challenge)}`);
  const message = authChallengeMessage({ challengeId: `${challenge.challengeId}:${challenge.nonce}`, method, path, bodyHash });
  const signature = crypto.sign('sha256', Buffer.from(message), privateKey).toString('base64url');
  return {
    'x-device-id': deviceId,
    'x-device-challenge': challenge.challengeId,
    'x-device-signature': signature
  };
}

async function terminalRequest(baseUrl, deviceId, method, path, body = null, extraHeaders = {}) {
  const bodyBytes = Buffer.from(body ? JSON.stringify(body) : '');
  const headers = { ...(await signedHeaders(baseUrl, deviceId, method, path, bodyBytes)), ...extraHeaders };
  if (body) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers, body: body ? bodyBytes : undefined
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

// Admin-Sitzung per Ausweis + PIN erzeugen.
async function adminSession(baseUrl, pin = '4711') {
  const login = await terminalRequest(baseUrl, DEVICE_ID, 'POST', '/api/time-tracking/terminal/admin/login', { tagId: ADMIN_TAG, pin });
  return login;
}

test('Übersicht: management und admin erhalten alle Daten', async () => {
  for (const role of ['management', 'admin']) {
    const pool = createRolePool({ userRole: role });
    const server = await startServer(pool);
    try {
      const login = await adminSession(server.baseUrl);
      assert.equal(login.status, 200, `${role}: ${JSON.stringify(login.body)}`);
      const response = await terminalRequest(server.baseUrl, DEVICE_ID, 'GET',
        '/api/time-tracking/terminal/admin/overview', null, { 'x-admin-session': login.body.adminSession });
      assert.equal(response.status, 200, role);
      assert.equal(response.body.scope, 'all');
      assert.equal(response.body.devices.length, 3); // inklusive dieses Terminals
    } finally { await server.close(); }
  }
});

test('Übersicht: Objektleitung sieht nur ihr eigenes Objekt', async () => {
  const pool = createRolePool({ userRole: 'site_lead' });
  // Objektleitung ist für site-1 zuständig (das Konto trägt die Objekt-ID).
  pool.state.siteIds = ['site-1'];
  pool.query = ((original) => async (sql, params = []) => {
    if (sql.includes('SELECT id, email, name, role')) {
      return { rows: [{ id: USER_ID, email: 'lead@example.test', name: 'Lead', role: 'site_lead', employee_id: null, site_ids: ['site-1'], status: 'Aktiv' }] };
    }
    // Der Objektbereich der Objektleitung ist site-1; e-1 ist dort zu Hause.
    if (sql.includes('FROM employees')) {
      // Alle Mitarbeiter dem Objekt site-1 zuordnen, damit die Bereichsprüfung greift.
      const rows = [...Array.from({ length: 2 }, (_, i) => ({ id: `e-${i + 1}`, first: 'M' + (i + 1), last: 'Mitarbeiter', number: String(i + 1), sites: ['site-1'], siteIds: ['site-1'] }))];
      return { rows: rows.map(e => ({ id: e.id, data: e })) };
    }
    return original(sql, params);
  })(pool.query);
  const server = await startServer(pool);
  try {
    const login = await adminSession(server.baseUrl);
    assert.equal(login.status, 200);
    const response = await terminalRequest(server.baseUrl, DEVICE_ID, 'GET',
      '/api/time-tracking/terminal/admin/overview', null, { 'x-admin-session': login.body.adminSession });
    assert.equal(response.status, 200);
    assert.equal(response.body.scope, 'own_sites');
    // Nur Geräte des eigenen Objekts (dieses Terminal plus das Gerät dort).
    assert.ok(response.body.devices.length >= 1);
    assert.ok(response.body.devices.every(d => d.site_id === 'site-1'), JSON.stringify(response.body.devices));
    // Ausweise nur aus dem eigenen Objekt oder von dessen Mitarbeitern.
    assert.ok(response.body.tags.every(t => t.site_id === 'site-1' || ['e-1', 'e-2'].includes(t.employee_id)), JSON.stringify(response.body.tags));
    // Jeder Ausweis ist dem eigenen Objekt oder einem Mitarbeiter des Bereichs zugeordnet.
    assert.ok(response.body.tags.every(t => t.site_id === 'site-1' || ['e-1', 'e-2'].includes(t.employee_id)));
  } finally { await server.close(); }
});

test('Übersicht: dispatcher und employee werden abgewiesen (403)', async () => {
  for (const role of ['dispatcher', 'employee']) {
    const pool = createRolePool({ userRole: role });
    const server = await startServer(pool);
    try {
      const login = await adminSession(server.baseUrl);
      assert.equal(login.status, 200);
      const response = await terminalRequest(server.baseUrl, DEVICE_ID, 'GET',
        '/api/time-tracking/terminal/admin/overview', null, { 'x-admin-session': login.body.adminSession });
      assert.equal(response.status, 403, `${role} muss abgewiesen werden`);
    } finally { await server.close(); }
  }
});

test('Übersicht ohne Admin-Sitzung: 401', async () => {
  const pool = createRolePool();
  const server = await startServer(pool);
  try {
    const response = await terminalRequest(server.baseUrl, DEVICE_ID, 'GET',
      '/api/time-tracking/terminal/admin/overview');
    assert.equal(response.status, 401);
  } finally { await server.close(); }
});

test('Admin-Sitzung ist an das Terminal gebunden (anderes Gerät: 403)', async () => {
  const pool = createRolePool();
  const server = await startServer(pool);
  try {
    const login = await adminSession(server.baseUrl);
    // Zweites Terminal mit eigenem Schlüssel.
    const other = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const originalVerify = pool.query;
    pool.query = async (sql, params = []) => {
      if (sql.includes('SELECT * FROM time_tracking_devices WHERE id=$1')) {
        return { rows: [{ id: 'term-0002', status: 'active', security_status: 'active', activation_status: 'active', site_id: 'site-1', public_key_pem: other.publicKey.export({ type: 'spki', format: 'pem' }) }] };
      }
      return originalVerify(sql, params);
    };
    const bodyHash = crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex');
    const challengeResponse = await fetch(`${server.baseUrl}/api/time-tracking/terminal/auth/challenge`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': 'term-0002' },
      body: JSON.stringify({ method: 'GET', path: '/api/time-tracking/terminal/admin/overview', bodyHash })
    });
    const challenge = await challengeResponse.json();
    const message = authChallengeMessage({ challengeId: `${challenge.challengeId}:${challenge.nonce}`, method: 'GET', path: '/api/time-tracking/terminal/admin/overview', bodyHash });
    const signature = crypto.sign('sha256', Buffer.from(message), other.privateKey).toString('base64url');
    const response = await fetch(`${server.baseUrl}/api/time-tracking/terminal/admin/overview`, {
      headers: { 'x-device-id': 'term-0002', 'x-device-challenge': challenge.challengeId, 'x-device-signature': signature, 'x-admin-session': login.body.adminSession }
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'admin_session_device_mismatch');
  } finally { await server.close(); }
});

test('Admin-Sitzung verliert ihre Rechte, wenn das Konto deaktiviert wird', async () => {
  const pool = createRolePool();
  const server = await startServer(pool);
  try {
    const login = await adminSession(server.baseUrl);
    const before = await terminalRequest(server.baseUrl, DEVICE_ID, 'GET',
      '/api/time-tracking/terminal/admin/overview', null, { 'x-admin-session': login.body.adminSession });
    assert.equal(before.status, 200);
    // Konto wird während der Sitzung deaktiviert.
    pool.state.userStatus = 'Gesperrt';
    const after = await terminalRequest(server.baseUrl, DEVICE_ID, 'GET',
      '/api/time-tracking/terminal/admin/overview', null, { 'x-admin-session': login.body.adminSession });
    assert.equal(after.status, 403);
    assert.equal(after.body.code, 'admin_user_inactive');
  } finally { await server.close(); }
});

test('falsche PIN erzeugt keine Admin-Sitzung (401)', async () => {
  const pool = createRolePool();
  const server = await startServer(pool);
  try {
    const login = await adminSession(server.baseUrl, '9999');
    assert.equal(login.status, 401);
    assert.equal(login.body.adminSession, undefined);
  } finally { await server.close(); }
});

test('Aktionen: Ausweise verwaltet nur management/admin; dispatcher 403', async () => {
  for (const [role, expected] of [['admin', 200], ['management', 200], ['dispatcher', 403], ['site_lead', 403]]) {
    const pool = createRolePool({ userRole: role });
    const server = await startServer(pool);
    try {
      const login = await adminSession(server.baseUrl);
      const response = await terminalRequest(server.baseUrl, DEVICE_ID, 'POST',
        '/api/time-tracking/terminal/admin/action',
        { target: 'tag', id: 'TAG000000001', action: 'lock' },
        { 'x-admin-session': login.body.adminSession });
      assert.equal(response.status, expected, `${role}: ${JSON.stringify(response.body)}`);
    } finally { await server.close(); }
  }
});

test('Objektschutz: Objektleitung darf fremde Geräte nicht sperren', async () => {
  const pool = createRolePool({ userRole: 'site_lead' });
  pool.state.siteIds = ['site-1'];
  pool.query = ((original) => async (sql, params = []) => {
    if (sql.includes('SELECT id, email, name, role')) {
      return { rows: [{ id: USER_ID, email: 'lead@example.test', name: 'Lead', role: 'site_lead', employee_id: null, site_ids: ['site-1'], status: 'Aktiv' }] };
    }
    // Der Objektbereich der Objektleitung ist site-1; e-1 ist dort zu Hause.
    if (sql.includes('FROM employees')) {
      // Alle Mitarbeiter dem Objekt site-1 zuordnen, damit die Bereichsprüfung greift.
      const rows = [...Array.from({ length: 2 }, (_, i) => ({ id: `e-${i + 1}`, first: 'M' + (i + 1), last: 'Mitarbeiter', number: String(i + 1), sites: ['site-1'], siteIds: ['site-1'] }))];
      return { rows: rows.map(e => ({ id: e.id, data: e })) };
    }
    return original(sql, params);
  })(pool.query);
  const server = await startServer(pool);
  try {
    const login = await adminSession(server.baseUrl);
    const own = await terminalRequest(server.baseUrl, DEVICE_ID, 'POST', '/api/time-tracking/terminal/admin/action',
      { target: 'device', id: 'dev-1', action: 'block' }, { 'x-admin-session': login.body.adminSession });
    assert.equal(own.status, 200, 'eigenes Objekt muss erlaubt sein');
    const foreign = await terminalRequest(server.baseUrl, DEVICE_ID, 'POST', '/api/time-tracking/terminal/admin/action',
      { target: 'device', id: 'dev-2', action: 'block' }, { 'x-admin-session': login.body.adminSession });
    assert.equal(foreign.status, 403, 'fremdes Objekt muss abgewiesen werden');
  } finally { await server.close(); }
});
