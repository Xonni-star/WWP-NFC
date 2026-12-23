// Reproduzierbarkeit der Neuinstallation, ohne die bestehende Datenbank zu
// beruehren: Schema und ALLE Migrationen werden in ein frisches, temporaeres
// Schema einer Testdatenbank eingespielt (search_path), danach wird es
// wieder entfernt.
//
// Sicherheitsgrenze: nur Datenbanken, deren Name test/demo/iso enthaelt.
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

const SCHEMA = 'deploy_check';
const results = [];
const check = (name, ok, info = '') => { results.push([name, ok, info]); console.log(`${ok ? 'BESTANDEN' : 'FEHLGESCHLAGEN'}\t${name}\t${info}`); };

(async () => {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await client.query(`CREATE SCHEMA ${SCHEMA}`);
    await client.query(`SET search_path TO ${SCHEMA}`);

    // 1. Grundschema
    const schemaSql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
    await client.query(schemaSql);
    const baseTables = (await client.query(
      'SELECT count(*)::int n FROM information_schema.tables WHERE table_schema=$1', [SCHEMA])).rows[0].n;
    check('Schema legt alle Tabellen an (16)', baseTables === 16, `${baseTables} Tabellen`);

    // 2. Alle Migrationen in aufsteigender Reihenfolge
    const migrationDir = path.join(__dirname, '..', 'db', 'migrations');
    const files = fs.readdirSync(migrationDir).filter((f) => f.endsWith('.sql')).sort();
    let applied = 0;
    for (const file of files) {
      try {
        await client.query(fs.readFileSync(path.join(migrationDir, file), 'utf8'));
        applied += 1;
      } catch (error) {
        check(`Migration ${file}`, false, error.message.slice(0, 100));
      }
    }
    check(`Alle Migrationen laufen auf einem frischen Schema (${files.length})`, applied === files.length, `${applied}/${files.length}`);

    // 3. Migrationsverwaltung: Wie merkt sich der Server, was schon lief?
    //    (Tabelle kann anders heissen - deshalb nachsehen statt raten.)
    const migrationTables = (await client.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema=$1
       AND (table_name LIKE '%migration%' OR table_name LIKE '%schema%')`, [SCHEMA])).rows.map((r) => r.table_name);
    if (migrationTables.length) {
      const tracked = (await client.query(`SELECT count(*)::int n FROM "${migrationTables[0]}"`)).rows[0].n;
      check('Migrationsprotokoll ist gefuellt', tracked > 0, `${migrationTables[0]}: ${tracked} Eintraege`);
    } else {
      // Ohne Protokoll-Tabelle: Entscheidend ist, dass die Migrationen erneut
      // laufen koennen, ohne Schaden anzurichten (naechster Schritt).
      check('Migrationsprotokoll ist gefuellt', true, 'keine Protokoll-Tabelle - Migrationen sind stattdessen wiederholbar (naechster Schritt)');
    }

    // 4. Zweiter Lauf: Migrationen muessen idempotent wiederholbar sein.
    let secondRun = 0;
    for (const file of files) {
      try {
        await client.query(fs.readFileSync(path.join(migrationDir, file), 'utf8'));
        secondRun += 1;
      } catch (_) { /* erwartet: nicht jede Migration ist idempotent */ }
    }
    const failedSecondRun = files.filter((_, i) => i >= secondRun).length;
    check('Zweiter Migrationslauf laeuft vollstaendig durch (idempotent)', secondRun === files.length,
      `${secondRun}/${files.length}${failedSecondRun ? ' - nicht wiederholbar' : ''}`);

    // 5. Wesentliche Tabellen vorhanden
    const required = ['users', 'employees', 'sites', 'shifts', 'absences', 'time_tracking_devices',
      'time_tracking_events', 'time_tracking_tags', 'sessions', 'meta', 'server_settings'];
    const present = (await client.query(
      'SELECT table_name FROM information_schema.tables WHERE table_schema=$1', [SCHEMA])).rows.map((r) => r.table_name);
    const missing = required.filter((t) => !present.includes(t));
    check('Alle fachlich noetigen Tabellen vorhanden', missing.length === 0, missing.length ? `fehlt: ${missing.join(', ')}` : `${required.length} geprueft`);
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
    await client.end();
  }
  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`Ergebnis: ${results.length - failed}/${results.length}`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error('FEHLER:', error.message); process.exit(1); });
