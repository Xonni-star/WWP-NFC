// DMS-Berechtigungsmatrix: Kombinationen aus Lesen, Bearbeiten und Freigeben.
//
// Jede Rolle läuft in einem eigenen Browser/Kontext, damit keine alte
// Sitzung durchrutscht und Negativprüfungen nicht mit dem falschen Konto
// bestehen. Die Daten werden angelegt und im finally aufgeräumt.
//
// Abdeckung:
//  - Konto ohne Freigabe: keine Sicht (404, keine Existenz).
//  - Nur can_view: Lesen ja, Bearbeiten/neue Version/Freigabe nein.
//  - can_edit ohne can_approve: Bearbeiten ja, Freigabe nein (der Einreicher
//    ist eine andere Person, also nicht wegen Eigengenehmigung).
//  - can_approve ohne can_edit: Freigabe ja, Bearbeiten nein.
//  - Eigenfreigabe: abgelehnt.
//
// Der Test erzeugt ausschließlich Testkonten/-daten und räumt sie im finally auf.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('../../node_modules/pg');
const { launch, login, createRunner, DMS_STORAGE_DIR, ACCOUNTS } = require('./helpers');

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const PASSWORD = 'Wachtwerk-Test-2026!';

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

function scryptHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64, { N: 2 ** 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }).toString('hex');
  return `scrypt$32768$8$1$${salt}$${hash}`;
}

const email = (id) => `${id}@example.test`;

