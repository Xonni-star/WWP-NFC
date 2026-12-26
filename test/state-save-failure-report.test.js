'use strict';

// P1-4B: Fehlgeschlagene Zeilen in syncReferencedTable duerfen nicht still
// uebersprungen werden. Die Speicherung wird zurueckgerollt und der Client
// bekommt die betroffenen Datensaetze/Gruende (422) statt eines Erfolgs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { applyStatePatch } = require('../server/state');

function fakeWorld({ failEmployeeId = 'e-bad' } = {}) {
  const log = [];
  const client = {
    async query(sql, params = []) {
      log.push(String(sql).trim().split(/\s+/)[0].toUpperCase());
      const text = String(sql);
      if (/^SELECT version FROM meta/i.test(text.trim())) return { rows: [{ version: 1 }] };
      if (/^UPDATE meta SET version/i.test(text.trim())) return { rows: [{ version: 2 }], rowCount: 1 };
      if (/^INSERT INTO employees/i.test(text.trim())) {
        if (params[0] === failEmployeeId) {
          const err = new Error('insert or update on table "employees" violates foreign key constraint');
          err.code = '23503';
          throw err;
        }
        return { rows: [], rowCount: 1 };
      }
      if (/^INSERT INTO change_log/i.test(text.trim())) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  const emptyState = {
    employees: [], customers: [], sites: [], shifts: [], absences: [], requests: [], coverages: [],
    changeLog: [], changeSeen: {}, scheduleArchives: [], company: {}, users: [],
    lastDispatchAt: '', highlightsClearedAt: '', _version: 1
  };
  const pool = {
    async connect() { return client; },
    async query(sql) {
      const text = String(sql);
      const m = /SELECT (?:data )?FROM (\w+)/i.exec(text);
      if (/FROM change_seen/i.test(text)) return { rows: [] };
      if (/FROM meta/i.test(text)) return { rows: [{ version: 1, last_dispatch_at: null, highlights_cleared_at: null }] };
      if (/FROM schedule_versions/i.test(text)) return { rows: [] };
      if (/FROM users/i.test(text)) return { rows: [] };
      if (m) return { rows: [] };
      return { rows: [] };
    }
  };
  return { pool, log, emptyState };
}

test('fehlerhafte Zeile beim Speichern fuehrt zu Rollback und Fehlermeldung statt stillem Erfolg', async () => {
  const { pool, log } = fakeWorld();
  const admin = { id: 'u-admin', name: 'Admin', email: 'admin@example.test', role: 'admin' };
  const result = await applyStatePatch(pool, admin, { employees: [{ id: 'e-bad', number: '1' }, { id: 'e-gut', number: '2' }] }, 1);
  assert.ok(result.failed && result.failed.length === 1, 'Fehler muss zurueckgemeldet werden');
  assert.equal(result.failed[0].table, 'employees');
  assert.equal(result.failed[0].id, 'e-bad');
  assert.equal(result.failed[0].code, '23503');
  assert.equal(result.version, undefined, 'kein Erfolg/Version bei fehlgeschlagener Speicherung');
  assert.ok(log.includes('ROLLBACK'), 'Transaktion muss zurueckgerollt werden');
  assert.ok(!log.includes('COMMIT'), 'nichts darf committed werden');
});

test('vollstaendig gueltige Speicherung committed und meldet keine Fehler', async () => {
  const { pool, log } = fakeWorld();
  const admin = { id: 'u-admin', name: 'Admin', email: 'admin@example.test', role: 'admin' };
  const result = await applyStatePatch(pool, admin, { employees: [{ id: 'e-gut', number: '2' }] }, 1);
  assert.equal(result.failed, undefined);
  assert.equal(result.version, 2);
  assert.ok(log.includes('COMMIT'));
});

test('Route meldet result.failed ausdruecklich als 422 und keinen Erfolg', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');
  assert.match(src, /if \(result\.failed\)[\s\S]{0,220}status\(422\)/);
  assert.match(src, /keine Änderungen übernommen/);
});
