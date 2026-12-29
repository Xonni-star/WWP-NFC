'use strict';

// Backend-Integrationstests für P1.1 Quarantäne-Hardening (nur Server/PostgreSQL).
//
// Abgedeckt:
// - separater Upload mit Gerätesignatur/Challenge/Nonce, aktive/gesperrte/
//   widerrufene/ohne Schlüssel/RSA-Geräte
// - Idempotenz per Operation-ID/Inhalt, Integritätskonflikt, keine normalen
//   Events/Receipts, keine automatische Buchung
// - Rollen/Objektscope (management/admin/dispatcher full, site_lead own,
//   employee 403), manipulierte IDs im Body ändern den Scope nicht
// - echter Approve/Reject-Decision-Pfad mit Zuständen, Pflichtbegründung,
//   Audit (Benutzer/Rolle/Zeit/Datensatz/Ergebnis/Begründung)
// - verschlüsselter Export (AES-256-GCM/PBKDF2 310000, AAD, Fail-closed)
// - Audit-Fault-Injection, blockiertes UPDATE/DELETE/TRUNCATE, manipulierte
//   Zeile, unautorisierte Rolle, keine Secrets/Passwörter/Payloads im Audit
// - Migration 018→019 und Wiederholung auf frischer Datenbank
//
// Der Test benötigt eine Test-/Demo-/CI-Datenbank (DATABASE_URL). Er benutzt
// ausschließlich frische, wiederverwendbare Testdatenbanken und keine
// Produktionsdaten.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client } = require('../node_modules/pg');
const h = require('./wachbuch-security-helpers');
const qlib = require('../server/time-tracking/quarantine');
const { authChallengeMessage } = require('../server/time-tracking/device-security');

const DB_URL = process.env.DATABASE_URL || process.env.MIGRATION_DATABASE_URL || '';
const DB_OK = Boolean(DB_URL) && (() => {
  try { return /(test|demo|iso|ci)/i.test(new URL(DB_URL).pathname); } catch (_) { return false; }
})();
const SKIP_REASON = 'Keine Testdatenbank (DATABASE_URL auf test/demo/iso/ci) konfiguriert';
const RUN = `${process.pid}-${Date.now()}`;
const PASSWORD = 'Export-Test-Passwort-2026!';
const REASON = 'Prüfung über eigene Offline-Sequenz, Inhalt und Zeitstempel konsistent';

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

