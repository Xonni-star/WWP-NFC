'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  validateQuarantineRecord,
  quarantineTrustStatus
} = require('../server/time-tracking/time-tracking-router');

test('validateQuarantineRecord accepts only the authenticated device and valid original payload', () => {
  const good = validateQuarantineRecord({
    operationId: 'op-1',
    deviceId: 'dev-1',
    sequenceNo: 7,
    status: 'pending',
    payload: { operationId: 'op-1', deviceId: 'dev-1', eventType: 'check_in' },
    createdAt: 1000
  }, 'dev-1');
  assert.ok(good);
  assert.equal(good.payloadHash.length, 64);

  assert.equal(validateQuarantineRecord({
    operationId: 'op-1', deviceId: 'dev-2', sequenceNo: 1, status: 'pending',
    payload: { operationId: 'op-1', deviceId: 'dev-2' }
  }, 'dev-1'), null);

  assert.equal(validateQuarantineRecord({
    operationId: 'op-1', deviceId: 'dev-1', sequenceNo: 1, status: 'pending',
    payload: { operationId: 'other', deviceId: 'dev-1' }
  }, 'dev-1'), null);
});

test('quarantineTrustStatus marks revoked and blocked devices as not trusted', () => {
  assert.equal(quarantineTrustStatus({ security_status: 'revoked', activation_status: 'revoked', status: 'disabled', public_key_pem: 'x' }), 'device_revoked');
  assert.equal(quarantineTrustStatus({ security_status: 'blocked', activation_status: 'blocked', status: 'suspended', public_key_pem: 'x' }), 'device_blocked');
  assert.equal(quarantineTrustStatus({ security_status: 'active', activation_status: 'active', status: 'active', public_key_pem: 'x' }), 'unreviewed');
});

test('quarantine router keeps upload separate and never writes time_tracking_events', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  assert.match(source, /router\.post\('\/terminal\/quarantine\/upload', terminalDeviceAuth, quarantineLimiter/);
  assert.match(source, /storageStatus: 'quarantined'/);
  assert.match(source, /timeTrackingStatus: 'not_confirmed'/);
  assert.match(source, /isQuarantineUpload/);
  // The quarantine upload handler must not insert into time_tracking_events.
  const uploadStart = source.indexOf("router.post('/terminal/quarantine/upload'");
  const uploadEnd = source.indexOf("router.get('/quarantine'", uploadStart);
  const uploadBlock = source.slice(uploadStart, uploadEnd);
  assert.doesNotMatch(uploadBlock, /insert into time_tracking_events/i);
  assert.doesNotMatch(uploadBlock, /insert into time_tracking_sync_receipts/i);
  assert.doesNotMatch(uploadBlock, /update time_tracking_sync_receipts/i);
});
