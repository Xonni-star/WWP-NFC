'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { smtpConfig } = require('../server/mail');

test('SMTP transport requires verified TLS outside local test port', () => {
  const smtp = smtpConfig({
    smtpHost: 'smtp.example.com',
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: 'user',
    smtpPass: 'secret'
  });
  assert.equal(smtp.requireTLS, true);
  assert.equal(smtp.tls.rejectUnauthorized, true);
});
