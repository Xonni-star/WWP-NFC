// DMS-Audit-Härtung: Rechte nach den Migrationen, getrennt für Tabelle und
// Sequenz, mit separater Migrations- und Laufzeitrolle (Least-Privilege).
//
// CI/verpflichtender Modus (DMS_AUDIT_REQUIRED=1) liefert:
//   DMS_OWNER_DATABASE_URL       (Migrations-/Eigentümerrolle)
//   DMS_RUNTIME_DATABASE_URL     (Laufzeitrolle, gleiche DB, andere Rolle)
//   DMS_FRESH_OWNER_DATABASE_URL / DMS_FRESH_RUNTIME_DATABASE_URL
// Alle drei Tests muessen dort laufen und bestehen; kein stiller Skip.
// Lokal (ohne diese Variablen) bleibt ein ausdruecklich gekennzeichneter
// optionaler Ein-Rollen-Modus: die Rechte-SQL wird geprueft, die
// Rollentrennung nur wenn eine separate Rolle vorliegt.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { Client, Pool } = require('../node_modules/pg');
const { hardenAuditTable, separateAuditRoles } = require('../server/dms/dms-audit');
const { isPrivileged } = require('../server/dms/dms-roles');

function loadEnv(file) {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, 'utf8');
  return Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = line.slice(i + 1);
    if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) value = value.slice(1, -1);
    return [line.slice(0, i), value];
  }));
}