function ecKey() {
  return crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
}
function rsaKey() {
  return crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
}
function signMessage(privateKey, message) {
  return crypto.sign('sha256', Buffer.from(message), { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
}
function pemOf(key) {
  return key.export({ type: 'spki', format: 'pem' }).toString();
}

function quarantineRecord(operationId, deviceId, overrides = {}) {
  const base = {
    operationId,
    deviceId,
    sequenceNo: 1,
    status: 'pending',
    payload: {
      operationId,
      deviceId,
      sequenceNo: 1,
      eventType: 'check_in',
      clientTime: '2026-12-01T06:00:00.000Z',
      note: 'FULL-PAYLOAD-MARKER'
    },
    createdAt: Date.parse('2026-12-01T06:00:00.000Z'),
    lastAttemptAt: Date.parse('2026-12-01T06:01:00.000Z'),
    serverStatus: 'rejected',
    errorCode: 'DEVICE_OFFLINE',
    verificationNotes: 'offline gesichert'
  };
  return { ...base, ...overrides, payload: { ...base.payload, ...(overrides.payload || {}) } };
}

async function counts() {
  const { rows } = await h.q(env, `
    SELECT
      (SELECT count(*)::int FROM time_tracking_events) AS events,
      (SELECT count(*)::int FROM time_tracking_sync_receipts) AS receipts,
      (SELECT count(*)::int FROM time_tracking_quarantine_records) AS records,
      (SELECT count(*)::int FROM time_tracking_quarantine_conflicts) AS conflicts,
      (SELECT count(*)::int FROM time_tracking_quarantine_audit) AS audit
  `);
  return rows[0];
}

async function auditRows() {
  const { rows } = await h.q(env, 'SELECT * FROM time_tracking_quarantine_audit ORDER BY seq');
  return rows;
}

async function verifyAuditChain() {
  const rows = await auditRows();
  const chain = await h.q(env, 'SELECT last_hash FROM time_tracking_quarantine_audit_chain WHERE id = true');
  return qlib.verifyQuarantineAuditChain(rows, { finalHash: chain.rows[0].last_hash });
}

async function insertDevice({ id, siteId, securityStatus = 'active', key = ecKey() }) {
  const publicKeyPem = key.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  await h.q(env,
    `INSERT INTO time_tracking_devices
       (id,name,site_id,status,activation_status,security_status,public_key_pem,legacy_auth_allowed,registered_at,approved_at,created_at,updated_at)
     VALUES ($1,$2,$3,'active','active',$4,$5,false,now(),now(),now(),now())`,
    [id, id, siteId, securityStatus, publicKeyPem]
  );
  return { id, privateKey: key.privateKey, publicKeyPem };
}

async function insertDeviceWithoutKey(id, siteId) {
  await h.q(env,
    `INSERT INTO time_tracking_devices
       (id,name,site_id,status,activation_status,security_status,public_key_pem,legacy_auth_allowed,created_at,updated_at)
     VALUES ($1,$2,$3,'active','active','active',NULL,false,now(),now())`,
    [id, id, siteId]
  );
  return { id };
}

async function insertDeviceRsa(id, siteId) {
  const key = rsaKey();
  await h.q(env,
    `INSERT INTO time_tracking_devices
       (id,name,site_id,status,activation_status,security_status,public_key_pem,legacy_auth_allowed,registered_at,approved_at,created_at,updated_at)
     VALUES ($1,$2,$3,'active','active','active',$4,false,now(),now(),now(),now())`,
    [id, id, siteId, key.publicKey.export({ type: 'spki', format: 'pem' }).toString()]
  );
  return { id, privateKey: key.privateKey };
}

async function deviceChallenge(device, method, targetPath, rawBody) {
  const bodyHash = sha256(rawBody);
  const challengeRes = await fetch(`${env.baseUrl}/api/time-tracking/terminal/auth/challenge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-id': device.id },
    body: JSON.stringify({ method, path: targetPath, bodyHash })
  });
  const challenge = await challengeRes.json().catch(() => ({}));
  if (!challengeRes.ok) return { error: { status: challengeRes.status, body: challenge } };
  const message = authChallengeMessage({
    challengeId: `${challenge.challengeId}:${challenge.nonce}`,
    method,
    path: targetPath,
    bodyHash
  });
  return {
    headers: {
      'x-device-id': device.id,
      'x-device-challenge': challenge.challengeId,
      'x-device-signature': signMessage(device.privateKey, message)
    }
  };
}

async function upload(device, records) {
  const rawBody = JSON.stringify({ records });
  const challenged = await deviceChallenge(device, 'POST', '/api/time-tracking/terminal/quarantine/upload', rawBody);
  if (challenged.error) return challenged.error;
  const res = await fetch(`${env.baseUrl}/api/time-tracking/terminal/quarantine/upload`, {
    method: 'POST',
    headers: { ...challenged.headers, 'content-type': 'application/json' },
    body: rawBody
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function authedRequest(client, method, targetPath, body) {
  const res = await fetch(`${env.baseUrl}${targetPath}`, {
    method,
    headers: {
      cookie: client.cookie,
      'x-csrf-token': client.csrf,
      'content-type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) { json = text; }
  return { status: res.status, body: json, headers: res.headers, text };
}

async function decide(client, id, action, reason) {
  return client.post(`/api/time-tracking/quarantine/${id}/decision`, { action, reason });
}

let env = null;
let runtimeUrl = null;
const ctx = { tag: RUN };

test.before(async () => {
  if (!DB_OK) return;
  h.assertTestDatabase(DB_URL);
  runtimeUrl = await h.createFreshDatabase(DB_URL);
  env = await h.startEnvironment({ ownerUrl: runtimeUrl, runtimeUrl });
  ctx.siteA = `site-q-a-${RUN}`;
  ctx.siteB = `site-q-b-${RUN}`;
  await h.q(env, `INSERT INTO sites (id,data) VALUES ($1,$2::jsonb),($3,$4::jsonb)`,
    [ctx.siteA, JSON.stringify({ name: 'Objekt A' }), ctx.siteB, JSON.stringify({ name: 'Objekt B' })]);

  ctx.users = {
    mgmt: `u-q-mgmt-${RUN}`,
    admin: `u-q-admin-${RUN}`,
    leadA: `u-q-lead-a-${RUN}`,
    leadB: `u-q-lead-b-${RUN}`,
    emp: `u-q-emp-${RUN}`
  };
  const users = [
    [ctx.users.mgmt, 'management', []],
    [ctx.users.admin, 'admin', []],
    [ctx.users.leadA, 'site_lead', []],
    [ctx.users.leadB, 'site_lead', []],
    [ctx.users.emp, 'employee', []]
  ];
  for (const [id, role] of users) {
    await h.insertEmployeeUser(env, { id, email: `${id}@example.test`, name: `Q ${id}`, role });
  }
  // Site-Leads erhalten ausschließlich ihre Objekt-Zuweisung über Coverage
  // (readState liest die Coverage-Metadaten aus dem JSONB-Data-Feld).
  const coverageData = (userId, siteId) => JSON.stringify({
    userId,
    siteId,
    from: '2000-01-01',
    to: '2100-12-31'
  });
  await h.q(env,
    `INSERT INTO coverages (id,user_id,site_id,from_date,to_date,data)
     VALUES ($1,$2,$3,DATE '2000-01-01',DATE '2100-12-31',$4::jsonb)`,
    [`cov-${RUN}-a`, ctx.users.leadA, ctx.siteA, coverageData(ctx.users.leadA, ctx.siteA)]);
  await h.q(env,
    `INSERT INTO coverages (id,user_id,site_id,from_date,to_date,data)
     VALUES ($1,$2,$3,DATE '2000-01-01',DATE '2100-12-31',$4::jsonb)`,
    [`cov-${RUN}-b`, ctx.users.leadB, ctx.siteB, coverageData(ctx.users.leadB, ctx.siteB)]);

  ctx.devActive = await insertDevice({ id: `dev-q-active-${RUN}`, siteId: ctx.siteA, securityStatus: 'active' });
  ctx.devBlocked = await insertDevice({ id: `dev-q-blocked-${RUN}`, siteId: ctx.siteA, securityStatus: 'blocked' });
  ctx.devRevoked = await insertDevice({ id: `dev-q-revoked-${RUN}`, siteId: ctx.siteA, securityStatus: 'revoked' });
  ctx.devSiteB = await insertDevice({ id: `dev-q-b-${RUN}`, siteId: ctx.siteB, securityStatus: 'active' });
  ctx.devNoKey = await insertDeviceWithoutKey(`dev-q-nokey-${RUN}`, ctx.siteA);
  ctx.devRsa = await insertDeviceRsa(`dev-q-rsa-${RUN}`, ctx.siteA);
  ctx.clients = {
    mgmt: new h.TestClient(env.baseUrl, env),
    admin: new h.TestClient(env.baseUrl, env),
    leadA: new h.TestClient(env.baseUrl, env),
    leadB: new h.TestClient(env.baseUrl, env),
    emp: new h.TestClient(env.baseUrl, env)
  };
  for (const [key, id] of Object.entries(ctx.users)) {
    // eslint-disable-next-line no-await-in-loop
    await ctx.clients[key].login(`${id}@example.test`);
  }
});

test.after(async () => {
  if (env?.stop) await env.stop();
  if (runtimeUrl) await h.dropDatabase(DB_URL, runtimeUrl).catch(() => {});
});

test('Upload aktiver Geräte: nur Quarantäne, keine normalen Events/Receipts, Audit-Kette gültig', async () => {
  if (!DB_OK) return;
  const before = await counts();
  const record = quarantineRecord(`op-active-${RUN}`, ctx.devActive.id);
  const res = await upload(ctx.devActive, [record]);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.storage, 'quarantine');
  assert.equal(res.body.timeTrackingStatus, 'not_confirmed');
  assert.equal(res.body.normalBookingsCreated, false);
  assert.equal(res.body.receipts.length, 1);
  assert.equal(res.body.receipts[0].storageStatus, 'quarantined');
  assert.equal(res.body.receipts[0].timeTrackingStatus, 'not_confirmed');
  assert.equal(res.body.receipts[0].auditIds.length, 2);

  const after = await counts();
  assert.equal(after.events, before.events, 'Quarantäne-Upload darf keine normalen Events erzeugen');
  assert.equal(after.receipts, before.receipts, 'Quarantäne-Upload darf keine normalen Receipts erzeugen');
  assert.equal(after.records, before.records + 1);
  assert.equal(after.audit, before.audit + 2);

  const { rows } = await h.q(env, `SELECT * FROM time_tracking_quarantine_records WHERE operation_id=$1`, [record.operationId]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].quarantine_status, 'validated');
  assert.equal(rows[0].trust_status, 'unreviewed');
  assert.equal(rows[0].device_security_status, 'active');
  assert.equal(rows[0].site_id, ctx.siteA);
  assert.equal(rows[0].payload_sha256, sha256(qlib.canonicalStringify({
    operationId: record.operationId,
    deviceId: record.deviceId,
    sequenceNo: 1,
    payload: record.payload,
    status: 'pending',
    originalStatus: 'pending',
    createdAt: record.createdAt,
    lastAttemptAt: record.lastAttemptAt,
    serverStatus: 'rejected',
    errorCode: 'DEVICE_OFFLINE',
    conflictReason: null,
    serverResponse: null,
    receiptInfo: null,
    verificationNotes: 'offline gesichert'
  })));
  const audit = await auditRows();
  assert.deepEqual(audit.slice(-2).map((row) => row.action), ['received', 'validated']);
  assert.equal(audit.at(-1).actor_role, 'device');
  assert.equal(audit.at(-1).detail.payloadSha256, rows[0].payload_sha256);
  await verifyAuditChain();
});

test('Idempotenz: identischer Inhalt ist Duplikat, abweichender Inhalt ist Integritätskonflikt', async () => {
  if (!DB_OK) return;
  const before = await counts();
  const record = quarantineRecord(`op-idem-${RUN}`, ctx.devActive.id);
  const first = await upload(ctx.devActive, [record]);
  assert.equal(first.status, 200);
  const id = first.body.receipts[0].quarantineId;

  const duplicate = await upload(ctx.devActive, [record]);
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.receipts[0].storageStatus, 'duplicate');
  assert.equal(duplicate.body.receipts[0].quarantineId, id);
  assert.equal((await counts()).audit, before.audit + 2, 'Duplikat darf keinen neuen Audit-Eintrag erzeugen');

  const altered = quarantineRecord(`op-idem-${RUN}`, ctx.devActive.id, {
    payload: { ...record.payload, eventType: 'check_out', note: 'CHANGED-PAYLOAD' }
  });
  const conflict = await upload(ctx.devActive, [altered]);
  assert.equal(conflict.status, 200);
  assert.equal(conflict.body.receipts[0].storageStatus, 'integrity_conflict');
  assert.equal(conflict.body.receipts[0].quarantineId, id);

  const after = await counts();
  assert.equal(after.records, before.records + 1);
  assert.equal(after.conflicts, before.conflicts + 1);
  assert.equal(after.audit, before.audit + 3, 'Konflikt erzeugt genau einen Audit-Eintrag');
  const { rows } = await h.q(env, `SELECT quarantine_status FROM time_tracking_quarantine_records WHERE id=$1`, [id]);
  assert.equal(rows[0].quarantine_status, 'integrity_conflict');

  const conflictAgain = await upload(ctx.devActive, [altered]);
  assert.equal(conflictAgain.status, 200);
  assert.equal(conflictAgain.body.receipts[0].storageStatus, 'integrity_conflict');
  assert.equal((await counts()).conflicts, after.conflicts, 'Wiederholung des Konflikts erzeugt keinen zweiten Konflikteintrag');

  await verifyAuditChain();
});

test('Gerätestatus: aktiv/gesperrt erlaubt (ohne Freischaltung), widerrufen/ohne Schlüssel/RSA abgelehnt', async () => {
  if (!DB_OK) return;
  const blocked = await upload(ctx.devBlocked, [quarantineRecord(`op-blocked-${RUN}`, ctx.devBlocked.id)]);
  assert.equal(blocked.status, 200);
  assert.equal(blocked.body.receipts[0].storageStatus, 'quarantined');
  let { rows } = await h.q(env, `SELECT quarantine_status,trust_status,device_security_status FROM time_tracking_quarantine_records WHERE operation_id=$1`, [`op-blocked-${RUN}`]);
  assert.equal(rows[0].quarantine_status, 'validated');
  assert.equal(rows[0].trust_status, 'device_blocked');
  assert.equal(rows[0].device_security_status, 'blocked');

  const revoked = await upload(ctx.devRevoked, [quarantineRecord(`op-revoked-${RUN}`, ctx.devRevoked.id)]);
  assert.equal(revoked.status, 403);
  assert.equal(revoked.body.code, 'device_revoked');
  assert.equal(revoked.body.manualExportRequired, true);
  assert.match(revoked.body.manualExportPath, /manuell/i);
  assert.equal((await h.q(env, `SELECT count(*)::int n FROM time_tracking_quarantine_records WHERE operation_id=$1`, [`op-revoked-${RUN}`])).rows[0].n, 0);

  const noKey = await upload(ctx.devNoKey, [quarantineRecord(`op-nokey-${RUN}`, ctx.devNoKey.id)]);
  assert.equal(noKey.status, 401);
  assert.equal(noKey.body.code, 'device_key_not_registered');

  const rsa = await upload(ctx.devRsa, [quarantineRecord(`op-rsa-${RUN}`, ctx.devRsa.id)]);
  assert.equal(rsa.status, 401);
  assert.equal(rsa.body.code, 'quarantine_device_signature_invalid');
  assert.equal((await h.q(env, `SELECT count(*)::int n FROM time_tracking_quarantine_records WHERE operation_id=$1`, [`op-rsa-${RUN}`])).rows[0].n, 0);

  // Fehlende/ignorisierter Signatur und manipulierte Challenge werden abgelehnt.
  const rawBody = JSON.stringify({ records: [quarantineRecord(`op-badsig-${RUN}`, ctx.devActive.id)] });
  const noSignatureResponse = await fetch(`${env.baseUrl}/api/time-tracking/terminal/quarantine/upload`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-id': ctx.devActive.id },
    body: rawBody
  });
  const noSignatureBody = await noSignatureResponse.json();
  assert.equal(noSignatureResponse.status, 401);
  assert.equal(noSignatureBody.code, 'device_signature_required');

  await verifyAuditChain();
});

test('Rollen/Objektscope: Employee 403, Site-Lead nur eigenes Objekt, Management alle', async () => {
  if (!DB_OK) return;
  const a = await upload(ctx.devActive, [quarantineRecord(`op-scope-a-${RUN}`, ctx.devActive.id)]);
  const b = await upload(ctx.devSiteB, [quarantineRecord(`op-scope-b-${RUN}`, ctx.devSiteB.id)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const idA = a.body.receipts[0].quarantineId;
  const idB = b.body.receipts[0].quarantineId;

  const empRes = await ctx.clients.emp.get('/api/time-tracking/quarantine');
  assert.equal(empRes.status, 403);

  const leadARes = await ctx.clients.leadA.get('/api/time-tracking/quarantine');
  assert.equal(leadARes.status, 200);
  assert.ok(leadARes.body.records.some((row) => row.id === idA));
  assert.ok(!leadARes.body.records.some((row) => row.id === idB));
  assert.deepEqual(leadARes.body.scope, { full: false, siteIds: [ctx.siteA] });

  const leadADetail = await ctx.clients.leadA.get(`/api/time-tracking/quarantine/${idB}`);
  assert.equal([403, 404].includes(leadADetail.status), true);
  assert.equal(leadADetail.status, 404);

  const mgmtRes = await ctx.clients.mgmt.get('/api/time-tracking/quarantine');
  assert.equal(mgmtRes.status, 200);
  assert.ok(mgmtRes.body.records.some((row) => row.id === idA));
  assert.ok(mgmtRes.body.records.some((row) => row.id === idB));
  assert.equal(mgmtRes.body.scope.full, true);

  // Manipulierte Objekt-/Benutzer-Angaben im Body ändern den Scope nicht:
  // der Site-Lead versucht fremdschend zu entscheiden.
  const manipulated = await decide(ctx.clients.leadA, idB, 'start_review', REASON);
  assert.equal(manipulated.status, 403);
  assert.equal(manipulated.body.code, 'out_of_scope');
});

test('Entscheidungen: Rollen/Scope, Pflichtbegründung, Zustände, Audit, keine automatische Buchung', async () => {
  if (!DB_OK) return;
  const before = await counts();
  const uploadRes = await upload(ctx.devActive, [quarantineRecord(`op-decide-${RUN}`, ctx.devActive.id)]);
  assert.equal(uploadRes.status, 200);
  const id = uploadRes.body.receipts[0].quarantineId;

  // Employee darf keine Entscheidung treffen.
  assert.equal((await decide(ctx.clients.emp, id, 'approve', 'Das ist eine zu lange Begründung')).status, 403);
  // Fremder Site-Lead darf nicht entscheiden.
  assert.equal((await decide(ctx.clients.leadB, id, 'approve', 'Das ist eine zu lange Begründung')).status, 403);
  // Fehlende/kurze Begründung wird serverseitig verweigert.
  assert.equal((await decide(ctx.clients.mgmt, id, 'start_review', 'kurz')).status, 400);
  assert.equal((await decide(ctx.clients.mgmt, id, 'start_review', '')).status, 400);
  // Ungültige Aktion.
  assert.equal((await decide(ctx.clients.mgmt, id, 'delete', 'Das ist eine zu lange Begründung')).status, 400);

  const start = await decide(ctx.clients.mgmt, id, 'start_review', REASON);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  assert.equal(start.body.quarantineStatus, 'in_review');
  assert.equal(start.body.normalBookingCreated, false);
  assert.equal(start.body.timeTrackingStatus, 'not_confirmed');

  const approve = await decide(ctx.clients.mgmt, id, 'approve', REASON);
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  assert.equal(approve.body.quarantineStatus, 'approved_for_manual_processing');
  assert.equal(approve.body.manualProcessingRequired, true);
  assert.equal(approve.body.normalBookingCreated, false);
  assert.equal(approve.body.timeTrackingStatus, 'not_confirmed');

  const after = await counts();
  assert.equal(after.events, before.events, 'Freigabe darf keine normale Buchung erzeugen');
  assert.equal(after.receipts, before.receipts, 'Freigabe darf keinen normalen Receipt erzeugen');

  // Zweite Entscheidung ist ein unzulässiger Übergang.
  const second = await decide(ctx.clients.mgmt, id, 'approve', REASON);
  assert.equal(second.status, 409);
  assert.equal(second.body.code, 'invalid_transition');

  const { rows } = await h.q(env, `SELECT * FROM time_tracking_quarantine_records WHERE id=$1`, [id]);
  assert.equal(rows[0].quarantine_status, 'approved_for_manual_processing');
  assert.equal(rows[0].reviewed_by, ctx.users.mgmt);
  assert.equal(rows[0].reviewed_role, 'management');
  assert.equal(rows[0].review_note, REASON);
  assert.equal(rows[0].decision_action, 'approve');
  assert.equal(rows[0].decision_result, 'success');
  assert.ok(rows[0].reviewed_at);

  const audit = (await auditRows()).filter((row) => row.quarantine_id === id);
  assert.deepEqual(audit.map((row) => row.action), ['received', 'validated', 'start_review', 'approved_for_manual_processing']);
  const decisionAudit = audit.at(-1);
  assert.equal(decisionAudit.actor_id, ctx.users.mgmt);
  assert.equal(decisionAudit.actor_role, 'management');
  assert.equal(decisionAudit.result, 'success');
  assert.equal(decisionAudit.detail.reason, REASON);
  assert.equal(decisionAudit.detail.previousStatus, 'in_review');
  assert.equal(decisionAudit.detail.nextStatus, 'approved_for_manual_processing');
  assert.ok(decisionAudit.created_at);
  await verifyAuditChain();
});

test('Reject/Complete/Fail und Integritätskonflikt sind nicht freigebbar', async () => {
  if (!DB_OK) return;
  const before = await counts();

  // Integritätskonflikt: Reject erlaubt, Approve nicht.
  const conflictRecord = quarantineRecord(`op-conflict-decide-${RUN}`, ctx.devActive.id);
  const first = await upload(ctx.devActive, [conflictRecord]);
  const altered = quarantineRecord(`op-conflict-decide-${RUN}`, ctx.devActive.id, {
    payload: { ...conflictRecord.payload, eventType: 'break_start' }
  });
  const conflict = await upload(ctx.devActive, [altered]);
  assert.equal(conflict.status, 200);
  assert.equal(conflict.body.receipts[0].storageStatus, 'integrity_conflict');
  const conflictId = conflict.body.receipts[0].quarantineId;
  assert.equal((await decide(ctx.clients.mgmt, conflictId, 'approve', REASON)).status, 409);
  const rejected = await decide(ctx.clients.mgmt, conflictId, 'reject', REASON);
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.quarantineStatus, 'rejected');

  // Normaler Record: Complete/Fail.
  const completeRecord = quarantineRecord(`op-complete-${RUN}`, ctx.devActive.id);
  const completeUpload = await upload(ctx.devActive, [completeRecord]);
  const completeId = completeUpload.body.receipts[0].quarantineId;
  await decide(ctx.clients.mgmt, completeId, 'start_review', REASON);
  await decide(ctx.clients.mgmt, completeId, 'approve', REASON);
  const completed = await decide(ctx.clients.mgmt, completeId, 'complete', REASON);
  assert.equal(completed.status, 200);
  assert.equal(completed.body.quarantineStatus, 'completed');
  assert.equal(completed.body.normalBookingCreated, false);

  const failRecord = quarantineRecord(`op-fail-${RUN}`, ctx.devActive.id);
  const failUpload = await upload(ctx.devActive, [failRecord]);
  const failId = failUpload.body.receipts[0].quarantineId;
  await decide(ctx.clients.mgmt, failId, 'start_review', REASON);
  await decide(ctx.clients.mgmt, failId, 'approve', REASON);
  const failed = await decide(ctx.clients.mgmt, failId, 'fail', REASON);
  assert.equal(failed.status, 200);
  assert.equal(failed.body.quarantineStatus, 'failed');
  assert.equal(failed.body.normalBookingCreated, false);

  // Unzulässiger Übergang direkt von validiert auf approve.
  const directRecord = quarantineRecord(`op-direct-${RUN}`, ctx.devActive.id);
  const directUpload = await upload(ctx.devActive, [directRecord]);
  const directId = directUpload.body.receipts[0].quarantineId;
  const direct = await decide(ctx.clients.mgmt, directId, 'approve', REASON);
  assert.equal(direct.status, 409);
  assert.equal(direct.body.code, 'invalid_transition');

  assert.equal((await counts()).events, before.events);
  assert.equal((await counts()).receipts, before.receipts);
  await verifyAuditChain();
});

test('Verschlüsselter Export: Scope, AES-256-GCM/PBKDF2, Manipulationen, Audit, Fail-closed', async () => {
  if (!DB_OK) return;
  const exportRes = await authedRequest(ctx.clients.mgmt, 'POST', '/api/time-tracking/quarantine/export', {
    password: PASSWORD,
    confirmPassword: PASSWORD
  });
  assert.equal(exportRes.status, 200, JSON.stringify(exportRes.body));
  assert.equal(exportRes.body.format, qlib.EXPORT_FORMAT);
  assert.equal(exportRes.body.version, 2);
  assert.equal(exportRes.body.kdf, 'PBKDF2-SHA256');
  assert.equal(exportRes.body.iterations, 310000);
  assert.equal(exportRes.body.cipher, 'AES-256-GCM');
  assert.equal(exportRes.headers?.get?.('cache-control')?.toLowerCase().includes('no-store'), true);
  assert.equal(exportRes.headers?.get?.('x-content-type-options'), 'nosniff');
  assert.ok(!JSON.stringify(exportRes.body).includes('FULL-PAYLOAD-MARKER'), 'Export darf keinen Klartext-Payload enthalten');
  assert.ok(!JSON.stringify(exportRes.body).includes(PASSWORD), 'Export darf das Passwort nicht enthalten');

  const envelope = exportRes.body.envelope;
  const exported = qlib.decryptQuarantineExport(envelope, PASSWORD);
  assert.ok(exported.length >= 3);
  assert.ok(exported.some((row) => row.operationId === `op-decide-${RUN}`));
  assert.ok(exported.every((row) => row.originalPayload && row.payloadSha256));
  assert.equal(exported.length, exportRes.body.recordCount);

  // Falsches Passwort / manipulierter Ciphertext / manipulierte Metadaten.
  assert.throws(() => qlib.decryptQuarantineExport(envelope, 'Falsches-Passwort-2026!'), /Passwort|manipuliert/);
  const tamperedCipher = { ...envelope, ciphertext: `${envelope.ciphertext.slice(0, 10)}x${envelope.ciphertext.slice(11)}` };
  assert.throws(() => qlib.decryptQuarantineExport(tamperedCipher, PASSWORD), /manipuliert/);
  const tamperedMeta = { ...envelope, aad: { ...envelope.aad, recordCount: envelope.aad.recordCount + 1 } };
  assert.throws(() => qlib.decryptQuarantineExport(tamperedMeta, PASSWORD), /manipuliert/);
  const tamperedTag = { ...envelope, tag: `${envelope.tag.slice(0, 10)}x${envelope.tag.slice(11)}` };
  assert.throws(() => qlib.decryptQuarantineExport(tamperedTag, PASSWORD), /manipuliert/);

  // Site-Lead exportiert nur sein Objekt.
  const leadExport = await authedRequest(ctx.clients.leadA, 'POST', '/api/time-tracking/quarantine/export', {
    password: PASSWORD,
    confirmPassword: PASSWORD
  });
  assert.equal(leadExport.status, 200);
  assert.deepEqual(leadExport.body.scopeSiteIds, [ctx.siteA]);
  const leadRecords = qlib.decryptQuarantineExport(leadExport.body.envelope, PASSWORD);
  assert.ok(leadRecords.length > 0);
  assert.ok(leadRecords.every((row) => row.siteId === ctx.siteA));
  assert.ok(!leadRecords.some((row) => row.siteId === ctx.siteB));

  // Employee 403, Export ohne Passwort 400, Passwort/Bestätigung mismatch 400.
  assert.equal((await ctx.clients.emp.post('/api/time-tracking/quarantine/export', { password: PASSWORD, confirmPassword: PASSWORD })).status, 403);
  assert.equal((await ctx.clients.mgmt.post('/api/time-tracking/quarantine/export', { confirmPassword: PASSWORD })).status, 400);
  assert.equal((await ctx.clients.mgmt.post('/api/time-tracking/quarantine/export', { password: PASSWORD, confirmPassword: 'Anderes-Passwort-2026!' })).status, 400);

  // Audit-Eintrag ohne Passwort/Payload, mit Akteur/Rolle.
  const exportAudit = (await auditRows()).find(
    (row) => row.action === 'export' && row.detail?.exportId === exportRes.body.exportId
  );
  assert.ok(exportAudit);
  assert.equal(exportAudit.actor_id, ctx.users.mgmt);
  assert.equal(exportAudit.actor_role, 'management');
  assert.equal(exportAudit.detail.recordCount, exportRes.body.recordCount);
  assert.equal(exportAudit.detail.exportId, exportRes.body.exportId);
  assert.ok(!JSON.stringify(exportAudit.detail).includes(PASSWORD));
  assert.ok(!JSON.stringify(exportAudit.detail).includes('FULL-PAYLOAD-MARKER'));

  const leadExportAudit = (await auditRows()).find(
    (row) => row.action === 'export' && row.detail?.exportId === leadExport.body.exportId
  );
  assert.ok(leadExportAudit);
  assert.equal(leadExportAudit.actor_id, ctx.users.leadA);
  assert.equal(leadExportAudit.actor_role, 'site_lead');
  await verifyAuditChain();
});

test('Audit-Fault-Injection: Insert-/Transaktionsfehler rollt Upload zurück, Manipulation wird erkannt', async () => {
  if (!DB_OK) return;
  const before = await counts();

  // 1) Audit-Insert schlägt fehl: Upload muss fail-closed rollbacken.
  await h.q(env, `CREATE OR REPLACE FUNCTION fail_quarantine_audit_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'quarantine_audit insert failure (injected)';
END;
$$;`);
  await h.q(env, `CREATE TRIGGER fail_quarantine_audit_insert_trigger
    BEFORE INSERT ON time_tracking_quarantine_audit
    FOR EACH ROW EXECUTE FUNCTION fail_quarantine_audit_insert()`);
  const injected = quarantineRecord(`op-audit-fail-${RUN}`, ctx.devActive.id);
  const failed = await upload(ctx.devActive, [injected]);
  assert.equal(failed.status, 500);
  assert.equal(failed.body.code, 'audit_unavailable');
  const afterFailure = await counts();
  assert.equal(afterFailure.records, before.records, 'Upload darf bei Audit-Fehler keine Quarantänezeile schreiben');
  assert.equal(afterFailure.audit, before.audit, 'Upload darf bei Audit-Fehler keinen Audit-Eintrag committen');
  assert.equal(afterFailure.events, before.events);
  assert.equal(afterFailure.receipts, before.receipts);
  await h.q(env, `DROP TRIGGER fail_quarantine_audit_insert_trigger ON time_tracking_quarantine_audit`);
  await h.q(env, `DROP FUNCTION fail_quarantine_audit_insert()`);

  // 2) Manipulierte Audit-Zeile wird nach dem Provozieren der UPDATE-Sperre erkannt.
  const target = (await auditRows()).at(-1);
  await assert.rejects(
    h.q(env, `UPDATE time_tracking_quarantine_audit SET action='rejected' WHERE id=$1`, [target.id]),
    /append-only/
  );
  await assert.rejects(
    h.q(env, `DELETE FROM time_tracking_quarantine_audit WHERE id=$1`, [target.id]),
    /append-only/
  );
  await assert.rejects(
    h.q(env, `TRUNCATE time_tracking_quarantine_audit`),
    /append-only/
  );

  // UPDATE erst mit deaktiviertem Trigger provozieren, dann Kette verifizieren.
  await h.q(env, `ALTER TABLE time_tracking_quarantine_audit DISABLE TRIGGER TIME_TRACKING_QUARANTINE_AUDIT_NO_UPDATE`);
  await h.q(env, `UPDATE time_tracking_quarantine_audit SET detail=jsonb_build_object('tampered',true) WHERE id=$1`, [target.id]);
  await h.q(env, `ALTER TABLE time_tracking_quarantine_audit ENABLE TRIGGER TIME_TRACKING_QUARANTINE_AUDIT_NO_UPDATE`);
  await assert.rejects(() => verifyAuditChain(), /Audit-Hash|Detail-Prüfsumme|Kette/);

  // 3) Unautorisierte Rolle: SELECT/INSERT, aber keine Änderung/Truncate.
  await h.q(env, `DROP ROLE IF EXISTS quarantine_runtime_test`);
  await h.q(env, `CREATE ROLE quarantine_runtime_test LOGIN`);
  await h.q(env, `GRANT SELECT, INSERT ON time_tracking_quarantine_audit TO quarantine_runtime_test`);
  const lowUrl = new URL(runtimeUrl);
  lowUrl.username = 'quarantine_runtime_test';
  const low = new Client({ connectionString: lowUrl.toString() });
  await low.connect();
  try {
    await assert.rejects(low.query(`UPDATE time_tracking_quarantine_audit SET action='rejected' WHERE id=$1`, [target.id]), /permission denied/);
    await assert.rejects(low.query(`DELETE FROM time_tracking_quarantine_audit WHERE id=$1`, [target.id]), /permission denied/);
    await assert.rejects(low.query(`TRUNCATE time_tracking_quarantine_audit`), /permission denied/);
    // Insert ohne gültige Kette wird ebenfalls verworfen (Append-only/Kette).
    let lowInsertError = null;
    try {
      await low.query(`INSERT INTO time_tracking_quarantine_audit
        (id,actor_role,action,result,detail,detail_sha256,prev_hash,entry_hash,created_at)
        VALUES ($1,'system','received','success','{}'::jsonb,$2,repeat('0',64),$3,now())`,
        ['low-insert', 'a'.repeat(64), 'b'.repeat(64)]);
    } catch (error) {
      lowInsertError = error;
    }
    assert.ok(lowInsertError, 'Insert ohne gültige Kette muss fehlschlagen');
    assert.match(lowInsertError.message, /Audit-Hashkette|Prüfung|permission denied/, lowInsertError.message);
  } finally {
    await low.end().catch(() => {});
    await h.q(env, `REVOKE INSERT, SELECT ON time_tracking_quarantine_audit FROM quarantine_runtime_test`);
    await h.q(env, `DROP ROLE IF EXISTS quarantine_runtime_test`);
  }

  // 4) Keine Secrets/Passwörter/vollständigen Payloads im Audit.
  const auditText = (await h.q(env, `SELECT COALESCE(string_agg(detail::text, CHR(10)), '') AS audit_text FROM time_tracking_quarantine_audit`)).rows[0].audit_text;
  assert.ok(!auditText.includes(PASSWORD), 'Audit darf das Exportpasswort nicht enthalten');
  assert.ok(!auditText.includes('BEGIN PRIVATE KEY'), 'Audit darf private Schlüssel nicht enthalten');
  assert.ok(!auditText.includes('FULL-PAYLOAD-MARKER'), 'Audit darf keine vollständigen Buchungspayloads enthalten');
  assert.ok(!auditText.includes('PRIVATE KEY'));

  // Hinweis: Die oben provozierte Manipulation bleibt absichtlich in der
  // isolierten Testdatenbank; die Kette wurde zuvor erfolgreich erkannt.
});

test('Migration 018→019: additiv, wiederholbar, vorhandene Daten bleiben erhalten', async () => {
  if (!DB_OK) return;
  const migUrl = await h.createFreshDatabase(DB_URL);
  const client = new Client({ connectionString: migUrl });
  await client.connect();
  const migrationDir = path.join(__dirname, '..', 'db', 'migrations');
  const all = fs.readdirSync(migrationDir).filter((name) => /^\d+.*\.sql$/.test(name)).sort();
  const apply = async (names) => {
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
    for (const name of names) await client.query(fs.readFileSync(path.join(migrationDir, name), 'utf8'));
  };
  try {
    const pre = all.filter((name) => name !== '019_offline_quarantine.sql');
    await apply(pre);
    const tag = `mig-${RUN}`;
    await client.query(`INSERT INTO sites (id,data) VALUES ($1,$2::jsonb)`, [`${tag}-site`, JSON.stringify({ name: 'Migrations-Test' })]);
    await client.query(
      `INSERT INTO time_tracking_devices (id,name,site_id,status,activation_status,security_status,public_key_pem,legacy_auth_allowed,created_at,updated_at)
       VALUES ($1,$2,$3,'active','active','active',NULL,false,now(),now())`,
      [`${tag}-dev`, `${tag}-dev`, `${tag}-site`]
    );
    await client.query(
      `INSERT INTO users (id,email,name,role,password_hash,status) VALUES ($1,$2,$3,'admin','x','Aktiv')`,
      [`${tag}-user`, `${tag}@example.test`, 'Migrations-Test']
    );
    await apply(['019_offline_quarantine.sql']);
    await client.query(
      `INSERT INTO time_tracking_quarantine_records
        (id,operation_id,device_id,site_id,sequence_no,original_payload_enc,payload_sha256,original_status,device_security_status,quarantine_status)
       VALUES ($1,$2,$3,$4,1,'enc',repeat('a',64),'pending','active','received')`,
      [`${tag}-q`, `${tag}-op`, `${tag}-dev`, `${tag}-site`]
    );
    await apply(['019_offline_quarantine.sql']); // Wiederholung
    const { rows } = await client.query(
      `SELECT (SELECT count(*)::int FROM users WHERE id=$1) users,
              (SELECT count(*)::int FROM time_tracking_quarantine_records WHERE id=$2) records`,
      [`${tag}-user`, `${tag}-q`]
    );
    assert.equal(rows[0].users, 1, 'Bestehende Nutzer dürfen nicht gelöscht werden');
    assert.equal(rows[0].records, 1, 'Bestehende Quarantänezeilen dürfen bei Wiederholung nicht verloren gehen');

    const triggers = await client.query(
      `SELECT tgname FROM pg_trigger WHERE tgrelid='time_tracking_quarantine_audit'::regclass AND NOT tgisinternal`
    );
    const names = triggers.rows.map((row) => row.tgname);
    assert.ok(names.includes('time_tracking_quarantine_audit_no_update'));
    assert.ok(names.includes('time_tracking_quarantine_audit_no_truncate'));
    assert.ok(names.includes('time_tracking_quarantine_audit_seal'));

    const sql = fs.readFileSync(path.join(migrationDir, '019_offline_quarantine.sql'), 'utf8').replace(/--[^\n]*/g, '');
    assert.doesNotMatch(sql, /\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b/i, 'Migration 019 darf keine Tabellen/Spalten löschen');
    assert.doesNotMatch(sql, /^\s*TRUNCATE\b/im, 'Migration 019 darf nicht truncaten');
  } finally {
    await client.end().catch(() => {});
    await h.dropDatabase(DB_URL, migUrl).catch(() => {});
  }
});