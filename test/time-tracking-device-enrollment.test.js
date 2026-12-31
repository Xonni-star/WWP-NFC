'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const { createServer } = require('node:http');
const { createTimeTrackingRouter, encryptSecret } = require('../server/time-tracking/time-tracking-router');
const {
  normalizeDeviceMetadata,
  enrollmentProofMessage,
  authChallengeMessage
} = require('../server/time-tracking/device-security');

function createMemoryPool(overrides = {}) {
  const devices = new Map();
  const challenges = new Map();
  const tags = new Map();
  const tagChallenges = new Map();
  const tagDiscoveries = new Map();
  const receipts = new Map();
  let connectCalls = 0;

  async function query(sql, params = []) {
    const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (statement === 'begin' || statement === 'commit' || statement === 'rollback' ||
        statement.startsWith('savepoint ') || statement.startsWith('rollback to savepoint ') ||
        statement.startsWith('release savepoint ') || statement.startsWith('delete from time_tracking_device_auth_challenges') || statement.startsWith('delete from time_tracking_tag_challenges')) return { rows: [] };
    if (statement.startsWith('select id, nonce from time_tracking_device_auth_challenges where id=$1 and device_id=$2 and purpose=\'attestation\'')) {
      const record = challenges.get(params[0]);
      return { rows: record && record.purpose === 'attestation' && record.device_id === params[1] && !record.consumed_at
        && (!record.expires_at || record.expires_at > new Date())
        ? [{ id: params[0], nonce: record.nonce }] : [] };
    }
    if (statement.includes('select id from time_tracking_devices where id=$1')) {
      return { rows: devices.has(params[0]) ? [{ id: params[0] }] : [] };
    }
    if (statement.includes('select id, registration_secret_enc, legacy_auth_allowed from time_tracking_devices')) {
      const row = devices.get(params[0]);
      return { rows: row ? [{ id: row.id, registration_secret_enc: row.registration_secret_enc, legacy_auth_allowed: row.legacy_auth_allowed }] : [] };
    }
    if (statement.startsWith('select tag_type from time_tracking_tags where id=$1')) {
      const row = tags.get(params[0]);
      return { rows: row ? [{ tag_type: row.tag_type }] : [] };
    }
    if (statement.startsWith('select * from time_tracking_tags where id=$1')) {
      const row = tags.get(params[0]);
      return { rows: row ? [{ ...row }] : [] };
    }
    if (statement.startsWith('select id,employee_id,status from time_tracking_tags where upper(id)=$1')) {
      const row = [...tags.values()].find((item) => String(item.id).toUpperCase() === params[0]);
      return { rows: row ? [{ id: row.id, employee_id: row.employee_id, status: row.status }] : [] };
    }
    if (statement.startsWith('select s.tag_id,s.first_seen_at')) {
      const rows = [...tagDiscoveries.values()].map((row) => {
        const device = devices.get(row.last_device_id);
        const tag = tags.get(row.tag_id);
        return {
          ...row,
          device_name: device?.name || null,
          registered: Boolean(tag),
          employee_id: tag?.employee_id || null,
          tag_status: tag?.status || null,
          tag_label: tag?.label || null
        };
      }).sort((a, b) => b.last_seen_at.localeCompare(a.last_seen_at));
      return { rows: rows.slice(0, 200) };
    }
    if (statement.startsWith('select * from time_tracking_tag_challenges')) {
      const row = tagChallenges.get(params[0]);
      return { rows: row && row.device_id === params[1] && row.tag_id === params[2] && !row.consumed_at ? [{ ...row }] : [] };
    }
    if (statement.startsWith('select operation_id from time_tracking_sync_receipts')) {
      const row = receipts.get(params[0]);
      return { rows: row ? [{ operation_id: params[0] }] : [] };
    }
    if (statement.startsWith('select operation_id,payload_hash,status,event_id,error_code,error_detail from time_tracking_sync_receipts')) {
      const row = receipts.get(params[0]);
      return { rows: row ? [{ ...row }] : [] };
    }
    if (statement.startsWith('insert into time_tracking_tag_discoveries')) {
      const [tagId, deviceId, siteId] = params;
      const now = new Date().toISOString();
      const row = tagDiscoveries.get(tagId);
      if (row) {
        row.last_seen_at = now;
        row.scan_count += 1;
        row.last_device_id = deviceId;
        row.last_site_id = siteId;
      } else {
        tagDiscoveries.set(tagId, {
          tag_id: tagId,
          first_seen_at: now,
          last_seen_at: now,
          scan_count: 1,
          last_device_id: deviceId,
          last_site_id: siteId
        });
      }
      return { rows: [{ ...tagDiscoveries.get(tagId) }] };
    }
    if (statement.startsWith('insert into time_tracking_sync_receipts')) {
      if (!receipts.has(params[0])) receipts.set(params[0], {
        operation_id: params[0], payload_hash: params[1], status: params[2], event_id: params[3] || null,
        error_code: params[6] || params[3] || null, error_detail: params[7] || null
      });
      return { rows: [] };
    }
    if (statement.startsWith('select id,site_id,date,start_time,end_time,employee_id,data->>$$label$$ as label from shifts')) return { rows: [] };
    if (statement.startsWith('select id from employees where id=$1')) return { rows: [{ id: params[0] }] };
    if (statement.includes('select public_key_pem,security_status,status,activation_status') ||
        statement.includes('select id,public_key_pem,security_status,status,activation_status')) {
      const row = devices.get(params[0]);
      return { rows: row ? [{
        public_key_pem: row.public_key_pem,
        security_status: row.security_status,
        status: row.status,
        activation_status: row.activation_status
      }] : [] };
    }
    if (statement.includes('select id,status,activation_status,security_status,app_version,last_seen_at,public_key_pem')) {
      const row = devices.get(params[0]);
      return { rows: row ? [{ ...row }] : [] };
    }
    if (statement.startsWith('insert into time_tracking_device_auth_challenges')) {
      challenges.set(params[0], statement.includes("'request'")
        ? { id: params[0], device_id: params[1], purpose: 'request', nonce: params[2],
            request_method: params[3], request_path: params[4], request_body_hash: params[5], consumed_at: null,
            expires_at: new Date(Date.now() + 45000) }
        : { id: params[0], device_id: params[1],
            // Attestation wird mit der Nichtce der Registrierung angelegt.
            purpose: statement.includes("'attestation'") ? 'attestation' : 'enrollment',
            nonce: params[2], public_key_pem: params[3],
            metadata: typeof params[4] === 'string' && params[4].trim().startsWith('{') ? JSON.parse(params[4]) : {},
            consumed_at: null, expires_at: new Date(Date.now() + 300000) });
      return { rows: [] };
    }
    if (statement.includes('select * from time_tracking_device_auth_challenges')) {
      const row = challenges.get(params[0]);
      const purpose = statement.includes("purpose='enrollment'") ? 'enrollment'
        : statement.includes("purpose='attestation'") ? 'attestation' : 'request';
      return { rows: row && row.device_id === params[1] && row.purpose === purpose && !row.consumed_at
        && (!row.expires_at || row.expires_at > new Date()) ? [{ ...row }] : [] };
    }
    if (statement.startsWith('insert into time_tracking_devices')) {
      devices.set(params[0], {
        id: params[0], name: params[1], site_id: null, status: 'suspended',
        activation_status: 'pending', security_status: 'pending', app_version: params[2],
        public_key_pem: params[3], android_id: params[4], manufacturer: params[5],
        model: params[6], android_version: params[7], security_patch: params[8],
        key_security_level: params[9], attestation_status: params[10], last_seen_at: null
      });
      return { rows: [] };
    }
    if (statement.startsWith('update time_tracking_device_auth_challenges set consumed_at')) {
      const row = challenges.get(params[0]);
      if (row) row.consumed_at = new Date().toISOString();
      return { rows: [] };
    }
    if (statement.startsWith('update time_tracking_tag_challenges set consumed_at')) {
      const row = tagChallenges.get(params[0]);
      if (row && row.device_id === params[1] && row.tag_id === params[2] && !row.consumed_at) {
        row.consumed_at = new Date().toISOString();
        return { rows: [{ id: row.id }] };
      }
      return { rows: [] };
    }
    if (statement.startsWith('update time_tracking_devices set last_seen_at=now()')) {
      const row = devices.get(params[0]);
      if (row) row.last_seen_at = new Date().toISOString();
      return { rows: [] };
    }
    if (statement.startsWith('update time_tracking_devices set last_authenticated_at')) {
      const row = devices.get(params[0]);
      if (row) row.last_authenticated_at = new Date().toISOString();
      return { rows: [] };
    }
    if (statement.startsWith('update time_tracking_devices set android_id=coalesce($2,android_id)')) {
      const row = devices.get(params[0]);
      if (!row || row.security_status !== 'active') return { rows: [] };
      [row.android_id, row.manufacturer, row.model, row.android_version, row.app_version, row.security_patch] = params.slice(1, 7);
      row.key_security_level = params[7];
      return { rows: [{ id: row.id, security_status: row.security_status }] };
    }
    if (statement.startsWith('update time_tracking_devices set site_id=$2')) {
      const row = devices.get(params[0]);
      if (row) {
        row.site_id = params[1];
        row.status = params[2];
        row.activation_status = params[3];
        row.security_status = params[3];
      }
      return { rows: [] };
    }
    if (statement.startsWith('select id from sites where id=$1')) {
      return { rows: params[0] === 'site-1' ? [{ id: 'site-1' }] : [] };
    }
    if (statement.startsWith('insert into audit_log')) return { rows: [] };
    if (statement.startsWith('insert into time_tracking_device_events')) return { rows: [] };
    if (statement.startsWith('select * from time_tracking_devices where id=$1')) {
      const row = devices.get(params[0]);
      return { rows: row ? [{ ...row }] : [] };
    }
    throw new Error(`Unexpected SQL in fake database: ${statement}`);
  }

  return {
    ...overrides,
    devices,
    challenges,
    tags,
    tagChallenges,
    tagDiscoveries,
    receipts,
    get connectCalls() { return connectCalls; },
    query,
    connect: async () => {
      connectCalls += 1;
      return { query, release() {} };
    }
  };
}

