// DMS-Audit P4: indirekte Berechtigungen über Rollenmitgliedschaften.
//
// Der Nachweis prüft nicht nur die direkte ACL der Laufzeitrolle, sondern auch:
//  - geerbte Rechte über eine Rolle (INHERIT TRUE),
//  - SET ROLE über eine Rolle mit INHERIT FALSE,
//  - Mitgliedschaft in der Eigentümerrolle (inkl. Kette),
//  - Superuser-Mitgliedschaften,
//  - erlaubte indirekte Rechte (nur INSERT/SELECT) dürfen den Betrieb nicht blockieren.
//
// CI: scripts/ci-dms-audit-setup.js legt die P4-Datenbank und die Rollen an,
// der Server startet mit MIGRATION_DATABASE_URL/DATABASE_URL auf wachtwerk_audit_p4
// und wendet die saubere Trennung auf die reine Laufzeitrolle an.
//
// Lokal ohne diese separaten Rollen/DB wird der Test ausdrücklich als skip
// gemeldet (nicht still). Im verpflichtenden CI-Modus (DMS_AUDIT_REQUIRED=1)
// fehlt etwas -> Fehler.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Client, Pool } = require('../node_modules/pg');
const { separateAuditRoles } = require('../server/dms/dms-roles');

function loadEnv(file) {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, 'utf8');
  return Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = line.slice(i + 1);
    if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
      value = value.slice(1, -1);
    }
    return [line.slice(0, i), value];
  }));
}

const env = loadEnv(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env') || {};
const ownerUrl = process.env.DMS_P4_OWNER_DATABASE_URL || null;
const runtimeUrl = process.env.DMS_P4_RUNTIME_DATABASE_URL || null;
const required = process.env.DMS_AUDIT_REQUIRED === '1';

if (!ownerUrl || !runtimeUrl) {
  if (required) {
    console.error('DMS-P4: DMS_P4_OWNER_DATABASE_URL oder DMS_P4_RUNTIME_DATABASE_URL fehlt im verpflichtenden Modus.');
    process.exit(1);
  }
  console.log('dms-audit-indirect-privileges: übersprungen (P4-Rollen/DB nicht konfiguriert; CI richtet sie ein)');
  module.exports = {};
  return;
}

if (!/(test|demo|iso|audit)/i.test(new URL(ownerUrl).pathname)) {
  console.error(`ABBRUCH: "${new URL(ownerUrl).pathname}" sieht nicht nach einer Testdatenbank aus.`);
  process.exit(1);
}

const groupRole = process.env.DMS_P4_GROUP_ROLE || 'wwp_p4_group';
const allowedGroupRole = process.env.DMS_P4_ALLOWED_GROUP_ROLE || 'wwp_p4_group_allowed';
const groupInheritRole = process.env.DMS_P4_GROUP_INHERIT_ROLE || 'wwp_p4_app_group_inherit';
const groupSetRoleRole = process.env.DMS_P4_GROUP_SETROLE_ROLE || 'wwp_p4_app_group_setrole';
const ownerMemberRole = process.env.DMS_P4_OWNER_MEMBER_ROLE || 'wwp_p4_app_owner_member';
const superMemberRole = process.env.DMS_P4_SUPER_MEMBER_ROLE || 'wwp_p4_app_super_member';
const runtimeRole = (() => {
  try { return decodeURIComponent(new URL(runtimeUrl).username); } catch { return null; }
})();

const ownerPool = new Pool({ connectionString: ownerUrl });
const runtimePool = new Pool({ connectionString: runtimeUrl });

test.after(async () => {
  await ownerPool.end().catch(() => {});
  await runtimePool.end().catch(() => {});
});

async function requireRoles() {
  const names = [groupRole, allowedGroupRole, groupInheritRole, groupSetRoleRole, ownerMemberRole, superMemberRole, runtimeRole].filter(Boolean);
  const { rows } = await ownerPool.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])', [names]);
  const missing = names.filter((name) => !rows.some((row) => row.rolname === name));
  if (missing.length > 0) {
    const message = `DMS-P4: fehlende Rollen: ${missing.join(', ')} (Setup scripts/ci-dms-audit-setup.js prüfen)`;
    if (required) throw new Error(message);
    console.log(`dms-audit-indirect-privileges: übersprungen (${message})`);
    return false;
  }
  return true;
}

async function preparePrivileges() {
  // Die Gruppen erhalten gerade die Rechte, die die Laufzeitrolle nie haben
  // dürfen. Der Eigentümer vergibt sie; die Gruppen selbst sind nur über
  // Mitgliedschaften an die negativen Testrollen gekoppelt.
  await ownerPool.query(`GRANT UPDATE ON TABLE public.dms_audit TO "${groupRole}"`);
  await ownerPool.query(`GRANT INSERT, SELECT ON TABLE public.dms_audit TO "${allowedGroupRole}"`);
}

