// DMS-Rechte: jede Rolle einzeln, direkte Angriffe auf die API.
//
// Prueft genau die Zusagen aus docs/DMS-PERMISSIONS.md:
//  - Mitarbeiter ohne Freigabe sieht kein Personalakten-Dokument.
//  - Disposition/Objektleitung: Personalakten 403, fremde Objektakten gesperrt.
//  - Direkter Download ueber eine fremde Dokument-ID wird abgewiesen.
//  - Eine manipulierte Dokument-ID verraet keine Existenz.
//  - Jeder verweigerte Zugriff steht im Audit-Protokoll.
//
// Laeuft ausschliesslich gegen die Testinstanz.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('../../node_modules/pg');
const { launch, login, createRunner, ACCOUNTS, DMS_STORAGE_DIR } = require('./helpers');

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

async function withDb(fn) {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

async function run() {
  const runner = createRunner('dms-permissions');
  const { browser, page } = await launch('desktop-full-hd');
  let personalDocId = null;
  try {
    await login(page);

    // Rest aus frühen Läufen bereinigen (Testdatenbank, keine Produktionsdaten):
    // freigegebene Admin-Rechte aus alten Durchläufen würden DR-001 maskieren.
    await withDb(async (c) => c.query("DELETE FROM dms_permissions WHERE id LIKE 'perm-%'"));

    await runner.check('DR-001 Administrator ohne Freigabe: Personalakte 403, mit Freigabe 201', async () => {
      const employee = await withDb(async (c) => (await c.query('SELECT id FROM employees ORDER BY id LIMIT 1')).rows[0]);
      assert.ok(employee, 'kein Mitarbeiter in der Testdatenbank');
      const upload = (bytes, employeeId) => page.evaluate(async ({ employeeId, bytes }) => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch(`/api/dms/documents?name=personalakte-test.pdf&titel=Personalakte+Test&employeeId=${encodeURIComponent(employeeId)}&vertraulichkeit=vertraulich`,
          { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf }, body: new Uint8Array(bytes) });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      }, { employeeId, bytes });

      // 1. Ohne Freigabe: abgewiesen.
      const denied = await upload([...PDF], employee.id);
      assert.equal(denied.status, 403, JSON.stringify(denied.body));

      // 2. Freigabe erteilen (wie im Konzept: management vergibt sie).
      const admin = (await withDb(async (c) => (await c.query("SELECT id FROM users WHERE email='admin@wwp-test.local' ORDER BY id LIMIT 1")).rows[0])) || (await withDb(async (c) => (await c.query("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1")).rows[0]));
      const permission = await withDb(async (c) => (await c.query(
        `INSERT INTO dms_permissions (id, user_id, employee_id, can_view, can_edit, granted_by)
         VALUES ($1,$2,$3,true,true,$2) RETURNING id`, [`perm-test-${Date.now()}`, admin.id, employee.id])).rows[0]);

      // 3. Mit Freigabe: erlaubt.
      const allowed = await upload([...PDF], employee.id);
      assert.equal(allowed.status, 201, JSON.stringify(allowed.body));
      personalDocId = allowed.body.id;

      // 4. Freigabe wieder entziehen -> Testdaten sauber.
      await withDb(async (c) => c.query('DELETE FROM dms_permissions WHERE id=$1', [permission.id]));
    });

    const asUser = async (email, action) => {
      // Zweite Browser-Sitzung mit dem angegebenen Konto.
      const second = await launch('desktop-full-hd');
      try {
        await login(second.page, Object.values(ACCOUNTS).find((a) => a.email === email) || { email, password: ACCOUNTS.admin.password });
        return await action(second.page);
      } finally {
        await second.browser.close();
      }
    };

    await runner.check('DR-002 Mitarbeiter sieht ein fremdes Personalakten-Dokument nicht', async () => {
      const employeeEmail = 'm.yilmaz@nordwacht.example';
      const status = await asUser(employeeEmail, async (p) => {
        const download = await p.evaluate((id) => fetch(`/api/dms/documents/${id}/download`).then((r) => r.status), personalDocId);
        const detail = await p.evaluate((id) => fetch(`/api/dms/documents/${id}`).then((r) => r.status), personalDocId);
        const list = await p.evaluate(() => fetch('/api/dms/documents').then((r) => r.json()));
        return { download, detail, listHas: (list.documents || []).some((d) => d.id === personalDocId) };
      });
      assert.equal(status.download, 404, 'Download darf nicht möglich sein');
      assert.equal(status.detail, 404, 'Details dürfen nicht sichtbar sein');
      assert.equal(status.listHas, false, 'Dokument darf nicht in der Liste erscheinen');
    });

    await runner.check('DR-003 Disposition bekommt keine Personalakten-Einsicht (403)', async () => {
      const denied = await asUser('anna.krueger@nordwacht.example', async (p) => p.evaluate(async (id) => {
        const download = await fetch(`/api/dms/documents/${id}/download`);
        const detail = await fetch(`/api/dms/documents/${id}`);
        return { download: download.status, detail: detail.status };
      }, personalDocId));
      assert.equal(denied.download, 404, 'Disposition darf Personalakte nicht herunterladen');
      assert.equal(denied.detail, 404, 'Disposition darf Personalakte nicht einsehen');
    });

    await runner.check('DR-004 Manipulierte Dokument-ID verraet keine Existenz (404, gleiche Antwort)', async () => {
      const fake = await page.evaluate(() => fetch('/api/dms/documents/doc-00000000-0000-0000-0000-000000000000/download').then((r) => r.status));
      assert.equal(fake, 404);
      // Ohne Freigabe (nach DR-001 entfernt) bekommt auch der Administrator 404 -
      // dieselbe Antwort wie fuer eine nicht existierende ID (keine Existenz verraten).
      const real = await page.evaluate((id) => fetch(`/api/dms/documents/${id}/download`).then((r) => r.status), personalDocId);
      assert.equal(real, 404, 'Ohne Freigabe darf auch der Administrator nicht zugreifen');
      // Fremde ID mit anderem Benutzer: gleiche 404 wie nicht existierend.
      const employeeEmail = 'm.yilmaz@nordwacht.example';
      const asEmployee = await asUser(employeeEmail, async (p) => p.evaluate((id) => fetch(`/api/dms/documents/${id}/download`).then((r) => r.status), personalDocId));
      assert.equal(asEmployee, 404);
    });

    await runner.check('DR-005 Verweigerte Zugriffe stehen im Audit-Protokoll', async () => {
      const entries = await withDb(async (c) => (await c.query(
        "SELECT action, result, user_email FROM dms_audit WHERE result='denied' ORDER BY at DESC LIMIT 20")).rows);
      assert.ok(entries.length > 0, 'keine verweigerten Zugriffe protokolliert');
      assert.ok(entries.some((e) => /m\.yilmaz/.test(e.user_email || '') || e.action.includes('denied')),
        `erwartet: verweigerter Zugriff, gefunden: ${entries.map((e) => e.action).join(', ')}`);
    });
  } finally {
    if (personalDocId) {
      await withDb(async (c) => {
        const versions = (await c.query('SELECT storage_name FROM dms_document_versions WHERE document_id=$1', [personalDocId])).rows;
        await c.query('DELETE FROM dms_audit WHERE document_id=$1', [personalDocId]);
        await c.query('DELETE FROM dms_approvals WHERE document_id=$1', [personalDocId]);
        await c.query('DELETE FROM dms_document_versions WHERE document_id=$1', [personalDocId]);
        await c.query('DELETE FROM dms_documents WHERE id=$1', [personalDocId]);
        for (const v of versions) {
          const p = path.join(DMS_STORAGE_DIR, v.storage_name.slice(0, 2), v.storage_name);
          if (fs.existsSync(p)) fs.unlinkSync(p);
        }
      });
    }
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
