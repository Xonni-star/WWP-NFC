// Aktualisierung einer BESTEHENDEN Datenbank nachweisen: Schema + Migrationen
// eines alten Release-Stands einspielen, danach die neuen Migrationen - alles
// in einem frischen, temporaeren Schema einer Testdatenbank.
//
// Aufruf: node scripts/deploy-update-test.js <alter-migrationsordner>
// Der alte Stand kommt aus git (z. B. /tmp/old-schema), damit nichts erfunden wird.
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

const SCHEMA = 'update_check';
const results = [];
const check = (name, ok, info = '') => { results.push([name, ok, info]); console.log(`${ok ? 'BESTANDEN' : 'FEHLGESCHLAGEN'}\t${name}\t${info}`); };

(async () => {
  const oldDir = process.argv[2];
  if (!oldDir || !fs.existsSync(oldDir)) { console.error('Aufruf: node scripts/deploy-update-test.js <alter-migrationsordner>'); process.exit(1); }
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await client.query(`CREATE SCHEMA ${SCHEMA}`);
    await client.query(`SET search_path TO ${SCHEMA}`);

    // 1. Alter Stand: Schema + alte Migrationen
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
    const oldFiles = fs.readdirSync(oldDir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of oldFiles) await client.query(fs.readFileSync(path.join(oldDir, file), 'utf8'));
    const oldTables = (await client.query('SELECT count(*)::int n FROM information_schema.tables WHERE table_schema=$1', [SCHEMA])).rows[0].n;
    check(`Alter Stand eingespielt (${oldFiles.length} Migrationen)`, oldTables >= 16, `${oldTables} Tabellen`);

    // 2. Testdaten wie im Altsystem
    await client.query(`INSERT INTO users (id,email,name,role,password_hash,status) VALUES ('u-alt','alt@example.test','Alt','admin','x','Aktiv')`);
    await client.query(`INSERT INTO employees (id,number,data) VALUES ('e-alt','1','{"id":"e-alt","first":"Alt","last":"Mitarbeiter"}')`);

    // 3. Aktualisierung: nur die NEUEN Migrationen
    const current = fs.readdirSync(path.join(__dirname, '..', 'db', 'migrations')).filter((f) => f.endsWith('.sql')).sort();
    const fresh = current.filter((f) => !oldFiles.includes(f));
    let applied = 0;
    for (const file of fresh) {
      try {
        await client.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', file), 'utf8'));
        applied += 1;
      } catch (error) {
        check(`Neue Migration ${file}`, false, error.message.slice(0, 100));
      }
    }
    check(`Neue Migrationen laufen auf dem alten Stand (${fresh.length})`, applied === fresh.length, `${applied}/${fresh.length}: ${fresh.join(', ')}`);

    // 4. Bestehende Daten unveraendert?
    const user = (await client.query("SELECT email FROM users WHERE id='u-alt'")).rows[0];
    const employee = (await client.query("SELECT data->>'last' AS last FROM employees WHERE id='e-alt'")).rows[0];
    check('Bestehende Benutzerdaten bleiben erhalten', user && user.email === 'alt@example.test', user ? user.email : 'DATENSATZ WEG');
    check('Bestehende Mitarbeiterdaten bleiben erhalten', employee && employee.last === 'Mitarbeiter', employee ? employee.last : 'DATENSATZ WEG');
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
    await client.end();
  }
  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`Ergebnis: ${results.length - failed}/${results.length}`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error('FEHLER:', error.message); process.exit(1); });
