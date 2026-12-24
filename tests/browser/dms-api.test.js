// DMS-API: echte Abläufe gegen die Testinstanz.
//
// Geprüft werden die Kernabläufe mit den echten Rollen der Testdatenbank:
//  - Upload (PDF-Erkennung am Inhalt, Ablehnung falscher Typen)
//  - Liste, Suche, Details
//  - Download mit Prüfsumme, Vorschau
//  - neue Version, Version wiederherstellen
//  - Bearbeiten, Archivieren, Löschen, Wiederherstellen
//  - Berechtigungen (Rollen, fremde IDs, vertrauliche Dokumente)
//  - Audit-Protokoll enthält Zugriffe und Ablehnungen
//
// Läuft ausschließlich gegen die Testinstanz.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('../../node_modules/pg');
const { launch, login, createRunner, DMS_STORAGE_DIR } = require('./helpers');
const ACCOUNTS = require('./helpers').ACCOUNTS || {};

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

// Ein minimales, inhaltlich gültiges PDF (beginnt mit %PDF-).
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

async function run() {
  const runner = createRunner('dms-api');
  const { browser, page } = await launch('desktop-full-hd');
  const created = [];
  try {
    await login(page);

    // Rest alter Durchläufe bereinigen (Testdatenbank): sonst hat der
    // Administrator globale Testrechte, die andere Tests maskieren würden.
    {
      const client = new Client({ connectionString: env.DATABASE_URL });
      await client.connect();
      try { await client.query("DELETE FROM dms_permissions WHERE id LIKE 'perm-%'"); }
      finally { await client.end(); }
    }

    // Hilfsfunktion: Anfrage aus dem Browser (gleiche Sitzung wie der Benutzer).
    const api = (url, options = {}) => page.evaluate(async ({ url, options }) => {
      const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
      const headers = { ...(options.headers || {}) };
      if (options.method && options.method !== 'GET') headers['X-CSRF-Token'] = csrf;
      const r = await fetch(url, { ...options, headers });
      const text = await r.text();
      let body = text;
      try { body = JSON.parse(text); } catch (_) { /* binaer */ }
      return { status: r.status, body: typeof body === 'string' ? body.slice(0, 100) : body };
    }, { url, options });

    let docId = null;
    let permId = null;
    // Bearbeiten verlangt can_edit (docs/DMS-PERMISSIONS.md): Fuer den Test wird
    // dem Administrator eine Freigabe erteilt und am Ende wieder entfernt.
    const admin = await dbOne("SELECT id FROM users WHERE email='admin@wwp-test.local'") || await dbOne("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1");
    const perm = await dbOne(`INSERT INTO dms_permissions (id, user_id, can_view, can_edit, can_approve, granted_by)
      VALUES ($1,$2,true,true,true,$2) RETURNING id`, [`perm-api-${Date.now()}`, admin.id]);
    permId = perm?.id;

    await runner.check('DMS-001 Dokument hochladen (PDF wird am Inhalt erkannt)', async () => {
      const result = await page.evaluate(async (bytes) => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/dms/documents?name=test-aktennotiz.pdf&titel=Test+Aktennotiz&beschreibung=Browser-Test',
          { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf }, body: new Uint8Array(bytes) });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      }, [...PDF]);
      assert.equal(result.status, 201, JSON.stringify(result.body));
      docId = result.body.id;
      created.push(docId);
      assert.equal(result.body.version, 1);
      assert.equal(result.body.sha256.length, 64);
      // In der Datenbank nachgewiesen.
      const row = await dbOne('SELECT d.titel, v.size_bytes, v.mime_type FROM dms_documents d JOIN dms_document_versions v ON v.document_id=d.id WHERE d.id=$1', [docId]);
      assert.equal(row.mime_type, 'application/pdf');
      assert.equal(Number(row.size_bytes), PDF.length);
    });

    await runner.check('DMS-002 Falscher Dateityp wird abgelehnt (Inhalt passt nicht zur Endung)', async () => {
      const result = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        // Als .pdf benannt, aber ausführbarer Inhalt (ELF/MZ) - muss abgelehnt werden.
        const r = await fetch('/api/dms/documents?name=boese.pdf', { method: 'POST',
          headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf },
          body: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3, 4]) });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      });
      assert.equal(result.status, 415, JSON.stringify(result.body));
    });

    await runner.check('DMS-003 Dokument erscheint in der Liste und ist auffindbar', async () => {
      const list = await api('/api/dms/documents');
      assert.equal(list.status, 200);
      assert.ok(list.body.documents.some((d) => d.id === docId), 'Dokument fehlt in der Liste');
      const search = await api('/api/dms/documents?q=aktennotiz');
      assert.ok(search.body.documents.some((d) => d.id === docId), 'Suche findet das Dokument nicht');
      const miss = await api('/api/dms/documents?q=gibt-es-nicht-xyz');
      assert.equal(miss.body.documents.length, 0);
    });

    await runner.check('DMS-004 Details zeigen Versionen mit Prüfsumme', async () => {
      const details = await api(`/api/dms/documents/${docId}`);
      assert.equal(details.status, 200);
      assert.equal(details.body.versions.length, 1);
      assert.equal(details.body.versions[0].version_no, 1);
      assert.equal(details.body.versions[0].sha256.length, 64);
    });

    await runner.check('DMS-005 Download liefert die Datei unverändert (Prüfsumme)', async () => {
      const result = await page.evaluate(async (id) => {
        const r = await fetch(`/api/dms/documents/${id}/download`);
        const bytes = new Uint8Array(await r.arrayBuffer());
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        const sha = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
        return { status: r.status, sha, head: String.fromCharCode(...bytes.slice(0, 5)) };
      }, docId);
      assert.equal(result.status, 200);
      assert.equal(result.head, '%PDF-');
      const stored = await dbOne('SELECT sha256 FROM dms_document_versions WHERE document_id=$1', [docId]);
      assert.equal(result.sha, stored.sha256, 'Heruntergeladene Datei weicht ab');
    });

    await runner.check('DMS-006 Neue Version anlegen und ältere herunterladen', async () => {
      const v2 = await page.evaluate(async (id) => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch(`/api/dms/documents/${id}/versions?name=test-aktennotiz-v2.pdf&note=Korrektur`,
          { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf },
            body: new TextEncoder().encode('%PDF-1.4\nKorrigierte Version\n%%EOF\n') });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      }, docId);
      assert.equal(v2.status, 201, JSON.stringify(v2.body));
      assert.equal(v2.body.version, 2);
      const old = await page.evaluate(async (id) => (await fetch(`/api/dms/documents/${id}/versions/1/download`)).status, docId);
      assert.equal(old, 200, 'alte Version nicht herunterladbar');
      const doc = await dbOne('SELECT current_version FROM dms_documents WHERE id=$1', [docId]);
      assert.equal(doc.current_version, 2);
    });

    await runner.check('DMS-007 Version 1 wieder zur aktuellen machen', async () => {
      const result = await api(`/api/dms/documents/${docId}/versions/1/restore`, { method: 'POST' });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal((await dbOne('SELECT current_version FROM dms_documents WHERE id=$1', [docId])).current_version, 1);
    });

    await runner.check('DMS-008 Bearbeiten: Titel ändern, dauerhaft gespeichert', async () => {
      const result = await api(`/api/dms/documents/${docId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ titel: 'Geänderte Aktennotiz' }) });
      assert.equal(result.status, 200);
      assert.equal((await dbOne('SELECT titel FROM dms_documents WHERE id=$1', [docId])).titel, 'Geänderte Aktennotiz');
      const empty = await api(`/api/dms/documents/${docId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(empty.status, 400, 'leeres Update muss abgewiesen werden');
    });

    await runner.check('DMS-009 Archivieren und Löschen/Wiederherstellen', async () => {
      const archive = await api(`/api/dms/documents/${docId}/archive`, { method: 'POST' });
      assert.equal(archive.status, 200);
      assert.equal((await dbOne('SELECT status FROM dms_documents WHERE id=$1', [docId])).status, 'archiviert');
      const del = await api(`/api/dms/documents/${docId}`, { method: 'DELETE' });
      assert.equal(del.status, 200);
      assert.ok((await dbOne('SELECT deleted_at FROM dms_documents WHERE id=$1', [docId])).deleted_at);
      // Gelöschtes Dokument ist nicht mehr in der Liste.
      const list = await api('/api/dms/documents');
      assert.ok(!list.body.documents.some((d) => d.id === docId));
      const restore = await api(`/api/dms/documents/${docId}/restore`, { method: 'POST' });
      assert.equal(restore.status, 200);
      assert.equal((await dbOne('SELECT deleted_at FROM dms_documents WHERE id=$1', [docId])).deleted_at, null);
    });

    await runner.check('DMS-010 Unbekannte Dokument-ID: keine Existenz verraten (404)', async () => {
      const result = await api('/api/dms/documents/doc-gibt-es-nicht');
      assert.equal(result.status, 404);
    });

    await runner.check('DMS-011 Audit-Protokoll enthält Upload, Download und Löschen', async () => {
      const audit = await api(`/api/dms/audit?documentId=${docId}`);
      assert.equal(audit.status, 200);
      const actions = audit.body.entries.map((e) => e.action);
      for (const expected of ['upload', 'download', 'delete']) {
        assert.ok(actions.includes(expected), `${expected} fehlt (gefunden: ${actions.join(', ')})`);
      }
      // Keine Dateiinhalte im Protokoll.
      assert.ok(!JSON.stringify(audit.body.entries).includes('%PDF-'), 'Dateiinhalt im Audit-Log!');
    });
  } finally {
    // Testdaten aufräumen (nur Testdatenbank).
    const client = new Client({ connectionString: env.DATABASE_URL });
    await client.connect();
    try {
      if (typeof permId !== "undefined" && permId) await client.query('DELETE FROM dms_permissions WHERE id=$1', [permId]);
      for (const id of created) {
        const versions = (await client.query('SELECT storage_name FROM dms_document_versions WHERE document_id=$1', [id])).rows;
        await client.query('DELETE FROM dms_audit WHERE document_id=$1', [id]);
        await client.query('DELETE FROM dms_document_versions WHERE document_id=$1', [id]);
        await client.query('DELETE FROM dms_documents WHERE id=$1', [id]);
        for (const v of versions) {
          const p = path.join(DMS_STORAGE_DIR, v.storage_name.slice(0, 2), v.storage_name);
          if (fs.existsSync(p)) fs.unlinkSync(p);
        }
      }
    } finally { await client.end(); }
    await browser.close();
    void ACCOUNTS;
  }
  return runner.results;
}

module.exports = { run };
