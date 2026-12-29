// Legt die Testkonten für die Browser-Tests an (nur Testdatenbank!).
//
// In der CI gibt es keine gewachsene Testdatenbank - die Rollen müssen
// reproduzierbar angelegt werden. Das Skript verweigert die Arbeit, wenn
// die Datenbank nicht als Testdatenbank erkennbar ist.
'use strict';
const crypto = require('crypto');
const { Client } = require('../node_modules/pg');

const PASSWORD = process.env.TEST_BROWSER_PASSWORD || process.env.ADMIN_PASSWORD || process.env.TEST_DATA_PASSWORD || 'Wachtwerk-Test-2026!';
const DATABASE_URL = process.env.DATABASE_URL || '';

if (!DATABASE_URL) { console.error('DATABASE_URL fehlt'); process.exit(1); }
if (/wachtwerk_apleona|production/.test(DATABASE_URL)) {
  console.error('ABBRUCH: Das sieht nach der Produktionsdatenbank aus. Dieses Skript ist nur für Testdatenbanken.');
  process.exit(1);
}

function scryptHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64, { N: 2 ** 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }).toString('hex');
  return `scrypt$32768$8$1$${salt}$${hash}`;
}

// Dieselben Konten, die tests/browser/helpers.js erwartet.
const ACCOUNTS = [
  ['u-ci-admin', 'admin@wwp-test.local', 'Administrator', 'admin', null, '[]'],
  ['u-ci-dispatcher', 'anna.krueger@nordwacht.example', 'Anna Krüger', 'dispatcher', null, '[]'],
  ['u-ci-sitelead', 'l.hoffmann@nordwacht.example', 'Lena Hoffmann', 'site_lead', null, null],
  ['u-ci-employee', 'm.yilmaz@nordwacht.example', 'Murat Yilmaz', 'employee', null, '[]']
];

(async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const siteIds = (await client.query('SELECT id FROM sites ORDER BY id LIMIT 1')).rows.map((r) => r.id);    // Für die Tests braucht es mindestens ein aktives Terminal und einen
    // Ausweis (beide nur in der Testdatenbank). Die Attestation wird hier
    // NICHT geprüft - das ist der Testsituation geschuldet, nicht der echten
    // Gerätefreigabe (die bleibt manuell durch einen Administrator).
    const siteId = siteIds[0];
    const deviceCount = (await client.query('SELECT count(*)::int AS n FROM time_tracking_devices')).rows[0].n;
    if (deviceCount === 0) {
      await client.query(
        `INSERT INTO time_tracking_devices (id,name,site_id,status,activation_status,security_status)
         VALUES ($1,$2,$3,'active','active','active')`,
        ['ci-test-device', 'CI-Testterminal', siteId]
      );
      console.log('Testterminal angelegt: ci-test-device');
    }
    // Mindestens ein Mitarbeiter - mehrere Browser-Tests brauchen einen Datensatz.
    const employeeCount = (await client.query('SELECT count(*)::int AS n FROM employees')).rows[0].n;
    if (employeeCount === 0) {
      await client.query(
        `INSERT INTO employees (id,number,data) VALUES ($1,$2,$3)`,
        ['ci-employee-1', 'CI-1', JSON.stringify({ id: 'ci-employee-1', first: 'CI', last: 'Testmitarbeiter', number: 'CI-1', status: 'Aktiv', siteId })]
      );
      console.log('Testmitarbeiter angelegt: ci-employee-1');
    }
    const tagCount = (await client.query('SELECT count(*)::int AS n FROM time_tracking_tags')).rows[0].n;
    if (tagCount === 0) {
      // Ausweis ohne Mitarbeiterbindung - e-001 muss in der Testdatenbank nicht existieren.
      await client.query(
        `INSERT INTO time_tracking_tags (id,tag_type,site_id,employee_id,status,label)
         VALUES ($1,'standard',$2,NULL,'active','CI-Testausweis')`,
        ['CITESTTAG0001', siteId]
      );
      console.log('Testausweis angelegt: CITESTTAG0001');
    }

    const hash = scryptHash(PASSWORD);
    for (const [id, email, name, role, employeeId, sites] of ACCOUNTS) {
      const siteJson = sites === null ? JSON.stringify(siteIds) : sites;
      // Der Server legt beim Start selbst einen Admin mit derselben E-Mail an
      // (feste ID u-admin). Dann uebernehmen wir DIESES Konto statt ein zweites
      // mit gleicher E-Mail anzulegen (E-Mail ist eindeutig).
      const existing = (await client.query('SELECT id FROM users WHERE lower(email)=lower($1)', [email])).rows[0];
      if (existing) {
        await client.query(
          `UPDATE users SET name=$2, role=$3, password_hash=$4, employee_id=$5, site_ids=$6::jsonb, status=$7 WHERE id=$1`,
          [existing.id, name, role, hash, employeeId, siteJson, 'Aktiv']
        );
        console.log('Testkonto aktualisiert:', role.padEnd(11), email, '(vorhandenes Konto', existing.id + ')');
        continue;
      }
      await client.query(
        `INSERT INTO users (id,email,name,role,password_hash,employee_id,site_ids,status)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
        [id, email, name, role, hash, employeeId, siteJson, 'Aktiv']
      );
      console.log('Testkonto:', role.padEnd(11), email);
    }

    // Der Test-Administrator braucht eine globale DMS-Bearbeitungs-Berechtigung
    // fuer Dokumente ohne Mitarbeiter-/Objektzuordnung (synthetische Testdaten).
    // Ohne diese Freigabe wird ein Dokument ohne Zuordnung von der Admin-Rolle
    // aus abgewiesen (canAccessDocument verlangt can_edit fuer Nicht-Management).
    await client.query(`INSERT INTO dms_permissions (id, user_id, employee_id, site_id, can_view, can_edit, can_approve, granted_by)
      VALUES ('perm-admin-global-test', 'u-admin', NULL, NULL, true, true, true, 'u-admin')
      ON CONFLICT (id) DO UPDATE SET can_view=EXCLUDED.can_view, can_edit=EXCLUDED.can_edit, can_approve=EXCLUDED.can_approve`);
    console.log('DMS-Berechtigung fuer Test-Administrator: globale Bearbeitung');

    // Mitarbeiterkonto mit einer tatsaehlich existierenden Personalakte
    // verknuepfen. Feste IDs wie "e-001" koennen zur Seed-Datenpassung
    // nicht passen (der Seed verwendet z. B. e1) - ein dangling Link
    // veraenderte DMS-/Zeiterfassungstests.
    const employeeAccount = 'm.yilmaz@nordwacht.example';
    const emp = (await client.query('SELECT id FROM employees ORDER BY id LIMIT 1')).rows[0];
    if (emp) {
      await client.query('UPDATE users SET employee_id=$1 WHERE lower(email)=lower($2)', [emp.id, employeeAccount]);
      console.log('Mitarbeiterkonto verknuepft mit Personalakte:', emp.id);
    } else {
      console.log('Warnung: keine Personalakte vorhanden - Mitarbeiterkonto bleibt ohne Verknuepfung.');
    }
  } finally {
    await client.end();
  }
})().catch((error) => { console.error(error.message); process.exit(1); });
