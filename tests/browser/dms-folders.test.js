// Ordner im DMS: anlegen, umbenennen, zuweisen, Loeschschutz.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('../../node_modules/pg');
const { launch, login, createRunner } = require('./helpers');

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
  const runner = createRunner('dms-folders');
  const { browser, page } = await launch('desktop-full-hd');
  let folderId = null;
  let docId = null;
  try {
    await login(page);
    const api = (url, options = {}) => page.evaluate(async ({ url, options }) => {
      const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
      const headers = { ...(options.headers || {}) };
      if (options.method && options.method !== 'GET') headers['X-CSRF-Token'] = csrf;
      const r = await fetch(url, { ...options, headers });
      const text = await r.text();
      let body = text;
      try { body = JSON.parse(text); } catch (_) {}
      return { status: r.status, body: typeof body === 'string' ? body.slice(0, 100) : body };
    }, { url, options });

    await runner.check('OR-001 Ordner anlegen erscheint in der Liste', async () => {
      const result = await api('/api/dms/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Test-Ordner' }) });
      assert.equal(result.status, 201, JSON.stringify(result.body));
      folderId = result.body.id;
      const list = await api('/api/dms/folders');
      assert.ok(list.body.folders.some((f) => f.id === folderId && f.name === 'Test-Ordner'));
    });

    await runner.check('OR-002 Ordner umbenennen', async () => {
      const result = await api(`/api/dms/folders/${folderId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Test-Ordner neu' }) });
      assert.equal(result.status, 200);
      const row = await withDb(async (c) => (await c.query('SELECT name FROM dms_folders WHERE id=$1', [folderId])).rows[0]);
      assert.equal(row.name, 'Test-Ordner neu');
    });

    await runner.check('OR-003 Dokument einem Ordner zuweisen und wieder entfernen', async () => {
      const up = await page.evaluate(async (bytes) => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/dms/documents?name=ordner-test.pdf&titel=Ordner+Test', { method: 'POST',
          headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf }, body: new Uint8Array(bytes) });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      }, [...PDF]);
      assert.equal(up.status, 201);
      docId = up.body.id;
      const assign = await api(`/api/dms/documents/${docId}/folder`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId }) });
      assert.equal(assign.status, 200);
      assert.equal((await withDb(async (c) => (await c.query('SELECT folder_id FROM dms_documents WHERE id=$1', [docId])).rows[0])).folder_id, folderId);
      // Ordner ist jetzt nicht leer
      const second = await api(`/api/dms/documents/${docId}/folder`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId: null }) });
      assert.equal(second.status, 200);
    });

    await runner.check('OR-004 Ordner mit Dokument laesst sich nicht loeschen (409)', async () => {
      await api(`/api/dms/documents/${docId}/folder`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId }) });
      const result = await api(`/api/dms/folders/${folderId}`, { method: 'DELETE' });
      assert.equal(result.status, 409, JSON.stringify(result.body));
      assert.match(result.body.error, /nicht leer/);
    });

    await runner.check('OR-005 Leerer Ordner wird geloescht', async () => {
      await api(`/api/dms/documents/${docId}/folder`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId: null }) });
      const result = await api(`/api/dms/folders/${folderId}`, { method: 'DELETE' });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal((await withDb(async (c) => (await c.query('SELECT 1 FROM dms_folders WHERE id=$1', [folderId])).rows.length)), 0);
      folderId = null;
    });

    await runner.check('OR-006 Ungueltiger Ordner wird abgewiesen', async () => {
      const result = await api(`/api/dms/documents/${docId}/folder`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId: 'folder-gibt-es-nicht' }) });
      assert.equal(result.status, 400);
    });
  } finally {
    await withDb(async (c) => {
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
      if (folderId) await c.query('DELETE FROM dms_folders WHERE id=$1', [folderId]);
      await c.query("DELETE FROM dms_folders WHERE name LIKE 'Test-Ordner%'");
    });
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