async function startTestServer(pool, role = 'admin') {
  const app = express();
  app.use(express.json({ verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); } }));
  app.use('/api/time-tracking', createTimeTrackingRouter({
    pool,
    requireSession: () => (req, _res, next) => { req.session = { user_id: 'u-admin', role, site_ids: [] }; next(); },
    requireCsrf: (_req, _res, next) => next(),
    requireSameOrigin: (_req, _res, next) => next(),
    settingsSecret: 'test-secret-with-more-than-thirty-two-characters'
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  };
}

test('enrollment starts pending, proves private-key possession, and consumes its challenge once', async () => {
  const pool = createMemoryPool();
  const server = await startTestServer(pool);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const deviceId = 'c71b1648-46ae-49eb-b6f4-5167e96b5980';
  const publicKeyRaw = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const metadata = normalizeDeviceMetadata({ manufacturer: 'Acme', model: 'Phone One', appVersion: '1.4.0', versionCode: 14 });

  try {
    // Schritt 1: Attestation-Challenge (dieselbe wird später bytegenau geprüft).
    const attestationResponse = await fetch(`${server.baseUrl}/api/time-tracking/devices/enrollment/attestation-challenge`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, publicKey: publicKeyRaw })
    });
    assert.equal(attestationResponse.status, 200);
    const attestation = await attestationResponse.json();
    const challengeResponse = await fetch(`${server.baseUrl}/api/time-tracking/devices/enrollment/challenge`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, publicKey: publicKeyRaw, metadata, attestationChallengeId: attestation.challengeId })
    });
    assert.equal(challengeResponse.status, 201);
    const challenge = await challengeResponse.json();
    const proof = enrollmentProofMessage({ deviceId, challengeId: challenge.challengeId, nonce: challenge.nonce, publicKey: publicKeyRaw, metadata });
    const signature = crypto.sign('sha256', Buffer.from(proof), privateKey).toString('base64url');
    const enrollmentResponse = await fetch(`${server.baseUrl}/api/time-tracking/devices/enrollment`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, challengeId: challenge.challengeId, signature })
    });
    const enrollment = await enrollmentResponse.json();
    assert.equal(enrollmentResponse.status, 201);
    assert.equal(enrollment.device.securityStatus, 'pending');
    assert.equal(enrollment.device.siteId, null);
    assert.equal(Object.hasOwn(enrollment, 'registrationToken'), false);
    assert.equal(pool.devices.get(deviceId).security_status, 'pending');
    assert.equal(pool.devices.get(deviceId).registration_secret_enc, undefined);

    const replay = await fetch(`${server.baseUrl}/api/time-tracking/devices/enrollment`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, challengeId: challenge.challengeId, signature })
    });
    assert.equal(replay.status, 409);
  } finally {
    await server.close();
  }
});

