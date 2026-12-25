// Trennung von Migrations-/Eigentümer- und Laufzeitrolle fuer das DMS-Audit.
//
// Ziel (Least-Privilege):
//  - Die Laufzeitrolle ist NICHT Eigentümerin von dms_audit bzw. der Sequenz
//    und nicht Superuser (auch nicht Mitglied einer Superuser-Rolle).
//  - Sie darf dms_audit nur EINFUEGEN und LESEN; keine UPDATE/DELETE/TRUNCATE.
//  - Auf der Sequenz nur USAGE (nextval), kein UPDATE (setval).
//  - Die eigentlichen Tabellen/Rechte werden von der Migrationsrolle verwaltet.
//
// Die Funktion ist idempotent und laeuft nach den Migrationen als
// Migrationsrolle. In Single-Role-Mode (MIGRATION_DATABASE_URL = DATABASE_URL)
// ruft server/index.js sie nicht auf - bestehende Installationen bleiben
// nutzbar, bekommen aber eine klare Warnung, dass die Trennung nicht aktiv ist.
'use strict';

function quoteIdentifier(name) {
  // Schema-qualifizierte Namen (z. B. public.dms_audit_id_seq) koennen nicht
  // als ein einzelner Identifier in Anfuehrungszeichen gesetzt werden; jedes
  // Segment separat quoten, sonst meldet PostgreSQL "relation does not exist".
  return String(name).split('.').map((part) => `"${part.replace(/"/g, '""')}"`).join('.');
}

function roleFromConnectionString(connectionString) {
  if (!connectionString) return null;
  try { return decodeURIComponent(new URL(connectionString).username); } catch { return null; }
}

async function functionRoles(pool, roleName) {
  const { rows } = await pool.query(
    `SELECT r.rolsuper,
            EXISTS (
              SELECT 1 FROM pg_auth_members m
              JOIN pg_roles r ON r.oid = m.roleid
              WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = $1)
            ) AS member_of_any
       FROM pg_roles r WHERE r.rolname = $1`,
    [roleName]
  );
  return rows[0] || null;
}

// Superuser- Mitgliedschaft rekursiv prüfen (übergeordnete Rollen zaehlen).
// Bewusst ohne rekursives SQL-CTE: die Collation-Unterschiede zwischen
// Parameter- und Katalog-Spalten (z. B. CI-DB mit "C"-Collation) können den
// CTE in PostgreSQL ablehnen. Die Kette wird hier in JS ueber
// pg_auth_members abgelaufen.
async function isPrivileged(pool, roleName) {
  const seen = new Set([roleName]);
  const queue = [roleName];
  while (queue.length > 0) {
    const role = queue.shift();
    const { rows } = await pool.query('SELECT rolsuper FROM pg_roles WHERE rolname = $1', [role]);
    if (rows[0]?.rolsuper === true) return true;
    const { rows: parents } = await pool.query(
      `SELECT r.rolname
         FROM pg_auth_members am
         JOIN pg_roles r ON r.oid = am.roleid
        WHERE am.member = (SELECT oid FROM pg_roles WHERE rolname = $1)`,
      [role]
    );
    for (const parent of parents) {
      if (!seen.has(parent.rolname)) {
        seen.add(parent.rolname);
        queue.push(parent.rolname);
      }
    }
  }
  return false;
}

// Sieht die Laufzeitrolle die kritischen Rechte? Zum Nachweis der Trennung.
async function auditPrivileges(pool, roleName) {
  const table = await pool.query(
    `SELECT a.privilege_type
       FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.oid = 'public.dms_audit'::regclass AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)`,
    [roleName]
  );
  const sequence = (await pool.query(`SELECT pg_get_serial_sequence('public.dms_audit','id') AS s`)).rows[0]?.s;
  let seqPrivs = [];
  if (sequence) {
    const res = await pool.query(
      `SELECT a.privilege_type
         FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.oid = to_regclass($1) AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $2)`,
      [sequence, roleName]
    );
    seqPrivs = res.rows.map((r) => r.privilege_type);
  }
  return { table: table.rows.map((r) => r.privilege_type), sequence: seqPrivs };
}

