// DMS-Ordnerzuordnung in der Oberfläche: anfordern, verschieben,
// entfernen, aktuellen Stand anzeigen, Fehler und Rechte serverseitig pruefen.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('../../node_modules/pg');
const { launch, login, createRunner, DMS_STORAGE_DIR, ACCOUNTS } = require('./helpers');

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
const runId = `${Date.now().toString(36)}-${process.pid}`;
const folderAName = `UI-Ordner A ${runId}`;
const folderBName = `UI-Ordner B ${runId}`;
const docTitle = `UI-Ordner-Test ${runId}`;

async function run() {
  const runner = createRunner('dms-folder-ui');
  const { browser, page } = await launch('desktop-full-hd');
  let ctx2 = null;
  let folderA = null;
  let folderB = null;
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

    // Testdaten: Der Administrator braucht eine globale Bearbeitungs-Berechtigung
    // fuer Dokumente ohne Mitarbeiter-/Objektzuordnung (synthetische Testdaten).
    await withDb(async (c) => {
      await c.query(`INSERT INTO dms_permissions (id, user_id, employee_id, site_id, can_view, can_edit, can_approve, granted_by)
        VALUES ('perm-admin-global-test', 'u-admin', NULL, NULL, true, true, true, 'u-admin')
        ON CONFLICT (id) DO UPDATE SET can_view=EXCLUDED.can_view, can_edit=EXCLUDED.can_edit, can_approve=EXCLUDED.can_approve`);
    });
    // Testdaten anlegen: zwei Ordner und ein Dokument ohne Ordner.
    const folderARes = await api('/api/dms/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: folderAName }) });
    assert.equal(folderARes.status, 201, JSON.stringify(folderARes.body));
    folderA = folderARes.body.id;
    const folderBRes = await api('/api/dms/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: folderBName }) });
    assert.equal(folderBRes.status, 201, JSON.stringify(folderBRes.body));
    folderB = folderBRes.body.id;
    const up = await page.evaluate(async (bytes) => {
      const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
      const r = await fetch(`/api/dms/documents?name=ui-ordner-test.pdf&titel=${encodeURIComponent('UI-Ordner-Test')}`, { method: 'POST',
        headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf }, body: new Uint8Array(bytes) });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    }, [...PDF]);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    docId = up.body.id;

    // Ansicht neu laden, damit Liste und Ordnerliste die neuen Daten enthalten.
    await page.reload();
    await page.click('[data-view="dms"]');
    const row = page.locator(`tr[data-doc-id="${docId}"]`);
    await row.waitFor({ timeout: 15000 });
    const folderCell = row.locator('td[data-folder-id]');
    const openFolderDialog = async () => {
      await row.locator('[data-action="dms-folder"]').click();
      await page.locator('#f-folder').waitFor({ timeout: 10000 });
    };
    const submitFolderDialog = async () => {
      await page.locator('#entity-form button[type=submit]').click();
      const closed = await page.waitForFunction(() => !document.querySelector('#entity-form'), null, { timeout: 15000 }).then(() => true).catch(() => false);
      const toast = await page.locator('.toast').innerText().catch(() => '');
      assert.ok(closed, `Dialog blieb nach dem Speichern offen. Toast: ${toast}`);
    };
    const waitFolderId = async (expected) => {
      await page.waitForFunction(({ id, fid }) => document.querySelector(`tr[data-doc-id="${id}"] td[data-folder-id]`)?.dataset.folderId === fid,
        { id: docId, fid: expected }, { timeout: 15000 });
    };
    const dbFolder = () => withDb(async (c) => (await c.query('SELECT folder_id FROM dms_documents WHERE id=$1', [docId])).rows[0].folder_id);

    await runner.check('OU-001 Aktueller Stand ist ohne Ordner und das Dialog zeigt keine Zuordnung', async () => {
      assert.equal(await folderCell.getAttribute('data-folder-id'), '');
      assert.match(await folderCell.innerText(), /ohne Ordner/);
      await openFolderDialog();
      assert.equal(await page.inputValue('#f-folder'), '');
      assert.ok(await page.locator('#f-folder option', { hasText: folderAName }).count() > 0);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#entity-form'), null, { timeout: 10000 });
    });

    await runner.check('OU-002 Dokument einem Ordner zuweisen und den neuen Stand anzeigen', async () => {
      await openFolderDialog();
      await page.selectOption('#f-folder', folderA);
      await submitFolderDialog();
      await waitFolderId(folderA);
      assert.equal(await folderCell.getAttribute('data-folder-id'), folderA);
      assert.match(await folderCell.innerText(), new RegExp(folderAName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.equal(await dbFolder(), folderA);
      // Aktuellen Stand im Dialog wieder anzeigen.
      await openFolderDialog();
      assert.equal(await page.inputValue('#f-folder'), folderA);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#entity-form'), null, { timeout: 10000 });
    });

    await runner.check('OU-003 Dokument in einen anderen Ordner verschieben', async () => {
      await openFolderDialog();
      assert.equal(await page.inputValue('#f-folder'), folderA, 'Dialog muss den aktuellen Ordner vorauswaehlen');
      await page.selectOption('#f-folder', folderB);
      await submitFolderDialog();
      await waitFolderId(folderB);
      assert.equal(await folderCell.getAttribute('data-folder-id'), folderB);
      assert.match(await folderCell.innerText(), new RegExp(folderBName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.equal(await dbFolder(), folderB);
    });

    await runner.check('OU-004 Ordnerzuordnung entfernen und "ohne Ordner" anzeigen', async () => {
      await openFolderDialog();
      assert.equal(await page.inputValue('#f-folder'), folderB);
      await page.selectOption('#f-folder', '', { label: 'ohne Ordner' });
      await submitFolderDialog();
      await waitFolderId('');
      assert.equal(await folderCell.getAttribute('data-folder-id'), '');
      assert.match(await folderCell.innerText(), /ohne Ordner/);
      assert.equal(await dbFolder(), null);
    });

    await runner.check('OU-005 Serverfehler wird angezeigt und das Dialog bleibt offen', async () => {
      await openFolderDialog();
      await page.route('**/api/dms/documents/*/folder', (route) => route.fulfill({
        status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Testfehler Ordner' })
      }));
      await page.locator('#entity-form button[type=submit]').click();
      await page.waitForFunction(() => document.querySelector('.toast')?.textContent?.includes('Testfehler Ordner'), null, { timeout: 10000 });
      assert.ok(await page.locator('#entity-form').isVisible(), 'Dialog muss bei einem Fehler offen bleiben');
      await page.unroute('**/api/dms/documents/*/folder');
    });

    await runner.check('OU-006 Ungueltiger Ordner wird serverseitig abgewiesen', async () => {
      const result = await api(`/api/dms/documents/${docId}/folder`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId: 'folder-gibt-es-nicht' }) });
      assert.equal(result.status, 400, JSON.stringify(result.body));
      assert.equal(await dbFolder(), null);
    });

    await runner.check('OU-007 Ohne Redaktionsrecht keine Ordnerzuordnung (404, unveraendert)', async () => {
      ctx2 = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
      const page2 = await ctx2.newPage();
      await login(page2, ACCOUNTS.employee);
      const result = await page2.evaluate(async ({ url, folderId }) => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ folderId }) });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      }, { url: `/api/dms/documents/${docId}/folder`, folderId: folderA });
      assert.equal(result.status, 404, JSON.stringify(result.body));
      assert.equal(await dbFolder(), null, 'Eine nicht erlaubte Zuordnung darf die Datenbank nicht ändern');
    });
  } finally {
    await withDb(async (c) => {
      if (docId) {
        const versions = (await c.query('SELECT storage_name FROM dms_document_versions WHERE document_id=$1', [docId])).rows;
        await c.query('DELETE FROM dms_audit WHERE document_id=$1', [docId]);
        await c.query('DELETE FROM dms_document_versions WHERE document_id=$1', [docId]);
        await c.query('DELETE FROM dms_documents WHERE id=$1', [docId]);
        for (const v of versions) {
          for (const dir of [path.join('/home/xonni/.local/share/wachtwerk/dms'), DMS_STORAGE_DIR]) {
            const p = path.join(dir, v.storage_name.slice(0, 2), v.storage_name);
            if (fs.existsSync(p)) fs.unlinkSync(p);
          }
        }
      }
      if (folderA) await c.query('DELETE FROM dms_folders WHERE id=$1', [folderA]);
      if (folderB) await c.query('DELETE FROM dms_folders WHERE id=$1', [folderB]);
    }).catch((error) => console.error('Cleanup dms-folder-ui fehlgeschlagen:', error.message));
    if (ctx2) await ctx2.close().catch(() => {});
    await browser.close().catch(() => {});
  }
  return runner.results;
}

module.exports = { run };