test('pending device can read its authenticated status but cannot use its challenge for a second request', async () => {
  const pool = createMemoryPool();
  const server = await startTestServer(pool);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const deviceId = 'c71b1648-46ae-49eb-b6f4-5167e96b5980';
  const publicKeyRaw = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const metadata = normalizeDeviceMetadata({ manufacturer: 'Acme', model: 'Phone One', appVersion: '1.4.0', versionCode: 14 });

  try {
    // Schritt 1: Attestation-Challenge; Schritt 2 verweist darauf.
    const attestationResponse = await fetch(`${server.baseUrl}/api/time-tracking/devices/enrollment/attestation-challenge`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, publicKey: publicKeyRaw })
    });
    const attestation = await attestationResponse.json();
    const enrollmentChallengeResponse = await fetch(`${server.baseUrl}/api/time-tracking/devices/enrollment/challenge`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, publicKey: publicKeyRaw, metadata, attestationChallengeId: attestation.challengeId })
    });
    const enrollmentChallenge = await enrollmentChallengeResponse.json();
    const proof = enrollmentProofMessage({ deviceId, challengeId: enrollmentChallenge.challengeId, nonce: enrollmentChallenge.nonce, publicKey: publicKeyRaw, metadata });
    const signature = crypto.sign('sha256', Buffer.from(proof), privateKey).toString('base64url');
    const enrollment = await fetch(`${server.baseUrl}/api/time-tracking/devices/enrollment`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, challengeId: enrollmentChallenge.challengeId, signature })
    });
    assert.equal(enrollment.status, 201);

    const bodyHash = crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex');
    const authChallengeResponse = await fetch(`${server.baseUrl}/api/time-tracking/terminal/auth/challenge`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': deviceId },
      body: JSON.stringify({ method: 'GET', path: '/api/time-tracking/terminal/status', bodyHash })
    });
    assert.equal(authChallengeResponse.status, 200);
    const authChallenge = await authChallengeResponse.json();
    const message = authChallengeMessage({
      challengeId: `${authChallenge.challengeId}:${authChallenge.nonce}`,
      method: 'GET', path: '/api/time-tracking/terminal/status', bodyHash
    });
    const authSignature = crypto.sign('sha256', Buffer.from(message), privateKey).toString('base64url');
    const headers = { 'x-device-id': deviceId, 'x-device-challenge': authChallenge.challengeId, 'x-device-signature': authSignature };
    const statusResponse = await fetch(`${server.baseUrl}/api/time-tracking/terminal/status`, { headers });
    const status = await statusResponse.json();
    assert.equal(statusResponse.status, 200);
    assert.equal(status.device.securityStatus, 'pending');
    assert.equal(status.sync.status, 'pending');

    const replay = await fetch(`${server.baseUrl}/api/time-tracking/terminal/status`, { headers });
    assert.equal(replay.status, 409);
  } finally {
    await server.close();
  }
});

