'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const h = require('./wachbuch-security-helpers');

let env = null;
let ctx = null;
let seq = 0;

function loadEnv(file) {
  try {
    if (!file || !require('node:fs').existsSync(file)) return {};
    const raw = require('node:fs').readFileSync(file, 'utf8').trim();
    return Object.fromEntries(raw.split('\n').filter(Boolean).map((line) => {
      const i = line.indexOf('=');
      let v = line.slice(i + 1);
      if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) v = v.slice(1, -1);
      return [line.slice(0, i), v];
    }));
  } catch (_) { return {}; }
}

test.before(async () => {
  const envFile = loadEnv(process.env.BROWSER_TEST_ENV || '/home/xonni/.hermes/profiles/hompage/cache/scratch/browsertest-current.env');
  const baseUrl = process.env.WWP_SECURITY_OWNER_DATABASE_URL || process.env.DATABASE_URL
    || process.env.WWP_SECURITY_DATABASE_URL || envFile.DATABASE_URL;
  assert.ok(baseUrl, 'Keine Testdatenbank-URL');
  h.assertTestDatabase(baseUrl);
  let url = baseUrl;
  try { url = await h.createFreshDatabase(baseUrl); } catch (_) { url = baseUrl; }
  env = await h.startEnvironment({ ownerUrl: url, runtimeUrl: url });
  const tag = `${Date.now()}-${++seq}`;
  const siteA = `site-q-a-${tag}`;
  const siteB = `site-q-b-${tag}`;
  const deviceA = `dev-q-a-${tag}`;
  const deviceB = `dev-q-b-${tag}`;
  await env.db.query('INSERT INTO sites (id, data) VALUES ($1,$2::jsonb),($3,$4::jsonb)', [siteA, JSON.stringify({ name: 'Objekt A' }), siteB, JSON.stringify({ name: 'Objekt B' })]);
  await env.db.query(`INSERT INTO time_tracking_devices (id,name,site_id,status,created_at,updated_at) VALUES ($1,'A',$2,'active',now(),now()),($3,'B',$4,'active',now(),now())`, [deviceA, siteA, deviceB, siteB]);

  const payload = (op, dev) => ({
    operationId: op, deviceId: dev, sequenceNo: 1, payload: { operationId: op, deviceId: dev, eventType: 'check_in' }, status: 'pending'
  });
  const enc = (obj) => {
    const key = crypto.createHash('sha256').update(String(process.env.SETTINGS_SECRET || 'security-test-secret-with-more-than-32-characters-0123456789')).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
    return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), encrypted.toString('base64')].join('.');
  };
  for (const [op, dev] of [[`op-a-${tag}`, deviceA], [`op-b-${tag}`, deviceB]]) {
    const p = payload(op, dev);
    await env.db.query(`INSERT INTO time_tracking_quarantine_records
      (id,operation_id,device_id,sequence_no,original_payload_enc,payload_sha256,original_status,device_security_status,trust_status,quarantine_status,received_at)
      VALUES ($1,$2,$3,1,$4,$5,'pending','active','unreviewed','stored',now())`,
      [`q-${op}`, op, dev, enc(p), crypto.createHash('sha256').update(JSON.stringify(p.payload)).digest('hex')]);
  }

  const mk = async (prefix, role, extra = {}) => {
    const id = `qe-${prefix}-${tag}`;
    const email = `${id}@example.test`;
    await h.insertEmployeeUser(env, { id, email, name: `QE ${prefix}`, employeeId: extra.employeeId ?? null, role, siteIds: extra.siteIds || [] });
    return { id, email };
  };
  ctx = {
    siteA, siteB,
    mgmt: await mk('mgmt', 'management'),
    leadA: await mk('lead', 'site_lead', { siteIds: [siteA] }),
    employee: await mk('emp', 'employee')
  };
});

test.after(async () => {
  if (env?.stop) await env.stop();
});

