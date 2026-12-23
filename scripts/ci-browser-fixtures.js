// Legt die Testkonten für die Browser-Tests an (nur Testdatenbank!).
//
// In der CI gibt es keine gewachsene Testdatenbank - die Rollen müssen
// reproduzierbar angelegt werden. Das Skript verweigert die Arbeit, wenn
// die Datenbank nicht als Testdatenbank erkennbar ist.
'use strict';
const crypto = require('crypto');
const { Client } = require('../node_modules/pg');

const PASSWORD = process.env.TEST_BROWSER_PASSWORD || 'Wachtwerk-Test-2026!';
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
  ['u-ci-employee', 'm.yilmaz@nordwacht.example', 'Murat Yilmaz', 'employee', 'e-001', '[]']
];

(async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const siteIds = (await client.query('SELECT id FROM sites ORDER BY id LIMIT 1')).rows.map((r) => r.id);
    const hash = scryptHash(PASSWORD);
    for (const [id, email, name, role, employeeId, sites] of ACCOUNTS) {
      const siteJson = sites === null ? JSON.stringify(siteIds) : sites;
      await client.query(
        `INSERT INTO users (id,email,name,role,password_hash,employee_id,site_ids,status)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
         ON CONFLICT (id) DO UPDATE SET email=EXCLUDED.email, name=EXCLUDED.name, role=EXCLUDED.role,
           password_hash=EXCLUDED.password_hash, employee_id=EXCLUDED.employee_id,
           site_ids=EXCLUDED.site_ids, status=EXCLUDED.status`,
        [id, email, name, role, hash, employeeId, siteJson, 'Aktiv']
      );
      console.log('Testkonto:', role.padEnd(11), email);
    }
  } finally {
    await client.end();
  }
})().catch((error) => { console.error(error.message); process.exit(1); });
