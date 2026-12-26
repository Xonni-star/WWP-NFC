'use strict';

// P2-7: Wachbuch-Anhangsintegritaet, vollstaendige Audit-Kette inkl.
// Zustandshash und abgelaufene Zuordnungen nicht erneut als aktiv.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const audit = require('../server/wachbuch/audit');
const storage = require('../server/wachbuch/storage');

const ROUTER = fs.readFileSync(path.join(__dirname, '..', 'server', 'wachbuch', 'wachbuch-router.js'), 'utf8');
const ASSIGN = fs.readFileSync(path.join(__dirname, '..', 'server', 'wachbuch', 'assignment.js'), 'utf8');

function rowFor({ id, prevHash, action, detail, at }) {
  const payload = {
    v: 1, at, actor_id: 'u1', action, entity_type: 'entry', entity_id: `e${id}`,
    result: 'ok', reason: null, detail: audit.stableStringify(detail || {}),
    before_hash: null, after_hash: null, prev_hash: prevHash
  };
  const hash = audit.sha256(JSON.stringify(payload));
  return { id, at, actor_id: 'u1', action, entity_type: 'entry', entity_id: `e${id}`, result: 'ok', reason: null, detail: detail || {}, prev_hash: prevHash, hash, before_hash: null, after_hash: null };
}

function chain(count = 3) {
  const rows = [];
  let prev = audit.EMPTY_HASH;
  for (let i = 1; i <= count; i += 1) {
    const row = rowFor({ id: i, prevHash: prev, action: 'create', detail: { n: i }, at: '2026-12-26T10:00:00.000Z' });
    rows.push(row);
    prev = row.hash;
  }
  return rows;
}

function fakePool(rows, stateHash) {
  const client = {
    async query(sql, params = []) {
      const text = String(sql);
      if (/^BEGIN/i.test(text) || /^COMMIT/i.test(text) || /^ROLLBACK/i.test(text)) return { rows: [] };
      if (/count\(\*\)::int AS n FROM wachbuch_audit/.test(text)) return { rows: [{ n: rows.length }] };
      if (/FROM wachbuch_audit_state/.test(text)) return { rows: stateHash === undefined ? [] : [{ last_hash: stateHash }] };
      if (/FROM wachbuch_audit/.test(text) && /WHERE id > \$1/.test(text)) {
        const filtered = rows.filter((r) => r.id > params[0]);
        return { rows: filtered.slice(0, params[1]) };
      }
      return { rows: [] };
    },
    release() {}
  };
  return { connect: async () => client };
}

test('vollstaendige Audit-Kette wird geprueft und ok gemeldet', async () => {
  const rows = chain(3);
  const result = await audit.verifyAudit(fakePool(rows, rows[rows.length - 1].hash));
  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.equal(result.checked, 3);
  assert.equal(result.total, 3);
  assert.equal(result.stateHashChecked, true);
  assert.equal(result.stateHashOk, true);
  assert.equal(result.errors.length, 0);
});

test('grosse Kette wird seitenweise vollstaendig geprueft (kein 5000-Deckel)', async () => {
  const rows = chain(1200);
  const result = await audit.verifyAudit(fakePool(rows, rows[rows.length - 1].hash), { batchSize: 250 });
  assert.equal(result.ok, true);
  assert.equal(result.checked, 1200);
  assert.equal(result.complete, true);
});

test('manipulierter Eintrag wird erkannt', async () => {
  const rows = chain(3);
  rows[1] = { ...rows[1], detail: { n: 99 } };
  const result = await audit.verifyAudit(fakePool(rows, rows[rows.length - 1].hash));
  assert.equal(result.ok, false);
  assert.ok(result.firstInvalid, 'erster ungueltiger Eintrag muss gemeldet werden');
  assert.equal(result.firstInvalid.id, 2);
});

test('abweichender Zustandshash in wachbuch_audit_state wird erkannt', async () => {
  const rows = chain(2);
  const result = await audit.verifyAudit(fakePool(rows, 'f'.repeat(64)));
  assert.equal(result.ok, false);
  assert.equal(result.complete, true);
  assert.equal(result.stateHashOk, false);
  assert.ok(result.errors.some((e) => /audit_state/.test(e.reason)));
});

test('fehlender Zustandshash wird erkannt', async () => {
  const rows = chain(2);
  const result = await audit.verifyAudit(fakePool(rows, undefined));
  assert.equal(result.ok, false);
  assert.equal(result.stateHashOk, false);
});

test('Teilpruefung mit limit meldet nie ein vollstaendiges ok', async () => {
  const rows = chain(5);
  const result = await audit.verifyAudit(fakePool(rows, rows[rows.length - 1].hash), { limit: 2 });
  assert.equal(result.complete, false);
  assert.equal(result.partial, true);
  assert.equal(result.ok, false);
  assert.equal(result.checked, 2);
  assert.equal(result.total, 5);
  assert.equal(result.stateHashChecked, false);
});

test('Router: Audit-Verifikation prueft ohne limit die ganze Kette; Download prueft Integritaet und protokolliert', () => {
  assert.match(ROUTER, /verifyAudit\(pool, \{ limit: req\.body\?\.limit \?\? req\.query\?\.limit \?\? null \}\)/);
  assert.match(ROUTER, /action: 'attachment_integrity_failed'/);
  assert.match(ROUTER, /code: 'attachment_integrity'/);
});

test('Wachbuch-Speicher: korrekter Anhang wird ausgeliefert, manipulierter nicht', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwp-wb-int-'));
  const previous = process.env.WACHBUKH_STORAGE_DIR;
  process.env.WACHBUKH_STORAGE_DIR = path.join(dir, 'wachbuch');
  try {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('inhalt')]);
    const meta = await storage.storeAttachment({
      buffer: png, originalName: 'beleg.png', mimeType: 'image/png',
      entityType: 'entry', entityId: 'e1', uploadedBy: 'u1'
    });
    const row = { storage_name: meta.storageName, original_name: meta.originalName, mime_type: meta.mimeType, sha256: meta.sha256 };
    const headers = {};
    let sent = null;
    const res = {
      setHeader(key, value) { headers[key] = value; },
      end(body) { sent = body; }
    };
    await storage.sendAttachment(res, row);
    assert.deepEqual(sent, png);
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');

    // Datei nachtraeglich veraendern -> darf nicht mehr ausgeliefert werden.
    const target = storage.targetPath(meta.storageName);
    fs.writeFileSync(target, Buffer.concat([png, Buffer.from('-manipuliert')]));
    let error = null;
    try {
      await storage.sendAttachment({ setHeader() {}, end() {} }, row);
    } catch (err) { error = err; }
    assert.ok(error, 'manipulierte Datei muss abgelehnt werden');
    assert.equal(error.code, 'attachment_integrity');
  } finally {
    if (previous === undefined) delete process.env.WACHBUKH_STORAGE_DIR; else process.env.WACHBUKH_STORAGE_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('abgelaufene Zuordnungen werden nicht erneut als aktiv angelegt', () => {
  assert.match(ASSIGN, /const initialStatus = to && to < berlinDate\(new Date\(\)\) \? 'expired' : 'active';/);
  assert.match(ASSIGN, /VALUES \(\$1,\$2,\$3,\$4,\$5,\$6,\$7,\$8,\$9,\$10\)`,\s*\n\s*\[id, employeeId, siteId, source, from, to, initialStatus/);
});