test('authorized export returns scoped snapshot and writes audit; unauthorized denied; audit has no payload', async () => {
  const admin = new h.TestClient(env.baseUrl, env);
  await admin.login(ctx.mgmt.email);

  const raw = await fetch(env.baseUrl + '/api/time-tracking/quarantine/export', {
    method:'POST', headers:{'Content-Type':'application/json','X-CSRF-Token':admin.csrf,cookie:admin.cookie}, body:'{}'
  });
  const res = { status: raw.status, body: await raw.json().catch(() => ({})), headers: raw.headers };
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.match(String(res.body.exportId), /^[0-9a-f-]{36}$/);
  assert.equal(res.body.recordCount, 2);
  assert.equal(res.body.format, 'wwp-quarantine-export-encrypted-v1');
  assert.ok(Array.isArray(res.body.records));
  assert.equal(res.body.records.length, 2);
  assert.equal(res.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');
  assert.equal(res.headers.get('pragma'), 'no-cache');

  const audit = await env.db.query(`SELECT actor_id, action, detail FROM audit_log WHERE action='time_tracking_quarantine_exported' ORDER BY id DESC LIMIT 1`);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].actor_id, ctx.mgmt.id);
  assert.equal(audit.rows[0].detail.recordCount, 2);
  assert.equal(audit.rows[0].detail.exportId, res.body.exportId);
  assert.equal(JSON.stringify(audit.rows[0].detail).includes('"payload"'), false);
  assert.equal(JSON.stringify(audit.rows[0].detail).includes('"password"'), false);

  const lead = new h.TestClient(env.baseUrl, env);
  await lead.login(ctx.leadA.email);
  const leadRes = await lead.post('/api/time-tracking/quarantine/export', {});
  assert.equal(leadRes.status, 200);
  assert.equal(leadRes.body.recordCount, 1);
  assert.equal(leadRes.body.records[0].siteId, ctx.siteA);
  assert.notEqual(leadRes.body.exportId, res.body.exportId);

  const leadAudit = await env.db.query(`SELECT detail FROM audit_log WHERE action='time_tracking_quarantine_exported' AND actor_id=$1 ORDER BY id DESC LIMIT 1`, [ctx.leadA.id]);
  assert.equal(leadAudit.rows[0].detail.recordCount, 1);
  assert.deepEqual(leadAudit.rows[0].detail.siteIds, [ctx.siteA]);

  const emp = new h.TestClient(env.baseUrl, env);
  await emp.login(ctx.employee.email);
  const empRes = await emp.post('/api/time-tracking/quarantine/export', {});
  assert.equal(empRes.status, 403);
});

test('export fails closed when audit insert fails and does not return success', async () => {
  const admin = new h.TestClient(env.baseUrl, env);
  await admin.login(ctx.mgmt.email);
  const before = await env.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action='time_tracking_quarantine_exported'`);
  await env.db.query(`
    CREATE OR REPLACE FUNCTION fail_quarantine_export_audit() RETURNS trigger AS $$
    BEGIN
      IF NEW.action = 'time_tracking_quarantine_exported' THEN
        RAISE EXCEPTION 'audit insert blocked for test';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS fail_quarantine_export_audit_trigger ON audit_log;
    CREATE TRIGGER fail_quarantine_export_audit_trigger
    BEFORE INSERT ON audit_log
    FOR EACH ROW EXECUTE FUNCTION fail_quarantine_export_audit();
  `);
  try {
    const res = await admin.post('/api/time-tracking/quarantine/export', {});
    assert.notEqual(res.status, 200);
    assert.notEqual(res.body?.ok, true);
  } finally {
    await env.db.query(`DROP TRIGGER IF EXISTS fail_quarantine_export_audit_trigger ON audit_log; DROP FUNCTION IF EXISTS fail_quarantine_export_audit();`);
  }
  const after = await env.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action='time_tracking_quarantine_exported'`);
  assert.equal(after.rows[0].n, before.rows[0].n);
});