test('device manager must approve before activation; blocking is reversible and revocation is terminal', async () => {
  const pool = createMemoryPool();
  const server = await startTestServer(pool);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const deviceId = 'c71b1648-46ae-49eb-b6f4-5167e96b5980';
  const publicKeyRaw = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const metadata = normalizeDeviceMetadata({ manufacturer: 'Acme', model: 'Phone One', appVersion: '1.4.0', versionCode: 14 });

  try {
    // Schritt 1: Attestation-Challenge; Schritt 2 verweist darauf.
    const attestationResponse = await fetch(`${server.baseUrl}/api/time-tracking/devices/enrollment/attestation-challenge`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, publicKey: publicKeyRaw })
    });
    const attestation = await attestationResponse.json();
    const request = await fetch(`${server.baseUrl}/api/time-tracking/devices/enrollment/challenge`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, publicKey: publicKeyRaw, metadata, attestationChallengeId: attestation.challengeId })
    });
    const challenge = await request.json();
    const proof = enrollmentProofMessage({ deviceId, challengeId: challenge.challengeId, nonce: challenge.nonce, publicKey: publicKeyRaw, metadata });
    const signature = crypto.sign('sha256', Buffer.from(proof), privateKey).toString('base64url');
    const response = await fetch(`${server.baseUrl}/api/time-tracking/devices/enrollment`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, challengeId: challenge.challengeId, signature })
    });
    assert.equal(response.status, 201);

    const actionUrl = `${server.baseUrl}/api/time-tracking/devices/${deviceId}/action`;
    const callAction = (action, siteId) => fetch(actionUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': 'test' },
      body: JSON.stringify({ action, ...(siteId ? { siteId } : {}) })
    });
    const premature = await callAction('activate');
    assert.equal(premature.status, 409);
    assert.equal(pool.devices.get(deviceId).security_status, 'pending');

    const approved = await callAction('approve', 'site-1');
    assert.equal(approved.status, 200);
    assert.equal(pool.devices.get(deviceId).security_status, 'approved');
    assert.equal(pool.devices.get(deviceId).site_id, 'site-1');

    const activated = await callAction('activate');
    assert.equal(activated.status, 200);
    assert.equal(pool.devices.get(deviceId).security_status, 'active');

    const infoPath = '/api/time-tracking/terminal/device/info';
    const infoBody = JSON.stringify({ metadata: normalizeDeviceMetadata({ androidId: 'aa11bb22', manufacturer: 'Acme', model: 'Phone Two', androidVersion: '15', appVersion: '1.1', securityPatch: '2026-10-05', keySecurityLevel: 'hardware' }) });
    const bodyHash = crypto.createHash('sha256').update(infoBody).digest('hex');
    const authChallengeResponse = await fetch(`${server.baseUrl}/api/time-tracking/terminal/auth/challenge`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': deviceId },
      body: JSON.stringify({ method: 'POST', path: infoPath, bodyHash })
    });
    assert.equal(authChallengeResponse.status, 200);
    const authChallenge = await authChallengeResponse.json();
    const infoSignature = crypto.sign('sha256', Buffer.from(authChallengeMessage({
      challengeId: `${authChallenge.challengeId}:${authChallenge.nonce}`,
      method: 'POST', path: infoPath, bodyHash
    })), privateKey).toString('base64url');
    const infoHeaders = {
      'content-type': 'application/json',
      'x-device-id': deviceId,
      'x-device-challenge': authChallenge.challengeId,
      'x-device-signature': infoSignature
    };
    const tamperedBody = JSON.stringify({ metadata: normalizeDeviceMetadata({ androidId: 'aa11bb22', manufacturer: 'Acme', model: 'Changed', androidVersion: '15', appVersion: '1.1', securityPatch: '2026-10-05', keySecurityLevel: 'hardware' }) });
    const tampered = await fetch(`${server.baseUrl}${infoPath}`, {
      method: 'POST', headers: infoHeaders, body: tamperedBody
    });
    assert.equal(tampered.status, 401);
    const infoResponse = await fetch(`${server.baseUrl}${infoPath}`, {
      method: 'POST',
      headers: infoHeaders,
      body: infoBody
    });
    assert.equal(infoResponse.status, 200);
    assert.equal(pool.devices.get(deviceId).model, 'Phone Two');

    const blocked = await callAction('block');
    assert.equal(blocked.status, 200);
    assert.equal(pool.devices.get(deviceId).security_status, 'blocked');
    const reactivated = await callAction('activate');
    assert.equal(reactivated.status, 200);
    assert.equal(pool.devices.get(deviceId).security_status, 'active');

    const revoked = await callAction('revoke');
    assert.equal(revoked.status, 200);
    assert.equal(pool.devices.get(deviceId).security_status, 'revoked');
    const reactivationAfterRevocation = await callAction('activate');
    assert.equal(reactivationAfterRevocation.status, 409);
    assert.equal(pool.devices.get(deviceId).security_status, 'revoked');
    const revokedChallenge = await fetch(`${server.baseUrl}/api/time-tracking/terminal/auth/challenge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-device-id': deviceId },
      body: JSON.stringify({
        method: 'GET',
        path: '/api/time-tracking/terminal/status',
        bodyHash: crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex')
      })
    });
    assert.equal(revokedChallenge.status, 403);
    assert.equal((await revokedChallenge.json()).code, 'device_revoked');
  } finally {
    await server.close();
  }
});

test('manual HMAC device creation is disabled for new devices', async () => {
  const pool = createMemoryPool();
  const server = await startTestServer(pool);
  try {
    const response = await fetch(`${server.baseUrl}/api/time-tracking/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': 'test' },
      body: JSON.stringify({ name: 'Manual Device', siteId: 'site-1' })
    });
    const body = await response.json();
    assert.equal(response.status, 410);
    assert.equal(body.code, 'device_self_enrollment_required');
    assert.equal(pool.devices.size, 0);
  } finally {
    await server.close();
  }
});