test('P4: reine direkte Rechte sind erlaubt, UPDATE/DELETE/setval bleiben verboten', async (t) => {
  if (!await requireRoles()) return t.skip('P4-Rollen fehlen lokal (optionaler Modus)');

  await preparePrivileges();

  const result = await separateAuditRoles(ownerPool, runtimeRole);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.effective.table.includes('UPDATE'), false, 'effektiv darf UPDATE nicht existieren');
  assert.equal(result.effective.table.includes('DELETE'), false, 'effektiv darf DELETE nicht existieren');
  assert.equal(result.effective.sequence.includes('UPDATE'), false, 'effektiv darf die Sequenz nicht per UPDATE/setval geändert werden');

  const marker = `p4-clean-${process.pid}-${Date.now()}`;
  await runtimePool.query(
    "INSERT INTO dms_audit (user_id, user_email, action, document_id, result, detail) " +
    "VALUES (NULL, $1, 'permission', NULL, 'ok', '{}')",
    [marker]
  );
  const visible = await runtimePool.query('SELECT count(*)::int n FROM dms_audit WHERE user_email = $1', [marker]);
  assert.equal(visible.rows[0].n, 1, 'Laufzeitrolle muss Audit-Einträge lesen können');

  await assert.rejects(
    runtimePool.query('UPDATE dms_audit SET result = $1 WHERE user_email = $2', ['ok', marker]),
    /permission denied/
  );
  await assert.rejects(
    runtimePool.query('DELETE FROM dms_audit WHERE user_email = $1', [marker]),
    /permission denied/
  );
  const seq = (await ownerPool.query("SELECT pg_get_serial_sequence('public.dms_audit','id') AS s")).rows[0].s;
  await assert.rejects(runtimePool.query('SELECT setval($1, 1)', [seq]), /permission denied/);

  await ownerPool.query('DELETE FROM dms_audit WHERE user_email = $1', [marker]);
});

test('P4: geerbtes UPDATE über eine Gruppe (INHERIT TRUE) wird erkannt', async (t) => {
  if (!await requireRoles()) return t.skip('P4-Rollen fehlen lokal (optionaler Modus)');
  await preparePrivileges();

  await assert.rejects(
    separateAuditRoles(ownerPool, groupInheritRole),
    /Least-Privilege.*geerbten|inkl\. geerbter Rechte|UPDATE/
  );
});

test('P4: SET ROLE über eine Gruppe mit INHERIT FALSE wird erkannt', async (t) => {
  if (!await requireRoles()) return t.skip('P4-Rollen fehlen lokal (optionaler Modus)');
  await preparePrivileges();

  // Der entscheidende Sonderfall: die Laufzeitrolle hat keine direkte
  // Schreibberechtigung, kann aber per SET ROLE in die Gruppe wechseln.
  await assert.rejects(
    separateAuditRoles(ownerPool, groupSetRoleRole),
    /Least-Privilege.*geerbten|inkl\. geerbter Rechte|UPDATE/
  );
});

test('P4: Mitgliedschaft in der Eigentümerrolle wird erkannt', async (t) => {
  if (!await requireRoles()) return t.skip('P4-Rollen fehlen lokal (optionaler Modus)');
  await preparePrivileges();

  await assert.rejects(
    separateAuditRoles(ownerPool, ownerMemberRole),
    /Eigentümerrolle|SET ROLE|Least-Privilege/
  );
});

test('P4: Superuser-Mitgliedschaft wird weiterhin erkannt', async (t) => {
  if (!await requireRoles()) return t.skip('P4-Rollen fehlen lokal (optionaler Modus)');
  await preparePrivileges();

  await assert.rejects(
    separateAuditRoles(ownerPool, superMemberRole),
    /Superuser|Superuser-Rolle|Least-Privilege/
  );
});

test('P4: erlaubte indirekte INSERT/SELECT-Rechte blockieren den Betrieb nicht', async (t) => {
  if (!await requireRoles()) return t.skip('P4-Rollen fehlen lokal (optionaler Modus)');
  await preparePrivileges();

  const result = await separateAuditRoles(ownerPool, allowedGroupRole);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(result.effective.table.includes('INSERT'), 'erlaubte Gruppe braucht INSERT');
  assert.ok(result.effective.table.includes('SELECT'), 'erlaubte Gruppe braucht SELECT');
  assert.equal(result.effective.table.includes('UPDATE'), false);
  assert.equal(result.effective.table.includes('DELETE'), false);
});