// Backup-/Restore-Test (NUR gegen die isolierte Testdatenbank!)
//
// Das Skript stellt sicher, dass es NIE die Produktionsdatenbank beruehrt:
// Es verweigert jede Datenbank, deren Name nicht eindeutig als Testdatenbank
// erkennbar ist.
//
// Ablauf:
//  1. Alle Tabellen im Schema public auflisten und je Tabelle Zeilenzahl
//     und Inhaltspruefsumme (sortierte md5-Summen) bestimmen.
//  2. Ein echtes Backup-Artefakt schreiben (JSON pro Tabelle, gzip).
//  3. In ein separates Schema restore_check wiederherstellen.
//  4. Pruefsummen von Original und Wiederherstellung vergleichen.
//  5. restore_check wieder entfernen.
//
// Einschraenkung (ehrlich): Das ist ein logischer Daten-Backup-Test ueber
// den pg-Treiber. Ein binaerer pg_dump/psql-Restore liess sich auf diesem
// Rechner nicht ausfuehren (kein pg_dump, kein Docker-Zugriff).
'use strict';
const fs = require('fs');
const path = require('path');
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

const envFile = process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env';
const env = loadEnv(envFile);
const DATABASE_URL = env.DATABASE_URL;
const dbName = new URL(DATABASE_URL).pathname.replace(/^\//, '');

// Sicherheitsgrenze: ausschliesslich Testdatenbanken.
if (!/(test|demo|iso)/i.test(dbName)) {
  console.error(`ABBRUCH: "${dbName}" sieht nicht nach einer Testdatenbank aus.`);
  process.exit(1);
}

const RESTORE_SCHEMA = 'restore_check';
const BACKUP_DIR = path.join(__dirname, '..', 'backups');

async function main() {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  const results = [];
  try {
    const tables = (await client.query(
      `SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`
    )).rows.map((r) => r.tablename);

    // 1. Pruefsummen des Originals
    async function checksums(schema) {
      const out = {};
      for (const table of tables) {
        const q = `SELECT count(*)::int AS n, COALESCE(md5(string_agg(h, '' ORDER BY h)), 'leer') AS sum
                   FROM (SELECT md5(t::text) AS h FROM "${schema}"."${table}" t) s`;
        try {
          const row = (await client.query(q)).rows[0];
          out[table] = `${row.n}:${row.sum.slice(0, 12)}`;
        } catch (error) {
          out[table] = `FEHLER:${error.code}`;
        }
      }
      return out;
    }
    const before = await checksums('public');

    // 2. Backup-Artefakt schreiben
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupFile = path.join(BACKUP_DIR, `wachtwerk-test-${stamp}.json.gz`);
    const dump = {};
    // Zeitstempel als Text sichern: JavaScript-Zeitstempel koennen nur
    // Millisekunden - sonst gingen die Mikrosekunden verloren.
    for (const table of tables) {
      const cols = (await client.query(
        `SELECT column_name, data_type FROM information_schema.columns
         WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [table]
      )).rows;
      // date ebenfalls als Text: der JS-Treiber macht daraus sonst einen Zeitstempel
      // mit Zeitzone, und beim Zurueckschreiben verschiebt sich der Tag.
      const asText = (c) => c.data_type.includes('timestamp') || c.data_type === 'date' || c.data_type === 'json' || c.data_type === 'jsonb';
      const select = cols.map((c) => (asText(c)
        ? `"${c.column_name}"::text AS "${c.column_name}"` : `"${c.column_name}"`)).join(',');
      dump[table] = (await client.query(`SELECT ${select} FROM public."${table}"`)).rows;
      dump[`__types__${table}`] = Object.fromEntries(cols.map((c) => [c.column_name, c.data_type]));
    }
    fs.writeFileSync(backupFile, zlib.gzipSync(JSON.stringify(dump)));
    fs.chmodSync(backupFile, 0o600);
    const written = JSON.parse(zlib.gunzipSync(fs.readFileSync(backupFile)).toString());
    results.push(['Backup-Datei geschrieben und lesbar', tables.every((t) => Array.isArray(written[t]) && written[`__types__${t}`]), `${backupFile} (${fs.statSync(backupFile).size} Bytes)`]);

    // 3. Wiederherstellung in eigenes Schema
    await client.query(`DROP SCHEMA IF EXISTS ${RESTORE_SCHEMA} CASCADE`);
    await client.query(`CREATE SCHEMA ${RESTORE_SCHEMA}`);
    for (const table of tables) {
      // Struktur inkl. Spaltentypen kopieren, ohne Fremdschluessel auf public zu zeigen.
      await client.query(`CREATE TABLE ${RESTORE_SCHEMA}."${table}" (LIKE public."${table}")`);
      const types = written[`__types__${table}`] || {};
      for (const row of written[table]) {
        const cols = Object.keys(row);
        if (!cols.length) continue;
        const values = cols.map((c) => row[c]);
        const placeholders = cols.map((c, i) => (['json', 'jsonb', 'date', 'timestamp with time zone', 'timestamp without time zone'].includes(types[c])
          ? `$${i + 1}::${types[c]}` : `$${i + 1}`)).join(',');
        try {
          await client.query(`INSERT INTO ${RESTORE_SCHEMA}."${table}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${placeholders})`, values);
        } catch (error) {
          // jsonb-Spalten kommen ggf. als Objekt - dann als JSON-Text senden.
          const textValues = values.map((v, i) => (v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v));
          await client.query(`INSERT INTO ${RESTORE_SCHEMA}."${table}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${placeholders})`, textValues);
        }
      }
    }

    // 4. Vergleich
    const after = await checksums(RESTORE_SCHEMA);
    for (const table of tables) {
      results.push([`Tabelle ${table}`, before[table] === after[table], `${before[table]} -> ${after[table]}`]);
    }

    // 5. Aufraeumen
    await client.query(`DROP SCHEMA ${RESTORE_SCHEMA} CASCADE`);
    results.push(['Wiederherstellungsschema wieder entfernt', true, '']);
  } finally {
    await client.end();
  }

  let failed = 0;
  for (const [name, ok, info] of results) {
    if (!ok) failed += 1;
    console.log(`${ok ? 'BESTANDEN' : 'FEHLGESCHLAGEN'}\t${name}\t${info}`);
  }
  console.log(`Ergebnis: ${results.length - failed}/${results.length}`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => { console.error('FEHLER:', error.message); process.exit(1); });