const env = loadEnv(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env') || {};
const ownerUrl = process.env.DMS_OWNER_DATABASE_URL || env.DATABASE_URL || null;
const runtimeUrl = process.env.DMS_RUNTIME_DATABASE_URL || env.DATABASE_URL || null;
const freshOwnerUrl = process.env.DMS_FRESH_OWNER_DATABASE_URL || process.env.DMS_FRESH_DATABASE_URL || null;
const freshRuntimeUrl = process.env.DMS_FRESH_RUNTIME_DATABASE_URL || freshOwnerUrl;
const required = process.env.DMS_AUDIT_REQUIRED === '1';

const roleOf = (u) => (u ? decodeURIComponent(new URL(u).username) : null);
const sameDb = (a, b) => { try { return new URL(a).pathname === new URL(b).pathname; } catch { return false; } };
const separate = Boolean(ownerUrl && runtimeUrl && roleOf(ownerUrl) !== roleOf(runtimeUrl) && sameDb(ownerUrl, runtimeUrl));
const freshSeparate = Boolean(freshOwnerUrl && freshRuntimeUrl && roleOf(freshOwnerUrl) !== roleOf(freshRuntimeUrl) && sameDb(freshOwnerUrl, freshRuntimeUrl));

if (!ownerUrl) {
  if (required) {
    console.error('DMS-Audit-Reinheit: DMS_OWNER_DATABASE_URL fehlt im verpflichtenden Modus.');
    process.exit(1);
  }
  console.log('dms-audit-hardening: übersprungen (keine Testdatenbank konfiguriert, lokaler optionaler Modus)');
  module.exports = {};
  return;
}
if (!/(test|demo|iso|audit)/i.test(new URL(ownerUrl).pathname)) {
  console.error(`ABBRUCH: "${new URL(ownerUrl).pathname}" sieht nicht nach einer Testdatenbank aus.`);
  process.exit(1);
}

const ownerPool = new Pool({ connectionString: ownerUrl });
const runtimePool = separate ? new Pool({ connectionString: runtimeUrl }) : null;
const freshOwnerPool = freshOwnerUrl ? new Pool({ connectionString: freshOwnerUrl }) : null;
const freshRuntimePool = freshSeparate ? new Pool({ connectionString: freshRuntimeUrl }) : null;

test.after(async () => {
  await ownerPool.end().catch(() => {});
  if (runtimePool) await runtimePool.end().catch(() => {});
  if (freshOwnerPool) await freshOwnerPool.end().catch(() => {});
  if (freshRuntimePool) await freshRuntimePool.end().catch(() => {});
});

async function canCreateDatabases() {
  const { rows } = await ownerPool.query('SELECT rolcreatedb FROM pg_roles WHERE rolname = current_user');
  return rows[0]?.rolcreatedb === true;
}

async function publicPrivileges(pool, name) {
  const { rows } = await pool.query(
    `SELECT a.privilege_type FROM pg_class c
       CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.oid = to_regclass($1) AND a.grantee = 0`,
    [name]
  );
  return rows.map((row) => row.privilege_type);
}

async function rolePrivileges(pool, roleName, relation) {
  const { rows } = await pool.query(
    `SELECT a.privilege_type FROM pg_class c
       CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.oid = to_regclass($1) AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $2)`,
    [relation, roleName]
  );
  return rows.map((row) => row.privilege_type);
}

async function createEmptyDatabase(prefix) {
  const admin = new Client({ connectionString: ownerUrl });
  await admin.connect();
  const name = `${prefix}_${process.pid}_${Date.now()}`;
  const url = new URL(ownerUrl);
  url.pathname = `/${name}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();
  return url.toString();
}

async function dropDatabase(url) {
  const admin = new Client({ connectionString: ownerUrl });
  await admin.connect();
  const name = new URL(url).pathname.replace(/^\//, '');
  try { await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); } finally { await admin.end(); }
}

async function sequenceName() {
  return (await ownerPool.query(`SELECT pg_get_serial_sequence('public.dms_audit','id') AS s`)).rows[0]?.s;
}

// --- 1) Rechte + Laufzeitrolle ---------------------------------------------
test('hardenAuditTable: PUBLIC-Rechte getrennt und Laufzeitrolle ohne Audit-Schreibrechte', async (t) => {
  if (required && !separate) throw new Error('Verpflichtender Modus: separate Runtime-Rolle fehlt (DMS_RUNTIME_DATABASE_URL)');

  const seq = await sequenceName();
  assert.ok(seq, 'Sequenz von dms_audit.id fehlt');

  // Permissiver Ausgangszustand wie bei einer alten/fehlerhaften Installation.
  await ownerPool.query('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.dms_audit FROM PUBLIC');
  await ownerPool.query('GRANT UPDATE, DELETE, TRUNCATE, INSERT ON TABLE public.dms_audit TO PUBLIC');
  await ownerPool.query(`GRANT UPDATE, USAGE, SELECT ON SEQUENCE ${seq} TO PUBLIC`);

  const hardened = await hardenAuditTable(ownerPool);
  assert.equal(hardened.ok, true, JSON.stringify(hardened));
  assert.equal(hardened.skipped, false);

  if (separate) {
    await separateAuditRoles(ownerPool, roleOf(runtimeUrl));
  }

  const tablePrivs = await publicPrivileges(ownerPool, 'public.dms_audit');
  for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE']) {
    assert.ok(!tablePrivs.includes(privilege), `PUBLIC-${privilege} auf dms_audit darf nicht existieren`);
  }
  assert.equal(tablePrivs.length, 0, 'PUBLIC soll keine Rechte auf dms_audit haben (kein alternativer Schreibweg)');

  const seqPrivs = await publicPrivileges(ownerPool, seq);
  assert.equal(seqPrivs.length, 0, 'PUBLIC soll keine Rechte auf der Audit-Sequenz haben');

  if (separate) {
    const runtimeRole = roleOf(runtimeUrl);
    const [{ rows: roleRows }] = await ownerPool.query('SELECT rolsuper FROM pg_roles WHERE rolname=$1', [runtimeRole]);
    assert.equal(roleRows[0].rolsuper, false, 'Laufzeitrolle darf kein Superuser sein');
    const owner = (await ownerPool.query(
      `SELECT tableowner FROM pg_tables WHERE schemaname='public' AND tablename='dms_audit'`
    )).rows[0].tableowner;
    assert.notEqual(owner, runtimeRole, 'Laufzeitrolle darf nicht Eigentümerin von dms_audit sein');
    assert.equal(await isPrivileged(ownerPool, runtimeRole), false, 'Laufzeitrolle darf nicht Superuser-Mitglied sein');

    const runtimeTable = await rolePrivileges(ownerPool, runtimeRole, 'public.dms_audit');
    for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE']) {
      assert.ok(!runtimeTable.includes(privilege), `Laufzeitrolle darf ${privilege} auf dms_audit nicht haben`);
    }
    assert.ok(runtimeTable.includes('INSERT') && runtimeTable.includes('SELECT'), 'Laufzeitrolle braucht INSERT/SELECT');

    const runtimeSeq = await rolePrivileges(ownerPool, runtimeRole, seq);
    assert.ok(!runtimeSeq.includes('UPDATE'), 'Laufzeitrolle darf die Sequenz nicht per UPDATE/setval veraendern');
    assert.ok(runtimeSeq.includes('USAGE'), 'Laufzeitrolle braucht USAGE/nextval fuer neue Eintraege');

    // Praktischer Nachweis: Schreiben/Ändern/Löschen scheitert, Einfügen/Lesen funktioniert.
    await assert.rejects(
      runtimePool.query('UPDATE dms_audit SET result=$1 WHERE document_id IS NULL', ['ok']),
      /permission denied/
    );
    await assert.rejects(runtimePool.query('DELETE FROM dms_audit WHERE document_id IS NULL'), /permission denied/);
    await assert.rejects(runtimePool.query('SELECT setval($1, 1)', [seq]), /permission denied/);
    await runtimePool.query(
      "INSERT INTO dms_audit (user_id, user_email, action, document_id, result, detail) " +
      "VALUES (NULL,'dms-audit-hardening-test','permission',NULL,'ok','{}')"
    );
    const visible = await runtimePool.query("SELECT count(*)::int n FROM dms_audit WHERE user_email='dms-audit-hardening-test'");
    assert.equal(visible.rows[0].n, 1, 'Laufzeitrolle muss Audit-Einträge lesen/können einfügen');
  } else {
    console.log('lokal: Rollentrennung nicht geprüft (eine Rolle) – nur PUBLIC-ACL-Rechte');
  }

  // Aufräumen: PUBLIC-Rechte entziehen, Testzeile löschen.
  await ownerPool.query("DELETE FROM dms_audit WHERE user_email='dms-audit-hardening-test'").catch(() => {});
  await ownerPool.query('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.dms_audit FROM PUBLIC').catch(() => {});
  await ownerPool.query(`REVOKE UPDATE, USAGE, SELECT ON SEQUENCE ${seq} FROM PUBLIC`).catch(() => {});
});

// --- 2) Ohne Tabelle (frische Datenbank) ------------------------------------
test('hardenAuditTable: ohne dms_audit (vor den Migrationen) überspringt ohne Fehler', async (t) => {
  let url = freshOwnerUrl;
  let owns = false;
  if (!url) {
    if (required) throw new Error('Verpflichtender Modus: frische Datenbank (DMS_FRESH_OWNER_DATABASE_URL) fehlt');
    if (!(await canCreateDatabases())) {
      console.log('dms-audit-hardening: Test übersprungen – kein CREATEDB und keine frische Datenbank konfiguriert (lokaler optionaler Modus)');
      return t.skip('Keine CREATEDB-/Frische-Datenbank für diesen lokalen optionalen Test');
    }
    url = await createEmptyDatabase('wwp_dms_empty');
    owns = true;
  }
  const p = new Pool({ connectionString: url });
  try {
    const result = await hardenAuditTable(p);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.skipped, true, 'Ohne Tabelle soll übersprungen werden, nicht fehlschlagen');
  } finally {
    await p.end().catch(() => {});
    if (owns) await dropDatabase(url).catch(() => {});
  }
});

// --- Serverstart auf frischer Datenbank -------------------------------------
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const port = srv.address().port; srv.close(() => resolve(port)); });
  });
}

function waitForListening(child, port, getLog, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      const sock = net.connect(port, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(); });
      sock.once('error', () => {
        sock.destroy();
        if (child.exitCode !== null || child.signalCode !== null) return reject(new Error(`Server beendet vor dem Lauschen (${child.exitCode}/${child.signalCode})\n${getLog()}`));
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

test('Serverstart auf frischer Datenbank: Rechte erst nach Migrationen, Laufzeitrolle nicht Eigentümer', async (t) => {
  let ownerUrlFresh = freshOwnerUrl;
  let runtimeUrlFresh = freshRuntimeUrl;
  let owns = false;
  if (!ownerUrlFresh) {
    if (required) throw new Error('Verpflichtender Modus: frische Datenbank fuer den Serverstart fehlt');
    if (!(await canCreateDatabases())) {
      console.log('dms-audit-hardening: Test übersprungen – kein CREATEDB und keine frische Datenbank konfiguriert (lokaler optionaler Modus)');
      return t.skip('Keine CREATEDB-/Frische-Datenbank für diesen lokalen optionalen Test');
    }
    ownerUrlFresh = await createEmptyDatabase('wwp_dms_fresh');
    runtimeUrlFresh = ownerUrlFresh;
    owns = true;
  }
  const dual = Boolean(runtimeUrlFresh && roleOf(ownerUrlFresh) !== roleOf(runtimeUrlFresh) && sameDb(ownerUrlFresh, runtimeUrlFresh));
  if (required && !dual) throw new Error('Verpflichtender Modus: separate frische Runtime-Rolle fehlt');

  const base = fs.mkdtempSync('/tmp/wwp-dms-fresh-');
  const port = await freePort();
  const child = spawn(process.execPath, ['server/index.js'], {
    env: {
      ...process.env, ...loadEnv(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env'),
      MIGRATION_DATABASE_URL: ownerUrlFresh,
      DATABASE_URL: dual ? runtimeUrlFresh : ownerUrlFresh,
      PORT: String(port), HOST: '127.0.0.1',
      DMS_STORAGE_DIR: path.join(base, 'dms'),
      BACKUP_DIR: path.join(base, 'backups'),
      SEED_TEST_DATA: 'false',
      NODE_ENV: 'test'
    },
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });

  try {
    await waitForListening(child, port, () => log);
    assert.ok(!log.includes('Audit-Rechte konnten nicht gesperrt'), `Sperre fehlgeschlagen:\n${log}`);
    assert.ok(!log.includes('Least-Privilege-Trennung nicht erfolgreich'), `Trennung fehlgeschlagen:\n${log}`);

    const check = new Client({ connectionString: ownerUrlFresh });
    await check.connect();
    try {
      const tablePrivs = (await check.query(
        `SELECT a.privilege_type FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
          WHERE c.relname='dms_audit' AND c.relkind='r' AND a.grantee=0`
      )).rows.map((r) => r.privilege_type);
      for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE']) {
        assert.ok(!tablePrivs.includes(privilege), `PUBLIC-${privilege} nach frischem Start`);
      }

      if (dual) {
        const runtimeRole = roleOf(runtimeUrlFresh);
        const owner = (await check.query(
          `SELECT tableowner FROM pg_tables WHERE schemaname='public' AND tablename='dms_audit'`
        )).rows[0].tableowner;
        assert.notEqual(owner, runtimeRole, 'Laufzeitrolle ist nach dem Start Eigentümerin von dms_audit');
        const { rows: rr } = await check.query('SELECT rolsuper FROM pg_roles WHERE rolname=$1', [runtimeRole]);
        assert.equal(rr[0].rolsuper, false, 'Laufzeitrolle ist Superuser');
        assert.equal(await isPrivileged(check, runtimeRole), false, 'Laufzeitrolle ist Superuser-Mitglied');

        const runtimeTable = (await check.query(
          `SELECT a.privilege_type FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
            WHERE c.oid='public.dms_audit'::regclass AND a.grantee=(SELECT oid FROM pg_roles WHERE rolname=$1)`,
          [runtimeRole]
        )).rows.map((r) => r.privilege_type);
        for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE']) {
          assert.ok(!runtimeTable.includes(privilege), `Laufzeitrolle hat ${privilege} auf dms_audit nach dem Start`);
        }
        assert.ok(runtimeTable.includes('INSERT') && runtimeTable.includes('SELECT'), 'Laufzeitrolle braucht INSERT/SELECT');

        const seq = (await check.query(`SELECT pg_get_serial_sequence('public.dms_audit','id') AS s`)).rows[0].s;
        const runtimeSeq = (await check.query(
          `SELECT a.privilege_type FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
            WHERE c.oid=to_regclass($1) AND a.grantee=(SELECT oid FROM pg_roles WHERE rolname=$2)`,
          [seq, runtimeRole]
        )).rows.map((r) => r.privilege_type);
        assert.ok(!runtimeSeq.includes('UPDATE'), 'Laufzeitrolle darf die Sequenz nicht per UPDATE setzen');
        assert.ok(runtimeSeq.includes('USAGE'), 'Laufzeitrolle braucht USAGE/nextval');
      } else {
        console.log('lokal: Serverstart im Ein-Rollen-Modus – Rollentrennung nur CI geprüft');
      }
    } finally {
      await check.end();
    }
  } finally {
    await stopServer(child);
    if (owns) await dropDatabase(ownerUrlFresh).catch(() => {});
    fs.rmSync(base, { recursive: true, force: true });
  }
});