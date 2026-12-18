'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mailFrom } = require('../server/mail');

test('mailFrom strips CR/LF from the display name', () => {
  const header = mailFrom({
    mailFrom: 'plan@firma.de',
    mailFromName: 'Wachtwerk\r\nBcc: attacker@firma.de'
  });
  assert.ok(!header.includes('\r'));
  assert.ok(!header.includes('\n'));
  assert.ok(header.startsWith('"Wachtwerk Bcc: attacker@firma.de" <plan@firma.de>'));
});

test('mailFrom removes quotes and falls back to a safe display name', () => {
  assert.equal(mailFrom({ mailFrom: 'plan@firma.de', mailFromName: 'A"B' }), '"AB" <plan@firma.de>');
  assert.equal(mailFrom({ mailFrom: 'plan@firma.de', mailFromName: '   ' }), '"Wachtwerk" <plan@firma.de>');
});