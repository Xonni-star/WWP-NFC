// DMS-Audit-Härtung: Rechte werden nach den Migrationen gesperrt, getrennt
// für Tabelle und Sequenz und mit gültiger PostgreSQL-Syntax.
//
// Geprüft:
//  - hardenAuditTable entzieht PUBLIC UPDATE/DELETE/TRUNCATE auf der Tabelle
//    und UPDATE (setval) auf der Sequenz; USAGE/nextval bleibt für das
//    Einfügen des Protokolls erhalten.
//  - Ohne Tabelle (z. B. vor den Migrationen) überspringt die Funktion,
//    statt zu scheitern.
//  - Ein Serverstart auf einer FRISCHEN Datenbank sperrt die Rechte nach den
//    Migrationen (früher: Aufruf vor den Migrationen -> Tabelle existierte
//    noch nicht, REVOKE scheiterte und wirkte nicht).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { Client, Pool } = require('../node_modules/pg');
const { hardenAuditTable } = require('../server/dms/dms-audit');

function loadEnv(file) {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, 'utf8');
  return Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    return [line.slice(0, i), line.slice(i + 1)];
  }));
}

const env = loadEnv(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env')
  || { DATABASE_URL: null };
if (!env.DATABASE_URL) {
  console.log('dms-audit-hardening: übersprungen (keine Testdatenbank konfiguriert)');
  module.exports = {};
  return;
}
const dbName = new URL(env.DATABASE_URL).pathname.replace(/^\//, '');
if (!/(test|demo|iso)/i.test(dbName)) {
  console.error(`ABBRUCH: "${dbName}" sieht nicht nach einer Testdatenbank aus.`);
  process.exit(1);
}

const pool = new Pool({ connectionString: env.DATABASE_URL });

test.after(async () => { await pool.end(); });

async function publicPrivileges(name) {
  const { rows } = await pool.query(
    `SELECT a.privilege_type
       FROM pg_class c
       CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.oid = to_regclass($1) AND a.grantee = 0`,
    [name]
  );
  return rows.map((row) => row.privilege_type);
}

async function createEmptyDatabase(prefix) {
  const admin = new Client({ connectionString: env.DATABASE_URL });
  await admin.connect();
  const name = `${prefix}_${process.pid}_${Date.now()}`;
  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${name}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  return { admin, name, url: url.toString() };
}

async function dropDatabase(admin, name) {
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => {});
  await admin.end().catch(() => {});
}

test('hardenAuditTable: PUBLIC-Rechte getrennt für Tabelle und Sequenz, gültige Syntax', async () => {
  const seq = (await pool.query("SELECT pg_get_serial_sequence('public.dms_audit','id') AS s")).rows[0]?.s;
  assert.ok(seq, 'Sequenz von dms_audit.id fehlt');

  // Permissiver Ausgangszustand wie bei einer alten/fehlerhaften Installation.
  await pool.query('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.dms_audit FROM PUBLIC');
  await pool.query('GRANT UPDATE, DELETE, TRUNCATE, INSERT ON TABLE public.dms_audit TO PUBLIC');
  await pool.query(`GRANT UPDATE, USAGE, SELECT ON SEQUENCE ${seq} TO PUBLIC`);

  const result = await hardenAuditTable(pool);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.skipped, false);

  const tablePrivs = await publicPrivileges('public.dms_audit');
  for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE']) {
    assert.ok(!tablePrivs.includes(privilege), `${privilege} auf dms_audit darf nicht für PUBLIC sein`);
  }
  assert.ok(tablePrivs.includes('INSERT'), 'INSERT muss bleiben (Protokoll wird angehängt)');

  const seqPrivs = await publicPrivileges(seq);
  assert.ok(!seqPrivs.includes('UPDATE'), 'UPDATE/setval auf der Sequenz darf nicht für PUBLIC sein');
  assert.ok(seqPrivs.includes('USAGE'), 'USAGE/nextval muss bleiben (Einfügen in die Tabelle)');

  // Protokoll bleibt schreibbar (USAGE + INSERT funktionieren).
  await pool.query(
    "INSERT INTO dms_audit (user_id, user_email, action, document_id, result, detail) " +
    "VALUES (NULL,'dms-audit-hardening-test','permission',NULL,'ok','{}')"
  );
  try {
    // Idempotent: ein zweiter Aufruf darf nicht scheitern.
    const again = await hardenAuditTable(pool);
    assert.equal(again.ok, true, JSON.stringify(again));
  } finally {
    await pool.query("DELETE FROM dms_audit WHERE user_email='dms-audit-hardening-test'").catch(() => {});
    // Testzuendzustand: die zuvor fuer den Prüffall vergebenen PUBLIC-Rechte
    // entziehen, damit die gemeinsame Testdatenbank nicht dauerhaft offen ist.
    await pool.query('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.dms_audit FROM PUBLIC').catch(() => {});
    await pool.query(`REVOKE UPDATE, USAGE, SELECT ON SEQUENCE ${seq} FROM PUBLIC`).catch(() => {});
  }
});

