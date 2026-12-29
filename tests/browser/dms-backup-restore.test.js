// DMS-Backup und Wiederherstellung ueber die echten API-Endpunkte.
//
// Geprüft wird der gesamte Weg mit dem laufenden Server und echter Session:
//  - Dokument hochladen, Backup erstellen,
//  - Backup mit manipulierter Prüfsumme / fehlender Datei / ungültigem Base64
//    wird beim Hochladen abgewiesen und ändert nichts,
//  - gültiges Backup wird wiederhergestellt und die Dokumentdatei ist danach
//    inhaltlich identisch (SHA-256),
//  - Nicht-Admin können keine Backups erstellen oder wiederherstellen.
//
// Läuft ausschließlich gegen die Testinstanz mit Testdaten.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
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
const TEST_PASSWORD = process.env.TEST_BROWSER_PASSWORD || process.env.ADMIN_PASSWORD || process.env.TEST_DATA_PASSWORD || 'Wachtwerk-Test-2026!';
async function dbQuery(sql, params) {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try { return (await client.query(sql, params)).rows; } finally { await client.end(); }
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

async function run() {
  const runner = createRunner('dms-backup-restore');
  const { browser, page } = await launch('desktop-full-hd');
  let uploadedDocId = null;
  let uploadedStorageName = null;
  let backupName = null;
  const createdBackups = [];
  try {
    await login(page);

    const api = (url, options = {}) => page.evaluate(async ({ url, options }) => {
      const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
      const headers = { ...(options.headers || {}) };
      if (options.method && options.method !== 'GET') headers['X-CSRF-Token'] = csrf;
      const r = await fetch(url, { ...options, headers });
      const text = await r.text();
      let body = text;
      try { body = JSON.parse(text); } catch (_) { /* binär */ }
      return { status: r.status, body: typeof body === 'string' ? body.slice(0, 200) : body };
    }, { url, options });

    const downloadBackup = async (name) => page.evaluate(async (n) => {
      const r = await fetch(`/api/admin/backup/${encodeURIComponent(n)}`);
      return { status: r.status, bytes: Array.from(new Uint8Array(await r.arrayBuffer())) };
    }, name);

    const uploadBackup = async (buffer) => page.evaluate(async (bytes) => {
      const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
      const r = await fetch('/api/admin/backup/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/gzip', 'X-CSRF-Token': csrf },
        body: new Uint8Array(bytes)
      });
      const text = await r.text();
      let body; try { body = JSON.parse(text); } catch (_) { body = text; }
      return { status: r.status, body };
    }, [...buffer]);

    const restoreBackup = async (name) => api(`/api/admin/backup/${encodeURIComponent(name)}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'WIEDERHERSTELLEN' })
    });

    const readBackupDump = async (name) => JSON.parse(zlib.gunzipSync(Buffer.from((await downloadBackup(name)).bytes)));

    await runner.check('BR-001 Dokument hochladen und Backup erstellen', async () => {
      const uploaded = await page.evaluate(async (bytes) => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/dms/documents?name=restore-test.pdf&titel=Restore-Test',
          { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf }, body: new Uint8Array(bytes) });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      }, [...PDF]);
      assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
      assert.equal(uploaded.body.sha256, sha256(PDF));
      uploadedDocId = uploaded.body.id;
      const versions = await dbQuery('SELECT storage_name FROM dms_document_versions WHERE document_id=$1 ORDER BY version_no DESC LIMIT 1', [uploadedDocId]);
      uploadedStorageName = versions[0]?.storage_name;
      assert.ok(uploadedStorageName, 'storage_name der Version fehlt');

      const before = await api('/api/admin/backup');
      const created = await api('/api/admin/backup', { method: 'POST' });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.ok(created.body.name, 'Backupname fehlt');
      assert.ok(created.body.dmsFiles >= 1, `Dokumentdateien im Backup: ${created.body.dmsFiles}`);
      backupName = created.body.name;
      createdBackups.push(backupName);
      // Das neue Backup muss das hochgeladene Dokument und seine Date enthalten.
      const dump = await readBackupDump(backupName);
      const entry = Object.entries(dump.dmsFiles).find(([, e]) => e.sha256 === sha256(PDF));
      assert.ok(entry, 'Dokumentdatei nicht im Backup');
      assert.equal(created.body.dmsFiles, Object.keys(dump.dmsFiles).length, 'gemeldete Dateianzahl weicht ab');
      assert.ok(before.body.backups.length < (await api('/api/admin/backup')).body.backups.length, 'Backup wurde nicht gespeichert');
    });

    await runner.check('BR-002 Backup mit manipulierter Prüfsumme wird beim Upload abgewiesen', async () => {
      const dump = await readBackupDump(backupName);
      assert.ok(dump.dmsFiles[uploadedStorageName], 'Referenzdatei nicht im Backup');
      dump.dmsFiles[uploadedStorageName].sha256 = '0'.repeat(64); // gültiges Base64, falsche Prüfsumme
      const before = await api('/api/admin/backup');
      const result = await uploadBackup(zlib.gzipSync(Buffer.from(JSON.stringify(dump))));
      assert.equal(result.status, 400, `Erwartet 400, erhalten: ${result.status} ${JSON.stringify(result.body)}`);
      assert.match(JSON.stringify(result.body), /Prüfsumme|beschädigt/);
      const after = await api('/api/admin/backup');
      assert.equal(after.body.backups.length, before.body.backups.length, 'Manipuliertes Backup wurde trotzdem gespeichert');
    });

    await runner.check('BR-003 Backup mit fehlender referenzierter Datei wird abgewiesen', async () => {
      const dump = await readBackupDump(backupName);
      assert.ok(dump.dmsFiles[uploadedStorageName], 'Referenzdatei nicht im Backup');
      delete dump.dmsFiles[uploadedStorageName];
      dump.dmsFileCount = Object.keys(dump.dmsFiles).length;
      const result = await uploadBackup(zlib.gzipSync(Buffer.from(JSON.stringify(dump))));
      assert.equal(result.status, 400, `Erwartet 400, erhalten: ${result.status} ${JSON.stringify(result.body)}`);
      assert.match(JSON.stringify(result.body), /fehlt|unvollständig/);
    });

    await runner.check('BR-004 Ungültiges Base64 wird beim Upload abgewiesen', async () => {
      const dump = await readBackupDump(backupName);
      assert.ok(dump.dmsFiles[uploadedStorageName], 'Referenzdatei nicht im Backup');
      dump.dmsFiles[uploadedStorageName].content = '@@@@';
      dump.dmsFiles[uploadedStorageName].sha256 = sha256(Buffer.from('x'));
      const result = await uploadBackup(zlib.gzipSync(Buffer.from(JSON.stringify(dump))));
      assert.equal(result.status, 400, `Erwartet 400, erhalten: ${result.status} ${JSON.stringify(result.body)}`);
      assert.match(JSON.stringify(result.body), /Base64/);
    });

    await runner.check('BR-005 Gültiges Backup: Wiederherstellung und Dateiinhalt identisch', async () => {
      const restored = await restoreBackup(backupName);
      assert.equal(restored.status, 200, JSON.stringify(restored.body));
      assert.equal(restored.body.ok, true);
      assert.ok(restored.body.safetyBackup, 'Sicherheitsbackup fehlt');

      // Ein vollständiger Backup-Restore ersetzt auch die Benutzer-Tabelle;
      // alle Sitzungen werden damit ungültig (sicherste Variante). Neu anmelden
      // und dann den Dateiinhalt prüfen.
      await login(page, { email: 'admin@wwp-test.local', password: TEST_PASSWORD });
      const download = await page.evaluate(async (id) => {
        const r = await fetch(`/api/dms/documents/${id}/download`);
        const bytes = new Uint8Array(await r.arrayBuffer());
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        return { status: r.status, sha: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('') };
      }, uploadedDocId);
      assert.equal(download.status, 200);
      assert.equal(download.sha, sha256(PDF), 'Nach dem Restore weicht die Dokumentdatei ab');
    });

    await runner.check('BR-006 Nur Admin/Geschäftsführung kann Backups verwalten', async () => {
      await login(page, { email: 'm.yilmaz@nordwacht.example', password: TEST_PASSWORD });
      const asEmployee = await api('/api/admin/backup', { method: 'POST' });
      assert.equal(asEmployee.status, 403, 'Mitarbeiter konnte ein Backup erstellen');
      const deniedRestore = await restoreBackup(backupName);
      assert.equal(deniedRestore.status, 403, 'Mitarbeiter konnte ein Backup wiederherstellen');

      await login(page, { email: 'anna.krueger@nordwacht.example', password: TEST_PASSWORD });
      const asDispatcher = await api('/api/admin/backup', { method: 'POST' });
      assert.equal(asDispatcher.status, 403, 'Disposition konnte ein Backup erstellen');
    });

    await runner.check('BR-007 Testbackups und Testdokument aufräumen', async () => {
      await login(page, { email: 'admin@wwp-test.local', password: TEST_PASSWORD });
      for (const name of createdBackups) {
        await api(`/api/admin/backup/${encodeURIComponent(name)}`, { method: 'DELETE' });
      }
      const doc = await api(`/api/dms/documents/${uploadedDocId}`, { method: 'DELETE' });
      assert.equal(doc.status, 200, 'Testdokument konnte nicht gelöscht werden');
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };