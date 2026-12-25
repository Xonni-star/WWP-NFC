'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { allowedOrigins, isAllowedOrigin, isSameHost, normalizeOrigin } = require('../server/origin-policy');

test('normalizeOrigin entfernt Leerzeichen und Schrägstrich am Ende', () => {
  assert.equal(normalizeOrigin(' https://alfasecuritysoft.de/ '), 'https://alfasecuritysoft.de');
  assert.equal(normalizeOrigin(''), '');
  assert.equal(normalizeOrigin(null), '');
});

test('ALLOWED_ORIGINS ergänzt weitere Origins, PUBLIC_ORIGIN bleibt erhalten', () => {
  const env = {
    PUBLIC_ORIGIN: 'https://alfasecuritysoft.com',
    ALLOWED_ORIGINS: 'https://alfasecuritysoft.de, https://test.example.de/ '
  };
  assert.deepEqual(allowedOrigins(env, ''), [
    'https://alfasecuritysoft.com',
    'https://alfasecuritysoft.de',
    'https://test.example.de'
  ]);
  assert.equal(isAllowedOrigin('https://alfasecuritysoft.com', env, ''), true);
  assert.equal(isAllowedOrigin('https://alfasecuritysoft.de', env, ''), true);
  assert.equal(isAllowedOrigin('https://test.example.de', env, ''), true);
  assert.equal(isAllowedOrigin('https://evil.example', env, ''), false);
});

test('fehlende ALLOWED_ORIGINS lassen nur PUBLIC_ORIGIN zu', () => {
  const env = { PUBLIC_ORIGIN: 'https://alfasecuritysoft.com' };
  assert.deepEqual(allowedOrigins(env, ''), ['https://alfasecuritysoft.com']);
  assert.equal(isAllowedOrigin('https://alfasecuritysoft.de', env, ''), false);
});

test('settings.publicUrl wird zusätzlich erlaubt', () => {
  assert.equal(isAllowedOrigin('https://weitere.example', {}, 'https://weitere.example/'), true);
  assert.equal(isAllowedOrigin('https://weitere.example', {}, ''), false);
});

test('isSameHost erlaubt nur die eigene Browser-Origin', () => {
  assert.equal(isSameHost('https://alfasecuritysoft.de', 'alfasecuritysoft.de'), true);
  assert.equal(isSameHost('https://alfasecuritysoft.de/apleona/', 'alfasecuritysoft.de'), true);
  assert.equal(isSameHost('https://alfasecuritysoft.de', 'evil.example'), false);
  assert.equal(isSameHost('null', 'alfasecuritysoft.de'), false);
  assert.equal(isSameHost('kein-url', 'alfasecuritysoft.de'), false);
});
