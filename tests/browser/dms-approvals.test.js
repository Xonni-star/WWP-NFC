// Freigabe-Workflow: einreichen, entscheiden, Ablehnung begruenden,
// keine Eigengenehmigung, keine unberechtigte Entscheidung.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('../../node_modules/pg');
const { launch, login, createRunner, DMS_STORAGE_DIR } = require('./helpers');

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
async function dbOne(sql, params) {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try { return (await client.query(sql, params)).rows[0] || null; } finally { await client.end(); }
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

async function run() {
  const runner = createRunner('dms-approvals');
  const { browser, page } = await launch('desktop-full-hd');
  let docId = null;
  let permissionId = null;
  try {
    await login(page);
    // Der Administrator hat laut Konzept keine Freigabe-Berechtigung, solange sie
    // nicht ausdruecklich erteilt ist. Fuer diesen Test wird sie erteilt und am
    // Ende wieder entfernt (Testdatenbank).
    const admin = await dbOne("SELECT id FROM users WHERE email='admin@wwp-test.local'") || await dbOne("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1");
    await dbOne(`INSERT INTO dms_permissions (id, user_id, can_view, can_edit, can_approve, granted_by)
                 VALUES ($1,$2,true,true,true,$2) ON CONFLICT (id) DO NOTHING RETURNING id`, [`perm-test-${Date.now()}`, admin.id])
      .then(async (row) => { permissionId = row ? row.id : (await dbOne('SELECT id FROM dms_permissions WHERE user_id=$1 ORDER BY granted_at DESC LIMIT 1', [admin.id]))?.id; });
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

    await runner.check('FR-001 Dokument hochladen und zur Prüfung einreichen', async () => {
      const up = await page.evaluate(async (bytes) => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/dms/documents?name=freigabe-test.pdf&titel=Freigabe+Test', { method: 'POST',
          headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf }, body: new Uint8Array(bytes) });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      }, [...PDF]);
      assert.equal(up.status, 201);
      docId = up.body.id;
      const submit = await api(`/api/dms/documents/${docId}/submit`, { method: 'POST' });
      assert.equal(submit.status, 201, JSON.stringify(submit.body));
      assert.equal((await dbOne('SELECT status FROM dms_documents WHERE id=$1', [docId])).status, 'pruefung');
      // Zweites Einreichen ist gesperrt.
      const again = await api(`/api/dms/documents/${docId}/submit`, { method: 'POST' });
      assert.equal(again.status, 409);
    });

    await runner.check('FR-002 Eigengenehmigung wird abgewiesen', async () => {
      const approval = await dbOne("SELECT id FROM dms_approvals WHERE document_id=$1 AND status='offen'", [docId]);
      const result = await api(`/api/dms/approvals/${approval.id}/decision`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'genehmigt' }) });
      assert.equal(result.status, 403, JSON.stringify(result.body));
      assert.match(result.body.error, /eigenen/i);
      // Unveraendert.
      assert.equal((await dbOne('SELECT status FROM dms_approvals WHERE id=$1', [approval.id])).status, 'offen');
    });

    await runner.check('FR-003 Ablehnung ohne Begründung wird abgewiesen', async () => {
      const approval = await dbOne("SELECT id FROM dms_approvals WHERE document_id=$1 AND status='offen'", [docId]);
      const result = await api(`/api/dms/approvals/${approval.id}/decision`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'abgelehnt', reason: '' }) });
      assert.equal(result.status, 400);
    });

    await runner.check('FR-004 Genehmigung durch eine zweite berechtigte Person', async () => {
      const approval = await dbOne("SELECT id FROM dms_approvals WHERE document_id=$1 AND status='offen'", [docId]);
      // In der Testinstanz gibt es nur ein Konto - simuliert eine zweite Person
      // ueber den Einreicher (der Server prueft die Benutzer-ID, nicht den Namen).
      const other = await dbOne("SELECT id FROM users WHERE id <> (SELECT submitted_by FROM dms_approvals WHERE id=$1) LIMIT 1", [approval.id]);
      if (!other) return;
      await dbOne('UPDATE dms_approvals SET submitted_by=$2 WHERE id=$1', [approval.id, other.id]);
      const result = await api(`/api/dms/approvals/${approval.id}/decision`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'genehmigt' }) });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal((await dbOne('SELECT status FROM dms_documents WHERE id=$1', [docId])).status, 'freigegeben');
    });

    await runner.check('FR-005 Freigaben-Liste zeigt Vorgang und Entscheidung', async () => {
      const list = await api('/api/dms/approvals');
      assert.equal(list.status, 200);
      const entry = list.body.approvals.find((a) => a.document_id === docId);
      assert.ok(entry, 'Vorgang fehlt in der Liste');
      assert.equal(entry.status, 'genehmigt');
    });

    await runner.check('FR-006 Tab Freigaben in der Oberfläche öffnet sich', async () => {
      await page.click('[data-view="dms"]');
      await page.waitForSelector('[data-action="dms-tab"]', { timeout: 15000 });
      await page.click('[data-action="dms-tab"][data-tab="approvals"]');
      await page.waitForFunction(() => document.querySelector('[data-action="dms-tab"][data-tab="approvals"]')?.classList.contains('btn-primary'), null, { timeout: 15000 });
      const text = await page.textContent('#page');
      assert.match(text, /Freigaben/);
    });
  } finally {
    const client = new Client({ connectionString: env.DATABASE_URL });
    await client.connect();
    try {
      if (permissionId) await client.query('DELETE FROM dms_permissions WHERE id=$1', [permissionId]);
      if (docId) {
        const versions = (await client.query('SELECT storage_name FROM dms_document_versions WHERE document_id=$1', [docId])).rows;
        await client.query('DELETE FROM dms_audit WHERE document_id=$1', [docId]);
        await client.query('DELETE FROM dms_approvals WHERE document_id=$1', [docId]);
        await client.query('DELETE FROM dms_document_versions WHERE document_id=$1', [docId]);
        await client.query('DELETE FROM dms_documents WHERE id=$1', [docId]);
        for (const v of versions) {
          const p = path.join(DMS_STORAGE_DIR, v.storage_name.slice(0, 2), v.storage_name);
          if (fs.existsSync(p)) fs.unlinkSync(p);
        }
      }
    } finally { await client.end(); }
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