// Verwirft Schreibrechte der Laufzeitrolle auf dem Audit und vergeben
// ausschließlich INSERT/SELECT (Tabelle) bzw. USAGE (Sequenz). Zusätzlich
// werden der Laufzeitrolle die benötigten DML-Rechte auf den übrigen
// Tabellen und USAGE/SELECT auf den übrigen Sequenzen vergeben (der
// Restore benötigt DML/TRUNCATE auf Fachtabellen; das Audit bleibt ausgenommen).
async function separateAuditRoles(pool, runtimeRole) {
  if (!runtimeRole) return { ok: true, skipped: true, reason: 'keine Runtime-Rolle' };

  const check = await functionRoles(pool, runtimeRole);
  if (!check) throw new Error(`Laufzeitrolle "${runtimeRole}" existiert nicht`);
  if (check.rolsuper) throw new Error(`Laufzeitrolle "${runtimeRole}" ist Superuser - Least-Privilege verletzt`);
  if (await isPrivileged(pool, runtimeRole)) {
    throw new Error(`Laufzeitrolle "${runtimeRole}" ist Mitglied einer Superuser-Rolle - Least-Privilege verletzt`);
  }

  const { rows } = await pool.query(
    `SELECT to_regclass('public.dms_audit') AS table,
            pg_get_serial_sequence('public.dms_audit','id') AS sequence`
  );
  if (!rows[0]?.table) return { ok: true, skipped: true, reason: 'dms_audit existiert noch nicht' };

  const owner = (await pool.query(
    `SELECT tableowner FROM pg_tables WHERE schemaname='public' AND tablename='dms_audit'`
  )).rows[0]?.tableowner;
  const sequence = rows[0].sequence;
  const seqOwner = sequence ? (await pool.query(
    `SELECT r.rolname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE c.oid = to_regclass($1)`,
    [sequence]
  )).rows[0]?.rolname : null;

  if (owner === runtimeRole) {
    throw new Error(`Laufzeitrolle "${runtimeRole}" ist Eigentümerin von dms_audit - bitte Migrationsrolle und Laufzeitrolle trennen (Provisionierung).`);
  }
  if (seqOwner && seqOwner === runtimeRole) {
    throw new Error(`Laufzeitrolle "${runtimeRole}" ist Eigentümerin der Audit-Sequenz - bitte trennen (Provisionierung).`);
  }

  const q = quoteIdentifier(runtimeRole);
  const errors = [];
  const run = async (sql, label) => {
    try { await pool.query(sql); } catch (error) { errors.push(`${label}: ${error.message}`); }
  };

  // Fachtabellen: DML wie bisher, damit Restore/Bearbeiten weiter funktionieren.
  await run(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${q}`, 'DML-Fachtabellen');
  await run(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${q}`, 'Sequenzen');
  // Audit: schreibgeschützt, nur Einfügen/Lesen.
  await run(`REVOKE INSERT, SELECT, UPDATE, DELETE, TRUNCATE ON TABLE public.dms_audit FROM ${q}`, 'Audit-Rechte entziehen');
  await run(`GRANT INSERT, SELECT ON TABLE public.dms_audit TO ${q}`, 'Audit-Einfügen/Lesen');
  if (sequence) {
    await run(`REVOKE UPDATE, SELECT, USAGE ON SEQUENCE ${quoteIdentifier(sequence)} FROM ${q}`, 'Audit-Sequenz entziehen');
    await run(`GRANT USAGE ON SEQUENCE ${quoteIdentifier(sequence)} TO ${q}`, 'Audit-Sequenz USAGE');
  }

  if (errors.length > 0) {
    throw new Error(`Least-Privilege für die Laufzeitrolle nicht vollständig gesetzt (${errors.join('; ')})`);
  }

  const privileges = await auditPrivileges(pool, runtimeRole);
  const forbiddenTable = ['UPDATE', 'DELETE', 'TRUNCATE'].filter((p) => privileges.table.includes(p));
  const forbiddenSequence = ['UPDATE'].filter((p) => privileges.sequence.includes(p));
  if (forbiddenTable.length || forbiddenSequence.length) {
    throw new Error(`Least-Privilege nicht erreicht: Tabelle [${forbiddenTable.join(',')}] Sequenz [${forbiddenSequence.join(',')}]`);
  }
  return { ok: true, skipped: false, owner, runtimeRole, privileges };
}

module.exports = { roleFromConnectionString, separateAuditRoles, auditPrivileges, isPrivileged };