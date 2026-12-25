// Audit-Schreibfehler: Fehler duerfen nicht verschluckt werden, und eine
// kritische Aenderung plus Audit-Eintrag muessen atomar sein.
//
// Nachweis: Mit umbenannter dms_audit (Simulation eines Schreibfehlers)
//   - wirft writeAudit (kein stilles Verschlucken),
//   - rollt withAuditTransaction die Datenaenderung zurueck und wirft,
//   - meldet writeAuditSafe den Fehler im Log und liefert false zurueck.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Client, Pool } = require('../node_modules/pg');
const { writeAudit, writeAuditSafe, withAuditTransaction } = require('../server/dms/dms-audit');

function loadEnv(file) {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, 'utf8');
  return Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    return [line.slice(0, i), line.slice(i + 1)];
  }));
}

const env = loadEnv(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env') || {};
// In CI/Required: die Eigentümer-/Migrationsrolle (darf dms_audit umbenennen).
const ownerUrl = process.env.DMS_OWNER_DATABASE_URL || env.DATABASE_URL || null;
const pool = ownerUrl ? new Pool({ connectionString: ownerUrl }) : null;
const DOC_ID = `audit-error-test-${process.pid}-${Date.now()}`;

async function renameAudit(to) {
  const c = new Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    await c.query(to === 'off'
      ? 'ALTER TABLE dms_audit RENAME TO dms_audit_off'
      : 'ALTER TABLE dms_audit_off RENAME TO dms_audit');
  } finally { await c.end(); }
}

test.after(async () => {
  if (pool) await pool.end();
});

test('writeAudit wirft bei fehlendem Audit-Protokoll (kein stilles Verschlucken)', async (t) => {
  if (!pool) return t.skip('Keine Testdatenbank konfiguriert (lokaler optionaler Modus)');
  await renameAudit('off');
  try {
    await assert.rejects(
      writeAudit(pool, { user: { id: 'u1', email: 'u1@example.test' }, action: 'edit', documentId: DOC_ID, result: 'ok' }),
      /dms_audit/
    );
  } finally {
    await renameAudit('on');
  }
});

test('withAuditTransaction rollt die Datenaenderung zurück, wenn der Audit schreibt nicht', async (t) => {
  if (!pool) return t.skip('Keine Testdatenbank konfiguriert (lokaler optionaler Modus)');
  const client = await pool.connect();
  let before;
  try {
    before = (await client.query('SELECT count(*)::int n FROM dms_documents WHERE id=$1', [DOC_ID])).rows[0].n;
    await renameAudit('off');
    await assert.rejects(
      withAuditTransaction(
        pool,
        async (tx) => {
          await tx.query('INSERT INTO dms_documents (id, titel) VALUES ($1,$2)', [DOC_ID, 'Audit-Fehler-Test']);
        },
        { user: { id: 'u1', email: 'u1@example.test' }, action: 'edit', documentId: DOC_ID, result: 'ok' }
      ),
      /dms_audit/
    );
    const after = (await client.query('SELECT count(*)::int n FROM dms_documents WHERE id=$1', [DOC_ID])).rows[0].n;
    assert.equal(after, before, 'Die kritische Änderung darf bei Audit-Fehler nicht committet sein');
  } finally {
    await renameAudit('on');
    await client.query('DELETE FROM dms_documents WHERE id=$1', [DOC_ID]).catch(() => {});
    await client.query('DELETE FROM dms_audit WHERE document_id=$1', [DOC_ID]).catch(() => {});
    client.release();
  }
});

test('withAuditTransaction committed Datenänderung und Audit zusammen erfolgreich', async (t) => {
  if (!pool) return t.skip('Keine Testdatenbank konfiguriert (lokaler optionaler Modus)');
  const client = await pool.connect();
  try {
    await withAuditTransaction(
      pool,
      async (tx) => {
        await tx.query('INSERT INTO dms_documents (id, titel) VALUES ($1,$2)', [DOC_ID, 'Audit-OK-Test']);
      },
      { user: { id: 'u1', email: 'u1@example.test' }, action: 'edit', documentId: DOC_ID, result: 'ok' }
    );
    const doc = (await client.query('SELECT count(*)::int n FROM dms_documents WHERE id=$1', [DOC_ID])).rows[0].n;
    const audit = (await client.query('SELECT count(*)::int n FROM dms_audit WHERE document_id=$1', [DOC_ID])).rows[0].n;
    assert.equal(doc, 1, 'Dokument muss committet sein');
    assert.equal(audit, 1, 'Audit-Eintrag muss committet sein');
  } finally {
    await client.query('DELETE FROM dms_documents WHERE id=$1', [DOC_ID]).catch(() => {});
    await client.query('DELETE FROM dms_audit WHERE document_id=$1', [DOC_ID]).catch(() => {});
    client.release();
  }
});

test('writeAuditSafe meldet den Fehler sichtbar und liefert false (nicht still)', async (t) => {
  if (!pool) return t.skip('Keine Testdatenbank konfiguriert (lokaler optionaler Modus)');
  const calls = [];
  const original = console.error;
  console.error = (...args) => calls.push(args.join(' '));
  try {
    await renameAudit('off');
    const ok = await writeAuditSafe(pool, { user: { id: 'u1', email: 'u1@example.test' }, action: 'view', documentId: DOC_ID, result: 'ok' });
    assert.equal(ok, false, 'writeAuditSafe muss false liefern, wenn der Audit schreibt nicht');
    assert.ok(calls.some((line) => line.includes('DMS-Audit-Fehler') && line.includes('dms_audit')),
      'Der Audit-Fehler muss im Log sichtbar sein');
  } finally {
    console.error = original;
    await renameAudit('on');
  }
});