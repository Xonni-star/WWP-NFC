'use strict';

// P1: TOTP-Replay-Schutz als echte API-Integrationstests (isolierte frische
// PostgreSQL-Testdatenbank, frischer Server). Prueft Counter-Speicherung,
// Replay 409, parallele identische Anfragen, Sperre nach 5 Fehlversuchen (429,
// 15 Minuten) und das Zeitfenster (vorheriger/aktueller/verbrauchter Counter).

const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./wachbuch-security-helpers');
const { totpCode } = require('../server/totp');

let env = null;
let seq = 0;

async function mkUser(prefix) {
  seq += 1;
  const id = `totp-${prefix}-${seq}-${Date.now()}`;
  const email = `${id}@example.test`;
  await h.insertEmployeeUser(env, { id, email, name: `TOTP ${prefix}`, employeeId: null });
  return { id, email };
}

async function rawLogin(email) {
  const res = await fetch(`${env.baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: h.TEST_PASSWORD })
  });
  const data = await res.json().catch(() => ({}));
  assert.equal(res.status, 200, `Login fehlgeschlagen: ${res.status} ${JSON.stringify(data)}`);
  const rawCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
  const cookie = rawCookies.filter(Boolean).map((c) => c.split(';')[0]).join('; ');
  return { cookie, csrf: data.csrfToken, login: data };
}

async function call(session, method, path, body) {
  const headers = { accept: 'application/json', cookie: session.cookie };
  if (session.csrf) headers['x-csrf-token'] = session.csrf;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${env.baseUrl}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) { /* kein JSON */ }
  return { status: res.status, body: json, text };
}

async function setup(session) {
  const res = await call(session, 'GET', '/api/auth/totp/setup');
  assert.equal(res.status, 200, `TOTP-Setup fehlgeschlagen: ${res.status} ${res.text}`);
  return res.body.secret;
}

async function userRow(email) {
  const { rows } = await env.db.query(
    'SELECT totp_enabled, totp_last_counter, totp_failed_attempts, totp_locked_until FROM users WHERE lower(email)=lower($1)',
    [email]
  );
  return rows[0];
}

function wrongCodeFor(secret) {
  const valid = totpCode(secret);
  return String((Number(valid) + 1) % 1000000).padStart(6, '0');
}

test.before(async () => {
  const ownerUrl = process.env.WWP_SECURITY_OWNER_DATABASE_URL
    || process.env.DATABASE_URL
    || process.env.WWP_SECURITY_DATABASE_URL;
  assert.ok(ownerUrl, 'WWP_SECURITY_OWNER_DATABASE_URL (oder DATABASE_URL) fehlt');
  if (process.env.WWP_SECURITY_ALLOW_NON_TEST_DB !== '1') h.assertTestDatabase(ownerUrl);
  const freshUrl = await h.createFreshDatabase(ownerUrl);
  env = await h.startEnvironment({ ownerUrl: freshUrl, runtimeUrl: freshUrl });
});

test.after(async () => {
  if (!env) return;
  const { ownerUrl, dbUrl } = env;
  await env.stop();
  await h.dropDatabase(ownerUrl, dbUrl).catch(() => {});
});

test('Test 1+2: normaler TOTP-Login aktiviert TOTP und speichert den Counter; Replay wird mit 409 abgewiesen', async () => {
  const user = await mkUser('normal');
  const session = await rawLogin(user.email);
  assert.equal(session.login.totpRequired, 'setup');
  const secret = await setup(session);
  const code = totpCode(secret);
  const verify = await call(session, 'POST', '/api/auth/totp/verify', { code });
  assert.equal(verify.status, 200, verify.text);
  assert.equal(verify.body.ok, true);
  const row = await userRow(user.email);
  assert.equal(row.totp_enabled, true);
  assert.ok(row.totp_last_counter !== null, 'totp_last_counter muss gespeichert sein');
  const me = await call(session, 'GET', '/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.totpRequired, false, 'Sitzung muss nach TOTP freigeschaltet sein');

  // Replay desselben Codes: 409, Counter bleibt gleich.
  const replay = await call(session, 'POST', '/api/auth/totp/verify', { code });
  assert.equal(replay.status, 409, replay.text);
  assert.match(String(replay.body?.error || ''), /bereits verwendet/i);
  const afterReplay = await userRow(user.email);
  assert.equal(afterReplay.totp_last_counter, row.totp_last_counter, 'Counter darf sich beim Replay nicht aendern');
});

test('Test 3: zwei parallele identische TOTP-Anfragen - genau eine erfolgreich, die andere 409', async () => {
  const user = await mkUser('parallel');
  const session = await rawLogin(user.email);
  const secret = await setup(session);
  const code = totpCode(secret);
  const [a, b] = await Promise.all([
    call(session, 'POST', '/api/auth/totp/verify', { code }),
    call(session, 'POST', '/api/auth/totp/verify', { code })
  ]);
  const statuses = [a.status, b.status].sort((x, y) => x - y);
  assert.deepEqual(statuses, [200, 409], `Statusverteilung: ${a.status}/${b.status} ${a.text} ${b.text}`);
  const loser = a.status === 409 ? a : b;
  assert.match(String(loser.body?.error || ''), /bereits verwendet/i);
  const row = await userRow(user.email);
  assert.equal(row.totp_enabled, true);
  assert.notEqual(row.totp_last_counter, null);
});

test('Test 4: ungueltige Codes schalten keine Sitzung frei; nach 5 Fehlversuchen greift die Sperre (429, 15 Minuten)', async () => {
  const user = await mkUser('lock');
  const session = await rawLogin(user.email);
  const secret = await setup(session);
  const wrong = wrongCodeFor(secret);
  for (let i = 1; i <= 5; i += 1) {
    const bad = await call(session, 'POST', '/api/auth/totp/verify', { code: wrong });
    assert.equal(bad.status, 401, `Versuch ${i}: ${bad.status} ${bad.text}`);
  }
  const locked = await userRow(user.email);
  assert.equal(locked.totp_failed_attempts, 5);
  assert.ok(locked.totp_locked_until, 'Sperre muss gesetzt sein');
  const lockMs = new Date(locked.totp_locked_until).getTime() - Date.now();
  assert.ok(lockMs > 14 * 60000 && lockMs <= 15 * 60000 + 5000, `Sperrdauer ~15 Min, war ${Math.round(lockMs / 60000)} Min`);

  // Waehrend der Sperre wird auch ein gueltiger Code mit 429 abgewiesen.
  const validButLocked = await call(session, 'POST', '/api/auth/totp/verify', { code: totpCode(secret) });
  assert.equal(validButLocked.status, 429, validButLocked.text);
  const me = await call(session, 'GET', '/api/auth/me');
  assert.equal(me.body.totpRequired, true, 'gesperrte Sitzung darf nicht freigeschaltet sein');
});

test('Test 5: Zeitfenster - vorheriger und aktueller Counter werden akzeptiert, ein verbrauchter nicht', async () => {
  const user = await mkUser('window');
  const session = await rawLogin(user.email);
  const secret = await setup(session);
  const now = Date.now();
  const prevCode = totpCode(secret, now - 30000);
  const curCode = totpCode(secret, now);
  assert.notEqual(prevCode, curCode);

  const first = await call(session, 'POST', '/api/auth/totp/verify', { code: prevCode });
  assert.equal(first.status, 200, `vorheriger Counter: ${first.status} ${first.text}`);
  const row1 = await userRow(user.email);
  const prevCounter = Number(row1.totp_last_counter);
  assert.ok(Number.isInteger(prevCounter));

  // Derselbe (verbrauchter) Counter erneut -> 409.
  const reuse = await call(session, 'POST', '/api/auth/totp/verify', { code: prevCode });
  assert.equal(reuse.status, 409, reuse.text);

  // Naechster Counter (aktuell) ist groesser und wird akzeptiert.
  const second = await call(session, 'POST', '/api/auth/totp/verify', { code: curCode });
  assert.equal(second.status, 200, `aktueller Counter: ${second.status} ${second.text}`);
  const row2 = await userRow(user.email);
  assert.ok(Number(row2.totp_last_counter) >= prevCounter, 'Counter darf nicht zurueckgehen');

  // Ein bereits verbrauchter kleinerer Counter bleibt abgelehnt.
  const older = await call(session, 'POST', '/api/auth/totp/verify', { code: prevCode });
  assert.equal(older.status, 409, older.text);
});
