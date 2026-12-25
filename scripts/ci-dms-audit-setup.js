// CI-Setup fuer den DMS-Audit-Job:
// - erzeugt eine Migrations-/Eigentümerrolle und eine getrennte Laufzeitrolle
//   (beide ohne Superuser/CREATEDB),
// - legt zwei isolierte Datenbanken an (eine für die Rechte-Tests, eine leere
//   fuer den Serverstart),
// - gibt der Laufzeitrolle CONNECT/USAGE auf dem Schema,
// - schreibt eine Env-Datei mit den vier URLs (Passwoerter werden nur in diese
//   Datei geschrieben, nicht ins Protokoll).
//
// Aufruf: node scripts/ci-dms-audit-setup.js > "$RUNNER_TEMP/dms-audit.env"
'use strict';

const { Client } = require('pg');

const HOST = process.env.PGHOST || '127.0.0.1';
const PORT = process.env.PGPORT || '5432';
const SUPERUSER = process.env.PGUSER || 'postgres';
const SUPERPASSWORD = process.env.PGPASSWORD || 'postgres';

function rand(bytes = 18) {
  return require('crypto').randomBytes(bytes).toString('hex');
}

async function main() {
  const migratorPassword = rand();
  const runtimePassword = rand();
  const admin = new Client({ host: HOST, port: PORT, user: SUPERUSER, password: SUPERPASSWORD, database: 'postgres' });
  await admin.connect();

  await admin.query(`CREATE ROLE wwp_migrator LOGIN PASSWORD '${migratorPassword}' NOSUPERUSER NOCREATEDB NOBYPASSRLS`);
  await admin.query(`CREATE ROLE wwp_app LOGIN PASSWORD '${runtimePassword}' NOSUPERUSER NOCREATEDB NOBYPASSRLS`);

  for (const db of ['wachtwerk_audit', 'wachtwerk_audit_fresh']) {
    await admin.query(`CREATE DATABASE ${db} OWNER wwp_migrator`);
    await admin.query(`GRANT CONNECT ON DATABASE ${db} TO wwp_app, wwp_migrator`);
    const dbClient = new Client({ host: HOST, port: PORT, user: SUPERUSER, password: SUPERPASSWORD, database: db });
    await dbClient.connect();
    // Die Laufzeitrolle braucht nur Zugriff auf das Schema; die Trennung der
    // Tabellenrechte erfolgt separat (separateAuditRoles) als Eigentümer.
    await dbClient.query('GRANT USAGE ON SCHEMA public TO wwp_app');
    await dbClient.end();
  }
  await admin.end();

  const base = `postgres://`;
  process.stdout.write(`export DMS_OWNER_DATABASE_URL='${base}wwp_migrator:${encodeURIComponent(migratorPassword)}@${HOST}:${PORT}/wachtwerk_audit'\n`);
  process.stdout.write(`export DMS_RUNTIME_DATABASE_URL='${base}wwp_app:${encodeURIComponent(runtimePassword)}@${HOST}:${PORT}/wachtwerk_audit'\n`);
  process.stdout.write(`export DMS_FRESH_OWNER_DATABASE_URL='${base}wwp_migrator:${encodeURIComponent(migratorPassword)}@${HOST}:${PORT}/wachtwerk_audit_fresh'\n`);
  process.stdout.write(`export DMS_FRESH_RUNTIME_DATABASE_URL='${base}wwp_app:${encodeURIComponent(runtimePassword)}@${HOST}:${PORT}/wachtwerk_audit_fresh'\n`);
}

main().catch((error) => {
  console.error('CI-Setup fuer DMS-Audit fehlgeschlagen:', error.message);
  process.exit(1);
});
