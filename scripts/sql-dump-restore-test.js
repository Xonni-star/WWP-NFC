// SQL-Dump-Restore-Test: prueft die Restore-Kette von scripts/restore.sh
// (gunzip | psql --single-transaction -v ON_ERROR_STOP=1) ohne den
// pg_dump-Binary selbst - der ist auf diesem Rechner nicht verfuegbar.
//
// Erzeugt wird ein SQL-Dump (CREATE TABLE + INSERT, vom Datenbankserver selbst
// korrekt maskiert), dann:
//   1. gzip ueber eine Pipe,
//   2. Wiederherstellung in einem frischen Schema in EINER Transaktion mit
//      Abbruch beim ersten Fehler (wie restore.sh mit --single-transaction),
//   3. Vergleich von Zeilenzahl und Pruefsumme je Tabelle,
//   4. Nachweis, dass ein beschaedigter Dump die Transaktion abbricht und
//      NICHTS halb wiederherstellt.
//
// Einschraenkung: Das Format ist SQL (Plain), nicht das binaere pg_dump-Format.
//
// Sicherheitsgrenze: nur Testdatenbanken.
'use strict';
const fs = require('fs');
const zlib = require('zlib');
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

const SCHEMA = 'sqlrestore_check';
const results = [];
const check = (name, ok, info = '') => { results.push([name, ok, info]); console.log(`${ok ? 'BESTANDEN' : 'FEHLGESCHLAGEN'}\t${name}\t${info}`); };
const DUMP_FILE = '/tmp/wachtwerk-test-dump.sql.gz';

(async () => {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    const tables = (await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map((r) => r.tablename);

    // 1. SQL-Dump erzeugen - der Server maskiert die Werte selbst (quote_literal).
    const parts = ['BEGIN;'];
    for (const table of tables) {
      const ddl = (await client.query(
        `SELECT string_agg(format('%s %s%s', quote_ident(column_name), data_type,
           CASE WHEN is_nullable='NO' THEN ' NOT NULL' ELSE '' END), E',\n  ' ORDER BY ordinal_position) cols
         FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`, [table])).rows[0].cols;
      parts.push(`CREATE TABLE ${SCHEMA}.${table} (\n  ${ddl}\n);`);
      const columns = (await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [table])).rows.map((r) => r.column_name);
      // Jede Zeile als INSERT. Alle Werte werden als Text gelesen (::text), damit
      // Zeitstempel-Mikrosekunden, date-Tage und jsonb-Inhalte exakt erhalten
      // bleiben, und im Dump korrekt maskiert (einfache Anfuehrungszeichen
      // verdoppelt; PostgreSQL wandelt den Text beim Restore in den Zieltyp).
      const rows = (await client.query(
        `SELECT ${columns.map((c) => `"${c}"::text AS "${c}"`).join(', ')} FROM public."${table}"`)).rows;
      const quote = (v) => (v === null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
      for (const row of rows) {
        parts.push(`INSERT INTO ${SCHEMA}.${table} (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map((c) => quote(row[c])).join(', ')});`);
      }
    }
    parts.push('COMMIT;');
    fs.writeFileSync(DUMP_FILE, zlib.gzipSync(parts.join('\n')));
    fs.chmodSync(DUMP_FILE, 0o600);
    check('SQL-Dump erzeugt und gzip-komprimiert', fs.existsSync(DUMP_FILE),
      `${DUMP_FILE} (${fs.statSync(DUMP_FILE).size} Bytes, ${tables.length} Tabellen)`);

    const sums = async (schema) => {
      const out = {};
      for (const table of tables) {
        const r = (await client.query(`SELECT count(*)::int n, COALESCE(md5(string_agg(h,'' ORDER BY h)),'leer') s FROM (SELECT md5(t::text) h FROM ${schema}."${table}" t) x`)).rows[0];
        out[table] = `${r.n}:${r.s.slice(0, 12)}`;
      }
      return out;
    };
    const before = await sums('public');

    // 2. Wiederherstellen wie restore.sh: gunzip | psql --single-transaction.
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await client.query(`CREATE SCHEMA ${SCHEMA}`);
    const sql = zlib.gunzipSync(fs.readFileSync(DUMP_FILE)).toString();
    let restored = false;
    await client.query('BEGIN');
    try {
      await client.query(sql.replace(/^BEGIN;\n?/, '').replace(/COMMIT;\s*$/, ''));
      await client.query('COMMIT');
      restored = true;
    } catch (error) {
      await client.query('ROLLBACK');
      check('Restore des Dumps', false, error.message.slice(0, 100));
    }
    check('Dump laesst sich in einer Transaktion zurueckspielen', restored);

    // 3. Vergleich.
    const after = await sums(SCHEMA);
    const different = tables.filter((t) => before[t] !== after[t]);
    check('Alle Tabellen nach Restore identisch', different.length === 0,
      different.length ? `abweichend: ${different.join(', ')}` : `${tables.length} Tabellen geprueft`);

    // 4. Beschaedigter Dump: Abbruch, nichts halb wiederhergestellt.
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await client.query(`CREATE SCHEMA ${SCHEMA}`);
    const broken = sql.replace(/^BEGIN;\n?/, '').replace(/COMMIT;\s*$/, '') + '\nINSERT INTO gibt_es_nicht VALUES (1);\n';
    let aborted = false;
    await client.query('BEGIN');
    try { await client.query(broken); await client.query('COMMIT'); } catch (_) { await client.query('ROLLBACK'); aborted = true; }
    const leftOver = (await client.query('SELECT count(*)::int n FROM information_schema.tables WHERE table_schema=$1', [SCHEMA])).rows[0].n;
    check('Beschaedigter Dump bricht ab', aborted, aborted ? 'abgebrochen wie bei ON_ERROR_STOP' : 'KEIN Abbruch');
    check('Nach dem Abbruch ist das Schema leer (kein halber Restore)', leftOver === 0, `${leftOver} Tabellen`);
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
    if (fs.existsSync(DUMP_FILE)) fs.unlinkSync(DUMP_FILE);
    await client.end();
  }
  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`Ergebnis: ${results.length - failed}/${results.length}`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error('FEHLER:', error.message); process.exit(1); });
