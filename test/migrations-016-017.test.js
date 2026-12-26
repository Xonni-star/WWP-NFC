'use strict';

// P2-8B: Backfill offener DMS-Freigaben mit veralteter Version (Migration 017)
// und Offsite-Protokolltabelle (Migration 016) - idempotent und auditierbar.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'db', 'migrations');

test('Migration 017 schliesst veraltete offene Freigaben idempotent und schreibt Audit-Eintraege', () => {
  const sql = fs.readFileSync(path.join(dir, '017_dms_approval_stale_backfill.sql'), 'utf8');
  assert.match(sql, /UPDATE dms_approvals a/);
  assert.match(sql, /SET status = 'veraltet'/);
  assert.match(sql, /a\.status = 'offen'/);
  assert.match(sql, /d\.current_version <> a\.version_no/);
  assert.match(sql, /INSERT INTO dms_audit/);
  assert.match(sql, /'approval_stale'/);
  assert.match(sql, /RETURNING a\.id, a\.document_id, a\.version_no, d\.current_version/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS dms_approvals_open_idx/);
  // Wiederholbar: keine Loeschung/Drop-Operationen, nur bedingtes UPDATE.
  assert.doesNotMatch(sql, /DROP\s+TABLE|TRUNCATE|DELETE\s+FROM/i);
  // Keine aktuelle Freigabe schliessen: nur wenn Version abweicht.
  assert.doesNotMatch(sql, /SET status = 'veraltet'[^;]*WHERE\s*id\s*=/i);
});

test('Migration 016 legt die Offsite-Protokolltabelle idempotent an', () => {
  const sql = fs.readFileSync(path.join(dir, '016_backup_offsite.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS backup_offsite_runs/);
  assert.match(sql, /status text NOT NULL DEFAULT 'running'/);
  assert.match(sql, /object_key|sha256|error/);
  assert.doesNotMatch(sql, /DROP\s+TABLE|TRUNCATE/i);
});

test('App wendet die neuen Migrationen sortiert und wiederholbar an (016/017 vorhanden)', () => {
  const files = fs.readdirSync(dir).filter((f) => /^\d+.*\.sql$/.test(f)).sort((a, b) => a.localeCompare(b, 'de'));
  assert.ok(files.some((f) => f.startsWith('016_')), '016 fehlt');
  assert.ok(files.some((f) => f.startsWith('017_')), '017 fehlt');
  assert.ok(files.indexOf(files.find((f) => f.startsWith('016_'))) < files.indexOf(files.find((f) => f.startsWith('017_'))));
});