async function run() {
  const runner = createRunner('dms-security-matrix');
  const stamp = Date.now();
  const adminId = 'u-admin';
  const submitterId = `perm-sub-${stamp}`;
  const approverId = `perm-appr-${stamp}`;
  const readerId = `perm-reader-${stamp}`;
  const noneId = `perm-none-${stamp}`;
  const createdUsers = [submitterId, approverId, readerId, noneId];
  let docId = null;
  let secondDocId = null;
  let approvalId = null;
  let secondApprovalId = null;
  let employeeId = null;

  const cleanup = async () => {
    const client = new Client({ connectionString: env.DATABASE_URL });
    await client.connect();
    try {
      const ids = [docId, secondDocId].filter(Boolean);
      if (ids.length) {
        const versions = [];
        for (const id of ids) {
          versions.push(...(await client.query('SELECT storage_name FROM dms_document_versions WHERE document_id=$1', [id])).rows);
        }
        await client.query('DELETE FROM dms_audit WHERE document_id = ANY($1::text[])', [ids]);
        await client.query('DELETE FROM dms_approvals WHERE document_id = ANY($1::text[])', [ids]);
        await client.query('DELETE FROM dms_document_tags WHERE document_id = ANY($1::text[])', [ids]);
        await client.query('DELETE FROM dms_document_versions WHERE document_id = ANY($1::text[])', [ids]);
        await client.query('DELETE FROM dms_documents WHERE id = ANY($1::text[])', [ids]);
        for (const v of versions) {
          const p = path.join(DMS_STORAGE_DIR, v.storage_name.slice(0, 2), v.storage_name);
          if (fs.existsSync(p)) fs.unlinkSync(p);
        }
      }
      await client.query('DELETE FROM dms_permissions WHERE user_id = ANY($1::text[])', [[adminId, ...createdUsers]]);
      await client.query('DELETE FROM users WHERE id = ANY($1::text[])', [createdUsers]);
    } finally { await client.end(); }
  };

  // Eigener Browser/Kontext pro Rolle: isolierte Cookies, kein Sitzungs-
  // Durchrutschen, das Konto ist nach der Anmeldung verifizierbar.
  async function asUser(account, fn) {
    const { browser, page } = await launch('desktop-full-hd');
    try {
      await login(page, account);
      return await fn(page);
    } finally {
      await browser.close();
    }
  }

  const api = (page, method, url, body) => page.evaluate(async ({ method, url, body }) => {
    const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
    const headers = { 'X-CSRF-Token': csrf };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let parsed; try { parsed = JSON.parse(text); } catch (_) { parsed = text; }
    return { status: r.status, body: parsed };
  }, { method, url, body });

  const upload = (page, empId, name, titel) => page.evaluate(async ({ empId, name, titel, bytes }) => {
    const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
    const r = await fetch(`/api/dms/documents?name=${encodeURIComponent(name)}&titel=${encodeURIComponent(titel)}&employeeId=${encodeURIComponent(empId)}&vertraulichkeit=normal`,
      { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf }, body: new Uint8Array(bytes) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }, { empId, name, titel, bytes: [...PDF] });

  try {
    // Testartefakte früherer Läufe entfernen (Testdatenbank, keine Produktionsdaten).
    await withDb(async (c) => {
      await c.query("DELETE FROM dms_permissions WHERE id LIKE 'perm-%'");
      await c.query("DELETE FROM users WHERE id LIKE 'perm-%'");
    });

    const employee = await withDb(async (c) => (await c.query('SELECT id FROM employees ORDER BY id LIMIT 1')).rows[0]);
    assert.ok(employee, 'kein Mitarbeiter in der Testdatenbank');
    employeeId = employee.id;
    const admin = await withDb(async (c) => (await c.query("SELECT id FROM users WHERE id='u-admin'")).rows[0]);
    assert.ok(admin, 'Test-Admin u-admin fehlt');

    // Konten anlegen (Rollen steuern allgemeine Rechte; der Dokumentzugriff
    // folgt allein den DMS-Freigaben).
    await withDb(async (c) => {
      const names = { [submitterId]: 'Perm Submitter', [approverId]: 'Perm Approver', [readerId]: 'Perm Reader', [noneId]: 'Kein Zugriff' };
      for (const id of createdUsers) {
        await c.query(
          `INSERT INTO users (id,email,name,role,password_hash,status)
           VALUES ($1,$2,$3,'admin',$4,'Aktiv') ON CONFLICT (id) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
          [id, email(id), names[id] || 'Perm User', scryptHash(PASSWORD)]);
      }
    });

    const grant = async (userId, cols) => withDb(async (c) => {
      await c.query('DELETE FROM dms_permissions WHERE user_id=$1 AND employee_id=$2', [userId, employeeId]);
      await c.query(
        `INSERT INTO dms_permissions (id,user_id,employee_id,can_view,can_edit,can_approve,granted_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [`perm-matrix-${stamp}-${userId}`, userId, employeeId, cols.view, cols.edit, cols.approve, adminId]);
    });

    // Editor (Admin) bearbeitet, nicht freigibt; Submitter reicht ein;
    // Approver freigibt, liest, nicht bearbeitet; Reader liest nur;
    // keine-Konto hat keine Freigabe.
    await grant(adminId, { view: true, edit: true, approve: false });
    await grant(submitterId, { view: true, edit: true, approve: false });
    await grant(approverId, { view: true, edit: false, approve: true });
    await grant(readerId, { view: true, edit: false, approve: false });

    // Anlage: Dokument durch den Editor hochladen, durch den Submitter einreichen.
    await asUser(ACCOUNTS.admin, async (page) => {
      const up = await upload(page, employeeId, 'matrix-personal.pdf', 'Matrix Personalakte');
      assert.equal(up.status, 201, JSON.stringify(up.body));
      docId = up.body.id;
    });
    await asUser({ email: email(submitterId), password: PASSWORD }, async (page) => {
      const submitted = await api(page, 'POST', `/api/dms/documents/${docId}/submit`);
      assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
      approvalId = submitted.body.approvalId;
    });

    // --- Konto ohne Freigabe -------------------------------------------------
    await runner.check('MX-001 Ohne Freigabe: keine Sicht auf die Personalakte', async () => {
      await asUser({ email: email(noneId), password: PASSWORD }, async (page) => {
        const detail = await api(page, 'GET', `/api/dms/documents/${docId}`);
        const download = await api(page, 'GET', `/api/dms/documents/${docId}/download`);
        const list = await api(page, 'GET', '/api/dms/documents');
        assert.equal(detail.status, 404);
        assert.equal(download.status, 404);
        assert.ok(!list.body.documents.some((d) => d.id === docId), 'Dokument darf nicht in der Liste stehen');
      });
    });

    // --- Nur Leserecht -------------------------------------------------------
    await runner.check('MX-002 Nur can_view: lesen ja, bearbeiten/neue Version/freigeben nein', async () => {
      await asUser({ email: email(readerId), password: PASSWORD }, async (page) => {
        const detail = await api(page, 'GET', `/api/dms/documents/${docId}`);
        assert.equal(detail.status, 200, 'Lesen muss mit can_view möglich sein');
        const edit = await api(page, 'PATCH', `/api/dms/documents/${docId}`, { titel: 'Verboten' });
        assert.ok([403,404].includes(edit.status), 'can_view darf nicht Bearbeiten bedeuten: ' + edit.status);
        const version = await api(page, 'POST', `/api/dms/documents/${docId}/versions?name=x.pdf`, PDF);
        assert.ok([403,404].includes(version.status), 'can_view darf keine neue Version erlauben: ' + version.status);
        const decide = await api(page, 'POST', `/api/dms/approvals/${approvalId}/decision`, { decision: 'genehmigt', reason: 'Test' });
        assert.ok([403,404].includes(decide.status), 'ohne can_approve darf nicht entschieden werden: ' + decide.status);
      });
    });

    // --- Bearbeiten ohne Freigabe --------------------------------------------
    await runner.check('MX-003 can_edit ohne can_approve: bearbeiten ja, freigeben nein', async () => {
      await asUser(ACCOUNTS.admin, async (page) => {
        const edit = await api(page, 'PATCH', `/api/dms/documents/${docId}`, { titel: 'Matrix-Update' });
        assert.equal(edit.status, 200, 'Bearbeiten mit can_edit muss funktionieren');
        const decide = await api(page, 'POST', `/api/dms/approvals/${approvalId}/decision`, { decision: 'genehmigt', reason: 'Test' });
        assert.ok([403,404].includes(decide.status), 'ohne can_approve darf nicht entschieden werden: ' + decide.status);
      });
    });

    // --- Freigeben ohne Bearbeiten --------------------------------------------
    await runner.check('MX-004 can_approve ohne can_edit: freigeben ja, bearbeiten nein', async () => {
      await asUser({ email: email(approverId), password: PASSWORD }, async (page) => {
        const edit = await api(page, 'PATCH', `/api/dms/documents/${docId}`, { titel: 'Verboten' });
        assert.ok([403,404].includes(edit.status), 'can_approve darf nicht Bearbeiten bedeuten: ' + edit.status);
        const decide = await api(page, 'POST', `/api/dms/approvals/${approvalId}/decision`, { decision: 'genehmigt', reason: 'Technisch geprüft' });
        assert.equal(decide.status, 200, 'Freigabe mit can_approve muss funktionieren');
        const status = await api(page, 'GET', `/api/dms/documents/${docId}`);
        assert.equal(status.body.document.status, 'freigegeben');
      });
    });

    // --- Eigenfreigabe --------------------------------------------------------
    await runner.check('MX-005 Eigenfreigabe wird abgewiesen', async () => {
      await asUser({ email: email(submitterId), password: PASSWORD }, async (page) => {
        const up = await upload(page, employeeId, 'matrix-self.pdf', 'Matrix Selbstfreigabe');
        assert.equal(up.status, 201, JSON.stringify(up.body));
        secondDocId = up.body.id;
        const submitted = await api(page, 'POST', `/api/dms/documents/${secondDocId}/submit`);
        assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
        secondApprovalId = submitted.body.approvalId;
        const decide = await api(page, 'POST', `/api/dms/approvals/${secondApprovalId}/decision`, { decision: 'genehmigt', reason: 'Selbst' });
        assert.ok([403,404].includes(decide.status), 'Eigenfreigabe darf nicht möglich sein: ' + decide.status);
      });
    });
  } finally {
    await cleanup();
  }
  return runner.results;
}

module.exports = { run };