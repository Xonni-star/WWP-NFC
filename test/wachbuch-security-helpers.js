'use strict';
// Testumgebung für die Wachbuch-Sicherheitstests: frische Datenbank,
// frischer Server, synthetische Seed-Daten, keine Produktivdaten.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { Client: PgClient } = require('pg');
const { totpCode } = require('../server/totp');

const ROOT = path.join(__dirname, '..');
const TEST_PASSWORD = process.env.WWP_SECURITY_TEST_PASSWORD || 'Wachtwerk-Sec-Test-2026!';
const SETTINGS_SECRET = process.env.WWP_SECURITY_SETTINGS_SECRET || 'security-test-secret-with-more-than-32-characters-0123456789';

function scryptHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64, { N: 2 ** 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }).toString('hex');
  return `scrypt$32768$8$1$${salt}$${hash}`;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function assertTestDatabase(url) {
  if (!url) throw new Error('WWP_SECURITY_DATABASE_URL (oder DATABASE_URL) fehlt');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Ungültige Datenbank-URL'); }
  const db = decodedPath(parsed);
  if (!/^(postgres|template)/.test(db) && !/(test|demo|iso|ci)/i.test(db)) {
    throw new Error(`Abbruch: "${db}" sieht nicht nach einer Testdatenbank aus. Production-Daten werden nicht verändert.`);
  }
  return decodedPath(parsed);
}

function decodedPath(url) {
  try { return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')); } catch { return new URL(url).pathname.replace(/^\//, ''); }
}

async function createFreshDatabase(ownerUrl) {
  const adminUrl = new URL(ownerUrl);
  const name = `wachbuch_sec_test_${process.pid}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  adminUrl.pathname = '/postgres';
  const admin = new PgClient({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}" OWNER "${decodeURIComponent(adminUrl.username || 'postgres')}"`);
  } finally {
    await admin.end();
  }
  const runtime = new URL(ownerUrl);
  runtime.pathname = `/${name}`;
  return runtime.toString();
}

async function dropDatabase(ownerUrl, dbUrl) {
  const name = decodedPath(dbUrl);
  const adminUrl = new URL(ownerUrl);
  adminUrl.pathname = '/postgres';
  const admin = new PgClient({ connectionString: adminUrl.toString() });
  await admin.connect();
  try { await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); } finally { await admin.end(); }
}

