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
  const p4MigratorPassword = rand();
  const p4RuntimePassword = rand();
  const admin = new Client({ host: HOST, port: PORT, user: SUPERUSER, password: SUPERPASSWORD, database: 'postgres' });
  await admin.connect();

  await admin.query(`CREATE ROLE wwp_migrator LOGIN PASSWORD '${migratorPassword}' NOSUPERUSER NOCREATEDB NOBYPASSRLS`);
  await admin.query(`CREATE ROLE wwp_app LOGIN PASSWORD '${runtimePassword}' NOSUPERUSER NOCREATEDB NOBYPASSRLS`);

  // P4: separate Datenbank/Rollen für indirekte Berechtigungen (Rollenkette,
  // SET ROLE, Eigentümer-, Superuser-Mitgliedschaft). Die negativen Rollen
  // sind NOLOGIN und werden nur als Mitglieder/Grantees im Test verwendet.
  await admin.query(`CREATE ROLE wwp_p4_migrator LOGIN PASSWORD '${p4MigratorPassword}' NOSUPERUSER NOCREATEDB NOBYPASSRLS`);
  await admin.query(`CREATE ROLE wwp_p4_app LOGIN PASSWORD '${p4RuntimePassword}' NOSUPERUSER NOCREATEDB NOBYPASSRLS`);
  await admin.query(`CREATE ROLE wwp_p4_group NOLOGIN NOSUPERUSER NOCREATEDB NOBYPASSRLS`);
  await admin.query(`CREATE ROLE wwp_p4_group_allowed NOLOGIN NOSUPERUSER NOCREATEDB NOBYPASSRLS`);
  await admin.query(`CREATE ROLE wwp_p4_super NOLOGIN SUPERUSER`);
  await admin.query(`CREATE ROLE wwp_p4_app_group_inherit NOLOGIN NOSUPERUSER NOCREATEDB NOBYPASSRLS`);
  await admin.query(`CREATE ROLE wwp_p4_app_group_setrole NOLOGIN NOSUPERUSER NOCREATEDB NOBYPASSRLS`);
  await admin.query(`CREATE ROLE wwp_p4_app_owner_member NOLOGIN NOSUPERUSER NOCREATEDB NOBYPASSRLS`);
  await admin.query(`CREATE ROLE wwp_p4_app_super_member NOLOGIN NOSUPERUSER NOCREATEDB NOBYPASSRLS`);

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

  await admin.query(`CREATE DATABASE wachtwerk_audit_p4 OWNER wwp_p4_migrator`);
  await admin.query(`GRANT CONNECT ON DATABASE wachtwerk_audit_p4 TO wwp_p4_app, wwp_p4_migrator, wwp_p4_app_group_inherit, wwp_p4_app_group_setrole, wwp_p4_app_owner_member, wwp_p4_app_super_member`);
  const p4Client = new Client({ host: HOST, port: PORT, user: SUPERUSER, password: SUPERPASSWORD, database: 'wachtwerk_audit_p4' });
  await p4Client.connect();
  for (const role of [
    'wwp_p4_app', 'wwp_p4_app_group_inherit', 'wwp_p4_app_group_setrole',
    'wwp_p4_app_owner_member', 'wwp_p4_app_super_member'
  ]) {
    await p4Client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
  }
  await p4Client.end();

  // Rollenketten: unerwünschte Rechte über die Gruppe, SET ROLE ohne INHERIT,
  // Eigentümer- und Superuser-Mitgliedschaft. Die reine Laufzeitrolle
  // wwp_p4_app ist bewusst nicht Mitglied davon.
  await admin.query(`GRANT wwp_p4_group TO wwp_p4_app_group_inherit`);
  // PostgreSQL 14 kennt "GRANT ... WITH INHERIT FALSE" nicht. Die Rolle auf
  // NOINHERIT zu setzen erzeugt denselben SET-ROLE-Fall und ist dort kompatibel.
  await admin.query(`GRANT wwp_p4_group TO wwp_p4_app_group_setrole`);
  await admin.query(`ALTER ROLE wwp_p4_app_group_setrole NOINHERIT`);
  await admin.query(`GRANT wwp_p4_migrator TO wwp_p4_app_owner_member`);
  await admin.query(`GRANT wwp_p4_super TO wwp_p4_app_super_member`);

  await admin.end();

  const base = `postgres://`;
  process.stdout.write(`export DMS_OWNER_DATABASE_URL='${base}wwp_migrator:${encodeURIComponent(migratorPassword)}@${HOST}:${PORT}/wachtwerk_audit'\n`);
  process.stdout.write(`export DMS_RUNTIME_DATABASE_URL='${base}wwp_app:${encodeURIComponent(runtimePassword)}@${HOST}:${PORT}/wachtwerk_audit'\n`);
  process.stdout.write(`export DMS_FRESH_OWNER_DATABASE_URL='${base}wwp_migrator:${encodeURIComponent(migratorPassword)}@${HOST}:${PORT}/wachtwerk_audit_fresh'\n`);
  process.stdout.write(`export DMS_FRESH_RUNTIME_DATABASE_URL='${base}wwp_app:${encodeURIComponent(runtimePassword)}@${HOST}:${PORT}/wachtwerk_audit_fresh'\n`);
  process.stdout.write(`export DMS_P4_OWNER_DATABASE_URL='${base}wwp_p4_migrator:${encodeURIComponent(p4MigratorPassword)}@${HOST}:${PORT}/wachtwerk_audit_p4'\n`);
  process.stdout.write(`export DMS_P4_RUNTIME_DATABASE_URL='${base}wwp_p4_app:${encodeURIComponent(p4RuntimePassword)}@${HOST}:${PORT}/wachtwerk_audit_p4'\n`);
}

main().catch((error) => {
  console.error('CI-Setup fuer DMS-Audit fehlgeschlagen:', error.message);
  process.exit(1);
});
