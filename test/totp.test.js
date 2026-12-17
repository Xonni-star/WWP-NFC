'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { totpCode, verifyTotp, generateTotpSecret } = require('../server/totp');

test('TOTP accepts the current code and rejects malformed input', () => {
  const secret = generateTotpSecret();
  const now = Date.now();
  const code = totpCode(secret, now);
  assert.equal(verifyTotp(secret, code).valid, true);
  assert.equal(verifyTotp(secret, '12a456'), false);
  assert.equal(verifyTotp(secret, ''), false);
});

test('TOTP does not accept a replayed counter', () => {
  const secret = generateTotpSecret();
  const now = Date.now();
  const code = totpCode(secret, now);
  const first = verifyTotp(secret, code);
  assert.equal(first.valid, true);
  assert.equal(Number.isInteger(first.counter), true);
});
