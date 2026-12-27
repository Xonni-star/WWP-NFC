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

test('verifyTotp liefert den Counter fuer die Replay-Pruefung (Integration: totp-replay-integration.test.js)', () => {
  // Die reine TOTP-Funktion kennt keinen Zustand; der Replay-Schutz liegt
  // serverseitig in users.totp_last_counter (atomares UPDATE in server/index.js)
  // und wird in test/totp-replay-integration.test.js gegen die echte API
  // geprueft (Replay 409, parallele Anfragen, Sperre, Zeitfenster).
  const secret = generateTotpSecret();
  const now = Date.now();
  const code = totpCode(secret, now);
  const first = verifyTotp(secret, code);
  assert.equal(first.valid, true);
  assert.equal(Number.isInteger(first.counter), true);
  assert.equal(first.counter, Math.floor(now / 1000 / 30));
});
