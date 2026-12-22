'use strict';

// Admin-Ausweis am Terminal: Karte + PIN.
//
// Regeln:
//  - Normale Ausweise lösen KEINE PIN-Abfrage aus.
//  - Nur Admin-Ausweise fragen eine PIN ab.
//  - Die PIN wird als scrypt-Hash geprüft, nie im Klartext gespeichert.
//  - Nach 5 Fehlversuchen ist die Karte 5 Minuten gesperrt.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  hashPin, verifyPin, isValidPinFormat, isLocked, nextFailureState,
  MAX_FAILED_ATTEMPTS, LOCK_MINUTES
} = require('../server/time-tracking/admin-access');

test('die PIN wird gehasht und nie im Klartext gespeichert', () => {
  const stored = hashPin('4711');
  assert.notEqual(stored, '4711');
  assert.match(stored, /^scrypt\$/);
  assert.ok(!stored.includes('4711'));
});

test('nur die richtige PIN wird akzeptiert', () => {
  const stored = hashPin('4711');
  assert.equal(verifyPin('4711', stored), true);
  assert.equal(verifyPin('4712', stored), false);
  assert.equal(verifyPin('', stored), false);
  assert.equal(verifyPin('4711', null), false);
});

test('PIN: 4 bis 12 Ziffern', () => {
  assert.equal(isValidPinFormat('4711'), true);
  assert.equal(isValidPinFormat('123456789012'), true);
  assert.equal(isValidPinFormat('123'), false);
  assert.equal(isValidPinFormat('1234567890123'), false);
  assert.equal(isValidPinFormat('12ab'), false);
});

test('nach fünf Fehlversuchen ist die Karte gesperrt', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  let attempts = 0;
  let lockedUntil = null;
  for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i++) {
    const next = nextFailureState(attempts, now);
    attempts = next.failedAttempts;
    lockedUntil = next.lockedUntil;
    assert.equal(isLocked(attempts, lockedUntil, now), false);
  }
  const last = nextFailureState(attempts, now);
  assert.equal(isLocked(last.failedAttempts, last.lockedUntil, now), true);
  // Nach Ablauf der Sperre ist die Karte wieder nutzbar.
  const later = new Date(now.getTime() + (LOCK_MINUTES + 1) * 60000);
  assert.equal(isLocked(last.failedAttempts, last.lockedUntil, later), false);
});
