'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('device security migration adds key metadata, approval state and expiring challenges additively', () => {
  const migrationPath = path.join(__dirname, '..', 'db', 'migrations', '007_device_identity_security.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.doesNotMatch(sql, /\b(DROP TABLE|DROP COLUMN|TRUNCATE|DELETE\s+FROM)\b/i);
  for (const column of ['public_key_pem', 'security_status', 'legacy_auth_allowed', 'android_id', 'manufacturer', 'model', 'android_version', 'security_patch', 'attestation_status', 'last_authenticated_at', 'key_security_level']) {
    assert.match(sql, new RegExp(`ADD COLUMN IF NOT EXISTS ${column}\\b`, 'i'));
  }
  assert.match(sql, /legacy_auth_allowed = \(public_key_pem IS NULL\)/i);
  assert.match(sql, /WHEN status = 'active' THEN 'active'/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS time_tracking_device_auth_challenges/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS time_tracking_device_auth_challenges_expiry_idx/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS time_tracking_tag_challenges_expiry_idx/i);
  assert.match(sql, /expires_at/i);
  assert.match(sql, /consumed_at/i);
  assert.match(sql, /site_id DROP NOT NULL/i);
});