test('secure NFC challenge is consumed without nesting a pool connection even if booking is rejected', async () => {
  const pool = createMemoryPool();
  const deviceId = 'legacy-secure-device';
  const tagId = 'secure-tag-1';
  const challengeId = 'secure-challenge-1';
  const deviceSecret = 'legacy-device-hmac-secret';
  const settingsSecret = 'test-secret-with-more-than-thirty-two-characters';
  const nonce = 'one-time-tag-nonce';
  pool.devices.set(deviceId, {
    id: deviceId,
    name: 'Existing legacy terminal',
    site_id: 'site-1',
    status: 'active',
    activation_status: 'active',
    security_status: 'active',
    legacy_auth_allowed: true,
    public_key_pem: null,
    registration_secret_enc: encryptSecret(deviceSecret, settingsSecret)
  });
  pool.tags.set(tagId, {
    id: tagId,
    tag_type: 'secure',
    employee_id: 'employee-1',
    site_id: 'site-1',
    status: 'active'
  });
  pool.tagChallenges.set(challengeId, {
    id: challengeId,
    device_id: deviceId,
    tag_id: tagId,
    nonce,
    consumed_at: null
  });
  const server = await startTestServer(pool);

  try {
    const proof = crypto.createHmac('sha256', deviceSecret).update(nonce).digest('base64url');
    const response = await fetch(`${server.baseUrl}/api/time-tracking/terminal/events/book`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-device-id': deviceId,
        'x-device-token': deviceSecret
      },
      body: JSON.stringify({
        operationId: 'offline-secure-op-1',
        sequenceNo: 1,
        tagId,
        clientTime: '2026-12-18T10:00:00.000Z',
        challengeId,
        secureProof: proof,
        // P1-02: Die ausdrückliche Aktion ist Pflicht; der Test prüft
        // weiterhin, dass ein gültiger Vorgang ohne Schichtzuordnung abgelehnt
        // wird, ohne die Challenge zu verbrauchen und ohne zweite Verbindung.
        requestedAction: 'check_in'
      })
    });
    const result = await response.json();
    assert.equal(response.status, 422);
    assert.equal(result.code, 'no_shift_assignment');
    assert.ok(pool.tagChallenges.get(challengeId).consumed_at, 'challenge consumption must survive the rejected booking');
    assert.equal(pool.connectCalls, 1, 'secure-tag verification must not acquire a second pool connection while a transaction is held');
    assert.equal(pool.receipts.get('offline-secure-op-1').status, 'rejected');
  } finally {
    await server.close();
  }
});