async function canCreateDatabases() {
  const { rows } = await pool.query("SELECT rolcreatedb FROM pg_roles WHERE rolname = current_user");
  return rows[0]?.rolcreatedb === true;
}

test('hardenAuditTable: ohne dms_audit (vor den Migrationen) überspringt ohne Fehler', async (t) => {
  if (!(await canCreateDatabases())) {
    console.log('dms-audit-hardening: Test übersprungen – Rolle hat kein CREATEDB (frische Datenbank nicht anlegbar)');
    return t.skip('Keine CREATEDB-Rechte für eine frische Testdatenbank');
  }
  const empty = await createEmptyDatabase('wwp_dms_empty');
  let emptyPool = null;
  try {
    emptyPool = new Pool({ connectionString: empty.url });
    const result = await hardenAuditTable(emptyPool);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.skipped, true, 'Ohne Tabelle soll übersprungen werden, nicht fehlschlagen');
  } finally {
    if (emptyPool) await emptyPool.end().catch(() => {});
    await dropDatabase(empty.admin, empty.name);
  }
});

// --- Serverstart auf frischer Datenbank -----------------------------------
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function waitForListening(child, port, getLog, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      const sock = net.connect(port, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(); });
      sock.once('error', () => {
        sock.destroy();
        if (child.exitCode !== null || child.signalCode !== null) {
          return reject(new Error(`Server beendet vor dem Lauschen (code=${child.exitCode}, sig=${child.signalCode})\n${getLog()}`));
        }
        if (Date.now() > deadline) return reject(new Error(`Timeout auf Port ${port}\n${getLog()}`));
        setTimeout(tick, 100);
      });
    };
    tick();
  });
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const t = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.once('exit', () => { clearTimeout(t); resolve(); });
    child.kill('SIGTERM');
  });
}

test('Serverstart auf frischer Datenbank: Audit-Rechte erst nach den Migrationen gesperrt', async (t) => {
  if (!(await canCreateDatabases())) {
    console.log('dms-audit-hardening: Test übersprungen – Rolle hat kein CREATEDB (frische Datenbank nicht anlegbar)');
    return t.skip('Keine CREATEDB-Rechte für eine frische Testdatenbank');
  }
  const admin = new Client({ connectionString: env.DATABASE_URL });
  await admin.connect();

  const name = `wwp_dms_fresh_${process.pid}_${Date.now()}`;
  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${name}`;
  const base = fs.mkdtempSync('/tmp/wwp-dms-fresh-');
  const port = await freePort();
  const childEnv = {
    ...process.env, ...env,
    DATABASE_URL: url.toString(),
    PORT: String(port), HOST: '127.0.0.1',
    DMS_STORAGE_DIR: path.join(base, 'dms'),
    BACKUP_DIR: path.join(base, 'backups'),
    SEED_TEST_DATA: 'false',
    NODE_ENV: 'test'
  };
  const child = spawn(process.execPath, ['server/index.js'], {
    env: childEnv, cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });

  try {
    await waitForListening(child, port, () => log);
    // Der frühe Aufruf (vor den Migrationen) hat hier gewarnt und nichts gesperrt.
    assert.ok(!log.includes('Rechte konnten nicht eingeschraenkt'), `Alter Fremd-Aufruf noch aktiv:\n${log}`);
    assert.ok(!log.includes('Audit-Rechte konnten nicht gesperrt'), `Sperre fehlgeschlagen:\n${log}`);

    const check = new Client({ connectionString: url.toString() });
    await check.connect();
    try {
      const tablePrivs = await check.query(
        `SELECT a.privilege_type FROM pg_class c
           CROSS JOIN LATERAL aclexplode(c.relacl) a
          WHERE c.relname='dms_audit' AND c.relkind='r' AND a.grantee=0`
      );
      const privs = tablePrivs.rows.map((r) => r.privilege_type);
      for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE']) {
        assert.ok(!privs.includes(privilege), `PUBLIC-${privilege} auf dms_audit nach frischem Start`);
      }
      const seq = (await check.query(
        "SELECT pg_get_serial_sequence('public.dms_audit','id') AS s"
      )).rows[0]?.s;
      assert.ok(seq, 'Sequenz fehlt');
      const seqPrivs = (await check.query(
        `SELECT a.privilege_type FROM pg_class c
           CROSS JOIN LATERAL aclexplode(c.relacl) a
          WHERE c.relname=$1 AND c.relkind='S' AND a.grantee=0`,
        [seq]
      )).rows.map((r) => r.privilege_type);
      assert.ok(!seqPrivs.includes('UPDATE'), 'PUBLIC-UPDATE auf der Sequenz nach frischem Start');
    } finally {
      await check.end();
    }
  } finally {
    await stopServer(child);
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => {});
    await admin.end();
    fs.rmSync(base, { recursive: true, force: true });
  }
});