function waitForServer(baseUrl, proc, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(async () => {
      if (proc.exitCode !== null) {
        clearInterval(timer);
        reject(new Error(`Server vorzeitig beendet (exit ${proc.exitCode})\n${proc.log}`));
        return;
      }
      try {
        const res = await fetch(`${baseUrl}/api/health`);
        if (res.ok) { clearInterval(timer); resolve(); return; }
      } catch (_) { /* noch nicht bereit */ }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Serverstart-Timeout\n${proc.log}`));
      }
    }, 250);
  });
}

async function startEnvironment({ ownerUrl, runtimeUrl } = {}) {
  const dbUrl = runtimeUrl || ownerUrl;
  assertTestDatabase(dbUrl);
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const storage = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wwp-sec-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: dbUrl,
      MIGRATION_DATABASE_URL: ownerUrl || dbUrl,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      SETTINGS_SECRET,
      ADMIN_EMAIL: 'admin@wwp-test.local',
      ADMIN_PASSWORD: 'CI-Admin-Test-2026!',
      ADMIN_NAME: 'Administrator',
      TEST_DATA_PASSWORD: TEST_PASSWORD,
      SEED_TEST_DATA: 'true',
      LOGIN_RATE_LIMIT: '500',
      WACHBUKH_STORAGE_DIR: path.join(storage, 'wachbuch'),
      DMS_STORAGE_DIR: path.join(storage, 'dms'),
      BACKUP_DIR: path.join(storage, 'backups')
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d.toString(); });
  server.stderr.on('data', (d) => { log += d.toString(); });
  await waitForServer(baseUrl, server);
  const db = new PgClient({ connectionString: dbUrl });
  await db.connect();
  return {
    baseUrl, dbUrl, ownerUrl: ownerUrl || dbUrl, server, db, log: () => log, storage,
    async stop() {
      await db.end().catch(() => {});
      server.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 500));
      if (!server.killed) server.kill('SIGKILL');
      fs.rmSync(storage, { recursive: true, force: true });
    }
  };
}

class TestClient {
  constructor(baseUrl, env) { this.baseUrl = baseUrl; this.env = env; this.cookie = null; this.csrf = null; this.user = null; }

  async login(email, password = TEST_PASSWORD) {
    const res = await fetch(`${this.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Login fehlgeschlagen (${res.status}): ${data.error || ''}`);
    this.cookie = cookieFrom(res);
    this.csrf = data.csrfToken;
    this.user = data.user;
    if (data.totpRequired === 'setup') {
      const setup = await this.request('GET', '/api/auth/totp/setup');
      if (setup.status !== 200) throw new Error(`TOTP-Setup fehlgeschlagen: ${setup.text}`);
      const verify = await this.request('POST', '/api/auth/totp/verify', { code: totpCode(setup.body.secret) });
      if (verify.status !== 200) throw new Error(`TOTP-Verifizierung fehlgeschlagen: ${verify.text}`);
    } else if (data.totpRequired === 'verify') {
      const row = await this.readUser(email);
      if (!row?.totp_secret) throw new Error('Kein TOTP-Secret');
      let lastError = null;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const verify = await this.request('POST', '/api/auth/totp/verify', { code: totpCode(row.totp_secret) });
        if (verify.status === 200) { lastError = null; break; }
        lastError = verify.text;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 31000));
      }
      if (lastError) throw new Error(`TOTP-Verifizierung fehlgeschlagen: ${lastError}`);
    }
    return this.user;
  }

  async readUser(email) {
    const { rows } = await this.env.db.query('SELECT totp_secret FROM users WHERE lower(email)=$1', [email.toLowerCase()]);
    return rows[0] || null;
  }

  // Die Testumgebung stellt die DB-Verbindung nachher bereit.
  async dbQuery(sql, params) { return this.env.db.query(sql, params); }

  async request(method, path, body, opts = {}) {
    const headers = { accept: 'application/json' };
    if (this.cookie) headers.cookie = this.cookie;
    if (opts.csrf !== false) headers['x-csrf-token'] = this.csrf;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (opts.raw) headers['content-type'] = opts.contentType || 'application/octet-stream';
    if (opts.origin) headers.origin = opts.origin;
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : (opts.raw ? body : JSON.stringify(body)),
      redirect: 'manual'
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) { /* kein JSON */ }
    return { status: res.status, body: json, text };
  }

  get(path) { return this.request('GET', path, undefined, { csrf: false }); }
  post(path, body) { return this.request('POST', path, body, { origin: this.baseUrl }); }
  patch(path, body) { return this.request('PATCH', path, body, { origin: this.baseUrl }); }

  async attach(entryId, buffer, fileName = 'datei.png', mime = 'image/png') {
    return fetch(`${this.baseUrl}/api/wachbuch/entries/${encodeURIComponent(entryId)}/attachments`, {
      method: 'POST',
      headers: {
        cookie: this.cookie,
        'x-csrf-token': this.csrf,
        origin: this.baseUrl,
        'content-type': mime,
        'x-file-name': fileName,
        'x-file-kind': 'file'
      },
      body: buffer
    }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) }));
  }
}

function cookieFrom(res) {
  const cookies = res.headers.getSetCookie?.() || [];
  const sid = cookies.find((c) => c.startsWith('ww_sid='));
  if (!sid) throw new Error('Keine Sitzungscookie erhalten');
  return sid.split(';')[0];
}

async function q(env, sql, params) { return env.db.query(sql, params); }

async function insertEmployeeUser(env, { id, email, name, employeeId, role = 'employee', siteIds = [] }) {
  await q(env,
    `INSERT INTO users (id,email,name,role,password_hash,employee_id,site_ids,status)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,'Aktiv')
     ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, role=EXCLUDED.role,
       password_hash=EXCLUDED.password_hash, employee_id=EXCLUDED.employee_id,
       site_ids=EXCLUDED.site_ids, status='Aktiv'`,
    [id, email, name, role, scryptHash(TEST_PASSWORD), employeeId, JSON.stringify(siteIds)]);
}

async function setTempAssignment(env, employeeId, siteId, from, to) {
  const { rows } = await q(env, 'SELECT data FROM employees WHERE id=$1', [employeeId]);
  const data = rows[0].data || {};
  data.tempAssignments = [{ siteId, from, to }];
  await q(env, 'UPDATE employees SET data=$1::jsonb WHERE id=$2', [JSON.stringify(data), employeeId]);
}

async function clearTempAssignments(env, employeeId) {
  const { rows } = await q(env, 'SELECT data FROM employees WHERE id=$1', [employeeId]);
  const data = rows[0].data || {};
  delete data.tempAssignments;
  await q(env, 'UPDATE employees SET data=$1::jsonb WHERE id=$2', [JSON.stringify(data), employeeId]);
}

async function insertShift(env, { id, siteId, date, start, end, employeeId, label = 'Test' }) {
  await q(env,
    `INSERT INTO shifts (id,site_id,date,start_time,end_time,employee_id,data)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [id, siteId, date, start, end, employeeId, JSON.stringify({ id, siteId, date, start, end, employeeId, label })]);
}

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zm1sAAAAASUVORK5CYII=', 'base64');

async function insertEventAttachment(env, storageDir, entityType, entityId, buffer = PNG_1PX) {
  const storageName = crypto.randomUUID() + '.png';
  const target = path.join(storageDir, storageName.slice(0, 2), storageName);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buffer);
  const sha = crypto.createHash('sha256').update(buffer).digest('hex');
  const id = `wba-test-event-${crypto.randomBytes(6).toString('hex')}`;
  await q(env,
    `INSERT INTO wachbuch_attachments
      (id,entity_type,entity_id,storage_name,original_name,mime_type,size_bytes,sha256,kind,uploaded_by)
     VALUES ($1,$2,$3,$4,'event.bin','image/png',$5,$6,'file','u5')`,
    [id, entityType, entityId, storageName, buffer.length, sha]);
  return id;
}

module.exports = {
  TEST_PASSWORD, SETTINGS_SECRET, TestClient, startEnvironment, dropDatabase, q,
  insertEmployeeUser, setTempAssignment, clearTempAssignments, insertShift,
  insertEventAttachment, PNG_1PX, assertTestDatabase, createFreshDatabase
};