test('active terminal scan log captures unknown NFC UIDs and admin can read aggregated discoveries', async () => {
  const pool = createMemoryPool();
  const deviceId = 'c61b88f9-b27f-4d00-8d61-2e93e72a0001';
  const tagId = '04A1B2C3D4E5F6';
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  pool.devices.set(deviceId, {
    id: deviceId,
    name: 'Approved scan terminal',
    site_id: 'site-1',
    status: 'active',
    activation_status: 'active',
    security_status: 'active',
    public_key_pem: publicKey.export({ type: 'spki', format: 'pem' })
  });
  const server = await startTestServer(pool);

  try {
    async function scanUnknownTag() {
      const bodyText = JSON.stringify({ tagId });
      const bodyHash = crypto.createHash('sha256').update(bodyText).digest('hex');
      const challengeResponse = await fetch(`${server.baseUrl}/api/time-tracking/terminal/auth/challenge`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-device-id': deviceId },
        body: JSON.stringify({ method: 'POST', path: '/api/time-tracking/terminal/nfc/discover', bodyHash })
      });
      assert.equal(challengeResponse.status, 200);
      const challenge = await challengeResponse.json();
      const message = authChallengeMessage({
        challengeId: `${challenge.challengeId}:${challenge.nonce}`,
        method: 'POST',
        path: '/api/time-tracking/terminal/nfc/discover',
        bodyHash
      });
      const signature = crypto.sign('sha256', Buffer.from(message), privateKey).toString('base64url');
      return fetch(`${server.baseUrl}/api/time-tracking/terminal/nfc/discover`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-device-id': deviceId,
          'x-device-challenge': challenge.challengeId,
          'x-device-signature': signature
        },
        body: bodyText
      });
    }

    const first = await scanUnknownTag();
    assert.equal(first.status, 200);
    const firstResult = await first.json();
    assert.equal(firstResult.tagId, tagId);
    assert.equal(firstResult.scanCount, 1);

    const second = await scanUnknownTag();
    assert.equal(second.status, 200);
    const secondResult = await second.json();
    assert.equal(secondResult.scanCount, 2);

    const listing = await fetch(`${server.baseUrl}/api/time-tracking/tag-discoveries`);
    assert.equal(listing.status, 200);
    const data = await listing.json();
    assert.equal(data.discoveries.length, 1);
    assert.equal(data.discoveries[0].tag_id, tagId);
    assert.equal(data.discoveries[0].scan_count, 2);

    const employeeServer = await startTestServer(pool, 'employee');
    try {
      const denied = await fetch(`${employeeServer.baseUrl}/api/time-tracking/tag-discoveries`);
      assert.equal(denied.status, 403);
    } finally {
      await employeeServer.close();
    }
  } finally {
    await server.close();
  }
});

