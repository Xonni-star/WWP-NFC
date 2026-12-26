'use strict';

// P1-6: Zeitzonenbehandlung bei Zeitkorrekturen, Atomaritaet der
// Korrektur-Entscheidung und der Zeitkonten.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseLocalDateTimeToUtc } = require('../server/time-tracking/time-tracking-router');

const BERLIN = 'Europe/Berlin';

test('lokale Winterzeit (CET, UTC+1) wird korrekt nach UTC umgerechnet', () => {
  assert.equal(parseLocalDateTimeToUtc('2026-12-26T08:00', BERLIN).iso, '2026-12-26T07:00:00.000Z');
  assert.equal(parseLocalDateTimeToUtc('2026-01-15T23:30:00', BERLIN).iso, '2026-01-15T22:30:00.000Z');
});

test('lokale Sommerzeit (CEST, UTC+2) wird korrekt nach UTC umgerechnet', () => {
  assert.equal(parseLocalDateTimeToUtc('2026-07-01T08:00', BERLIN).iso, '2026-07-01T06:00:00.000Z');
  assert.equal(parseLocalDateTimeToUtc('2026-06-15T00:15', BERLIN).iso, '2026-06-14T22:15:00.000Z');
});

test('Zeitumstellung: nicht existierende Uhrzeit wird abgelehnt statt falsch gespeichert', () => {
  // 29.03.2026 02:30 gibt es in Europe/Berlin nicht (02:00 -> 03:00).
  assert.deepEqual(parseLocalDateTimeToUtc('2026-03-29T02:30', BERLIN), { error: 'nonexistent' });
});

test('Zeitumstellung: doppelt vorkommende Uhrzeit wird als mehrdeutig abgelehnt', () => {
  // 25.10.2026 02:30 gibt es in Europe/Berlin zweimal (03:00 -> 02:00).
  assert.deepEqual(parseLocalDateTimeToUtc('2026-10-25T02:30', BERLIN), { error: 'ambiguous' });
});

test('Angaben mit expliziter Zeitzone oder Z werden unveraendert uebernommen', () => {
  assert.equal(parseLocalDateTimeToUtc('2026-12-26T08:00:00Z', BERLIN).iso, '2026-12-26T08:00:00.000Z');
  assert.equal(parseLocalDateTimeToUtc('2026-12-26T08:00:00+01:00', BERLIN).iso, '2026-12-26T07:00:00.000Z');
});

test('ungueltige Eingaben werden abgelehnt', () => {
  for (const bad of ['', null, undefined, 'morgen', '2026-02-31T08:00', '2026-13-01T08:00', '2026-12-26T25:00', '2026-12-26']) {
    assert.equal(parseLocalDateTimeToUtc(bad, BERLIN).error, 'format', String(bad));
  }
});

test('Ergebnis haengt nicht von der Systemzeitzone des Servers ab', () => {
  const prev = process.env.TZ;
  try {
    process.env.TZ = 'UTC';
    const a = parseLocalDateTimeToUtc('2026-12-26T08:00', BERLIN).iso;
    process.env.TZ = 'America/New_York';
    const b = parseLocalDateTimeToUtc('2026-12-26T08:00', BERLIN).iso;
    process.env.TZ = 'Asia/Tokyo';
    const c = parseLocalDateTimeToUtc('2026-12-26T08:00', BERLIN).iso;
    assert.equal(a, '2026-12-26T07:00:00.000Z');
    assert.equal(b, a);
    assert.equal(c, a);
  } finally {
    if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev;
  }
});

test('POST /corrections speichert die Berliner Lokalzeit als UTC und lehnt DST-Konflikte ab', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  const block = src.slice(src.indexOf("router.post('/corrections'"), src.indexOf("router.post('/corrections/:id/decision'"));
  assert.doesNotMatch(block, /new Date\(req\.body\.requestedTime\)/);
  assert.match(block, /parseLocalDateTimeToUtc\(req\.body\?\.requestedTime, TIMEZONE\)/);
  assert.match(block, /local_time_nonexistent/);
  assert.match(block, /local_time_ambiguous/);
  assert.match(block, /\[id, eventId, requestedIso, reason/);
});

test('Korrektur-Entscheidung laeuft atomar mit Zeilensperre und einmaliger Entscheidung', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  const block = src.slice(src.indexOf("router.post('/corrections/:id/decision'"), src.indexOf("// Löscht eine einzelne Buchung"));
  assert.match(block, /FOR UPDATE OF c/);
  assert.match(block, /status='pending'/);
  assert.match(block, /BEGIN/);
  assert.match(block, /COMMIT/);
  assert.match(block, /ROLLBACK/);
  assert.match(block, /time_tracking_correction_decided/);
});

test('Zeitkonten: Kontostand, Buchung und Audit in einer Transaktion, Doppelbuchung 409', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  const patch = src.slice(src.indexOf("router.patch('/time-accounts/:employeeId'"), src.indexOf("router.post('/time-accounts/:employeeId/entries'"));
  assert.match(patch, /BEGIN/);
  assert.match(patch, /COMMIT/);
  assert.match(patch, /time_tracking_time_account_updated/);
  const entries = src.slice(src.indexOf("router.post('/time-accounts/:employeeId/entries'"), src.indexOf('async function reportData'));
  assert.match(entries, /FOR UPDATE/);
  assert.match(entries, /status\(409\)\.json\(\{ error: 'Diese Zeitkontobuchung existiert bereits\.'/);
  assert.match(entries, /BEGIN/);
  assert.match(entries, /COMMIT/);
  assert.match(entries, /time_tracking_time_account_entry_created/);
});

test('Sync-Pending ist klar als nicht implementiert dokumentiert (501)', () => {
  const docs = fs.readFileSync(path.join(__dirname, '..', 'docs', 'TIME_TRACKING_IMPLEMENTATION_PLAN.md'), 'utf8');
  assert.match(docs, /sync\/pending\/:clientId/);
  assert.match(docs, /nicht implementiert|501/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  const block = src.slice(src.indexOf("router.get('/sync/pending/:clientId'"), src.indexOf('return router;'));
  assert.match(block, /status\(501\)/);
  assert.match(block, /code: 'not_implemented'/);
});
