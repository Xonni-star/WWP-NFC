// Admin-Ausweis am Terminal: Karte + PIN.
//
// Ablauf:
//  1. Der Admin hält seinen Ausweis an das Terminal.
//  2. Ist es ein Admin-Ausweis, fragt das Terminal nach der PIN.
//     Normale Buchungs-Ausweise lösen KEINE PIN-Abfrage aus.
//  3. Erst Ausweis + richtige PIN ergeben eine Admin-Sitzung.
//
// Die PIN wird nie im Klartext gespeichert (scrypt-Hash). Fehlversuche werden
// gezählt; nach mehreren Fehlern ist die Karte vorübergehend gesperrt.
'use strict';

const crypto = require('crypto');

// Kurze PINs sind erlaubt (am Terminal gut tippbar), aber nicht zu kurz.
const MIN_PIN_LENGTH = 4;
const MAX_PIN_LENGTH = 12;
const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 5;
const SESSION_MINUTES = 15;

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 32, { N: 2 ** 14, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPin(pin, stored) {
  if (!stored) return false;
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const calculated = crypto.scryptSync(String(pin), salt, 32, { N: 2 ** 14, r: 8, p: 1 });
  const expected = Buffer.from(hash, 'hex');
  return expected.length === calculated.length && crypto.timingSafeEqual(expected, calculated);
}

function isValidPinFormat(pin) {
  const text = String(pin || '');
  return /^\d+$/.test(text) && text.length >= MIN_PIN_LENGTH && text.length <= MAX_PIN_LENGTH;
}

// Prüft, ob die Karte nach zu vielen Fehlversuchen gesperrt ist.
function isLocked(failedAttempts, lockedUntil, now = new Date()) {
  if (lockedUntil && new Date(lockedUntil).getTime() > now.getTime()) return true;
  return Number(failedAttempts || 0) >= MAX_FAILED_ATTEMPTS;
}

// Ergebnis eines Fehlversuchs: nach MAX_FAILED_ATTEMPTS wird gesperrt.
function nextFailureState(failedAttempts, now = new Date()) {
  const attempts = Number(failedAttempts || 0) + 1;
  const locked = attempts >= MAX_FAILED_ATTEMPTS;
  return {
    failedAttempts: locked ? 0 : attempts,
    lockedUntil: locked ? new Date(now.getTime() + LOCK_MINUTES * 60000).toISOString() : null
  };
}

module.exports = {
  MIN_PIN_LENGTH,
  MAX_PIN_LENGTH,
  MAX_FAILED_ATTEMPTS,
  LOCK_MINUTES,
  SESSION_MINUTES,
  hashPin,
  verifyPin,
  isValidPinFormat,
  isLocked,
  nextFailureState
};
