// Echter API-Test: Mitarbeiter mit can_view=true und can_edit=false.
//
// Prueft im Browser mit dem echten Mitarbeiterkonto, dass schreibende
// DMS-Endpunkte abgewiesen werden (Bearbeiten, neue Version, Schlagworte,
// Ordnerzuordnung) - Lesen aber erlaubt bleibt.
//
// Laeuft ausschliesslich gegen die Testinstanz.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('../../node_modules/pg');
const { launch, login, createRunner, ACCOUNTS } = require('./helpers');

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
  const runner = createRunner('dms-employee');
  const admin = await launch('desktop-full-hd');
  let docId = null;
  let permissionId = null;
  let employeeId = null;
  try {
    await login(admin.page);

    // Ein eigenes Personalakten-Dokument fuer den Mitarbeiter anlegen (Admin mit Freigabe).
    const employee = await withDb(async (c) => (await c.query('SELECT id FROM employees ORDER BY id LIMIT 1')).rows[0]);
    employeeId = employee.id;
    const adminUser = await withDb(async (c) => (await c.query("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1")).rows[0]);
    permissionId = await withDb(async (c) => (await c.query(
      `INSERT INTO dms_permissions (id, user_id, employee_id, can_view, can_edit, can_approve, granted_by)
       VALUES ($1,$2,$3,true,true,true,$2) RETURNING id`, [`perm-emp-test-${Date.now()}`, adminUser.id, employeeId])).rows[0].id);
    const up = await admin.page.evaluate(async ({ employeeId, bytes }) => {
      const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
      const r = await fetch(`/api/dms/documents?name=mitarbeiterakte.pdf&titel=Mitarbeiterakte&employeeId=${encodeURIComponent(employeeId)}&vertraulichkeit=normal`,
        { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf }, body: new Uint8Array(bytes) });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    }, { employeeId, bytes: [...PDF] });
    assert.equal(up.status, 201, JSON.stringify(up.body));
    docId = up.body.id;
    await admin.browser.close();

    // Dem Mitarbeiter NUR Lesen freigeben.
    const employeeUser = await withDb(async (c) => (await c.query("SELECT id, email FROM users WHERE role='employee' ORDER BY id LIMIT 1")).rows[0]);
    const employeePermissionId = await withDb(async (c) => (await c.query(
      `INSERT INTO dms_permissions (id, user_id, employee_id, can_view, can_edit, can_approve, granted_by)
       VALUES ($1,$2,$3,true,false,false,$4) RETURNING id`, [`perm-emp-read-${Date.now()}`, employeeUser.id, employeeId, adminUser.id])).rows[0].id);

    // Als Mitarbeiter pruefen.
    const employeeBrowser = await launch('desktop-full-hd');
    try {
      await login(employeeBrowser.page, ACCOUNTS.employee);

      await runner.check('EM-001 Mitarbeiter darf sein freigegebenes Dokument LESEN', async () => {
        const result = await employeeBrowser.page.evaluate(async (id) => {
          const detail = await fetch(`/api/dms/documents/${id}`);
          const download = await fetch(`/api/dms/documents/${id}/download`);
          await download.arrayBuffer();
          return { detail: detail.status, download: download.status };
        }, docId);
        assert.equal(result.detail, 200, 'Details muessen lesbar sein');
        assert.equal(result.download, 200, 'Download muss erlaubt sein');
      });

      await runner.check('EM-002 Mitarbeiter darf Metadaten NICHT bearbeiten (can_edit=false)', async () => {
        const status = await employeeBrowser.page.evaluate(async (id) => {
          const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
          const r = await fetch(`/api/dms/documents/${id}`, { method: 'PATCH',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ titel: 'Manipuliert' }) });
          return r.status;
        }, docId);
        assert.notEqual(status, 200, 'Bearbeiten darf nicht erlaubt sein');
        assert.ok([403, 404].includes(status), `unerwartet: ${status}`);
        const row = await withDb(async (c) => (await c.query('SELECT titel FROM dms_documents WHERE id=$1', [docId])).rows[0]);
        assert.equal(row.titel, 'Mitarbeiterakte', 'Titel darf sich nicht geaendert haben');
      });

      await runner.check('EM-003 Mitarbeiter darf KEINE neue Version hochladen', async () => {
        const status = await employeeBrowser.page.evaluate(async (id) => {
          const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
          const r = await fetch(`/api/dms/documents/${id}/versions?name=v2.pdf`, { method: 'POST',
            headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf }, body: new TextEncoder().encode('%PDF-1.4\nv2\n%%EOF\n') });
          return r.status;
        }, docId);
        assert.ok([403, 404].includes(status), `unerwartet: ${status}`);
        const versions = await withDb(async (c) => (await c.query('SELECT count(*)::int n FROM dms_document_versions WHERE document_id=$1', [docId])).rows[0].n);
        assert.equal(versions, 1, 'Keine zweite Version erwartet');
      });

      await runner.check('EM-004 Mitarbeiter darf Schlagworte und Ordner nicht aendern', async () => {
        const result = await employeeBrowser.page.evaluate(async (id) => {
          const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
          const tags = await fetch(`/api/dms/documents/${id}/tags`, { method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ tags: ['manipuliert'] }) });
          const folder = await fetch(`/api/dms/documents/${id}/folder`, { method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ folderId: null }) });
          return { tags: tags.status, folder: folder.status };
        }, docId);
        assert.ok([403, 404].includes(result.tags), `Schlagworte: ${result.tags}`);
        assert.ok([403, 404].includes(result.folder), `Ordner: ${result.folder}`);
      });

      await runner.check('EM-005 Mitarbeiter darf nicht freigeben', async () => {
        const status = await employeeBrowser.page.evaluate(async (id) => {
          const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
          const r = await fetch(`/api/dms/documents/${id}/submit`, { method: 'POST', headers: { 'X-CSRF-Token': csrf } });
          return r.status;
        }, docId);
        assert.ok([403, 404].includes(status), `unerwartet: ${status}`);
      });
    } finally {
      await employeeBrowser.browser.close();
      await withDb(async (c) => c.query('DELETE FROM dms_permissions WHERE id=$1', [employeePermissionId]));
    }
  } finally {
    await withDb(async (c) => {
      if (permissionId) await c.query('DELETE FROM dms_permissions WHERE id=$1', [permissionId]);
      if (docId) {
        const versions = (await c.query('SELECT storage_name FROM dms_document_versions WHERE document_id=$1', [docId])).rows;
        await c.query('DELETE FROM dms_audit WHERE document_id=$1', [docId]);
        await c.query('DELETE FROM dms_document_versions WHERE document_id=$1', [docId]);
        await c.query('DELETE FROM dms_documents WHERE id=$1', [docId]);
        for (const v of versions) {
          const p = path.join('/home/xonni/.local/share/wachtwerk/dms', v.storage_name.slice(0, 2), v.storage_name);
          if (fs.existsSync(p)) fs.unlinkSync(p);
        }
      }
    });
  }
  return runner.results;
}

module.exports = { run };
