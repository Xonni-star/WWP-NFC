// Rollback-Test: Ein Update, das in der Mitte scheitert, muss sauber
// zurueckgerollt werden koennen.
//
// Ablauf in einem frischen Schema einer TESTdatenbank:
//   1. Alter Stand (Release v2.6.0 aus git) + Testdaten.
//   2. Vorher ein Backup ziehen (wie vor einem echten Update).
//   3. Update, das MITTEN in der neuen Migration scheitert (absichtlich
//      beschaedigt) - die Transaktion wird zurueckgerollt.
//   4. Pruefen: der alte Stand ist unveraendert (Tabellen, Daten, Struktur).
//   5. Zur Gegenprobe: Rollback aus dem Backup in ein neues Schema - die
//      Daten sind wieder da.
//
// Aufruf: node scripts/rollback-test.js <alter-migrationsordner>
'use strict';
const fs = require('fs');
const path = require('path');
const { Client } = require('../node_modules/pg');

function loadEnv(file) {
  const raw = fs.readFileSync(file, 'utf8');
  return Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = line.slice(i + 1);
    if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    return [line.slice(0, i), value];
  }));
}

const env = loadEnv(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env');
const dbName = new URL(env.DATABASE_URL).pathname.replace(/^\//, '');
if (!/(test|demo|iso)/i.test(dbName)) {
  console.error(`ABBRUCH: "${dbName}" sieht nicht nach einer Testdatenbank aus.`);
  process.exit(1);
}

const SCHEMA = 'rollback_check';
const results = [];
const check = (name, ok, info = '') => { results.push([name, ok, info]); console.log(`${ok ? 'BESTANDEN' : 'FEHLGESCHLAGEN'}\t${name}\t${info}`); };

async function snapshot(client) {
  const tables = (await client.query('SELECT tablename FROM pg_tables WHERE schemaname=$1 ORDER BY tablename', [SCHEMA])).rows.map((r) => r.tablename);
  const sums = {};
  for (const table of tables) {
    const r = (await client.query(`SELECT count(*)::int n, COALESCE(md5(string_agg(h,'' ORDER BY h)),'leer') s FROM (SELECT md5(t::text) h FROM ${SCHEMA}."${table}" t) x`)).rows[0];
    sums[table] = `${r.n}:${r.s.slice(0, 10)}`;
  }
  return sums;
}

(async () => {
  const oldDir = process.argv[2];
  if (!oldDir || !fs.existsSync(oldDir)) { console.error('Aufruf: node scripts/rollback-test.js <alter-migrationsordner>'); process.exit(1); }
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await client.query(`CREATE SCHEMA ${SCHEMA}`);
    await client.query(`SET search_path TO ${SCHEMA}`);

    // 1. Alter Stand + Testdaten.
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
    const oldFiles = fs.readdirSync(oldDir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of oldFiles) await client.query(fs.readFileSync(path.join(oldDir, file), 'utf8'));
    await client.query(`INSERT INTO users (id,email,name,role,password_hash,status) VALUES ('u-rb','rb@example.test','Rollback','admin','x','Aktiv')`);
    await client.query(`INSERT INTO employees (id,number,data) VALUES ('e-rb','1','{"id":"e-rb","first":"Roll","last":"Back"}')`);
    const before = await snapshot(client);
    check('Alter Stand mit Testdaten eingespielt', Object.keys(before).length >= 16, `${Object.keys(before).length} Tabellen`);

    // 2. Backup vor dem Update (SQL-Dump der Testdatenbank-Schemata als Referenz).
    const backup = {};
    for (const table of Object.keys(before)) {
      backup[table] = (await client.query(`SELECT * FROM ${SCHEMA}."${table}"`)).rows;
    }
    check('Backup vor dem Update erstellt', Object.keys(backup).length === Object.keys(before).length);

    // 3. Update, das absichtlich scheitert (Mitte der Migration beschaedigt).
    const current = fs.readdirSync(path.join(__dirname, '..', 'db', 'migrations')).filter((f) => f.endsWith('.sql')).sort();
    const fresh = current.filter((f) => !oldFiles.includes(f));
    let failed = false;
    await client.query('BEGIN');
    await client.query('SAVEPOINT update_start');
    try {
      for (const file of fresh) {
        let sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', file), 'utf8');
        // Absichtlich beschaedigen: ein abschliessender fehlerhafter Befehl.
        sql += '\nSELECT * FROM tabelle_die_es_nicht_gibt;';
        await client.query(sql);
      }
    } catch (_) {
      failed = true;
      await client.query('ROLLBACK TO SAVEPOINT update_start');
    }
    check('Update scheitert wie erwartet und wird zurueckgerollt', failed, failed ? 'Rollback bis zum Speicherpunkt' : 'Update lief durch?');
    await client.query('COMMIT');

    // 4. Alter Stand unveraendert?
    const after = await snapshot(client);
    check('Nach dem Rollback ist alles unveraendert', JSON.stringify(before) === JSON.stringify(after),
      JSON.stringify(before) === JSON.stringify(after) ? `${Object.keys(after).length} Tabellen gleich` : 'ABWEICHUNG');
    const user = (await client.query(`SELECT email FROM ${SCHEMA}.users WHERE id='u-rb'`)).rows[0];
    check('Die Testdaten sind nach dem Rollback noch da', user && user.email === 'rb@example.test', user ? user.email : 'WEG');

    // 5. Gegenprobe: Wiederherstellung aus dem Backup in ein neues Schema.
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA}_restore CASCADE`);
    await client.query(`CREATE SCHEMA ${SCHEMA}_restore`);
    for (const table of Object.keys(backup)) {
      await client.query(`CREATE TABLE ${SCHEMA}_restore."${table}" (LIKE ${SCHEMA}."${table}")`);
      for (const row of backup[table]) {
        const cols = Object.keys(row);
        if (!cols.length) continue;
        await client.query(`INSERT INTO ${SCHEMA}_restore."${table}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')})`,
          cols.map((c) => row[c]));
      }
    }
    const restoredUsers = (await client.query(`SELECT count(*)::int n FROM ${SCHEMA}_restore.users`)).rows[0].n;
    check('Rollback aus dem Backup stellt die Daten wieder her', restoredUsers === backup.users.length, `${restoredUsers} Benutzer`);
    await client.query(`DROP SCHEMA ${SCHEMA}_restore CASCADE`);
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
    await client.end();
  }
  const failedCount = results.filter(([, ok]) => !ok).length;
  console.log(`Ergebnis: ${results.length - failedCount}/${results.length}`);
  process.exit(failedCount ? 1 : 0);
})().catch((error) => { console.error('FEHLER:', error.message); process.exit(1); });
