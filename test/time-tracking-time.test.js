'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  zonedTimeParts,
  shiftContainsTime,
  shiftDateForEvent,
  resolveShiftForTime,
  summarizeEvents,
  earlyCheckoutMinutes,
  verifyDeviceToken,
  lockEmployee,
  encryptSecret
} = require('../server/time-tracking/time-tracking-router');

const BERLIN = 'Europe/Berlin';

test('zonedTimeParts uses the app timezone and handles DST', () => {
  const winter = zonedTimeParts('2026-12-08T05:30:00Z', BERLIN);
  assert.equal(winter.date, '2026-12-08');
  assert.equal(winter.minute, 390); // 06:30 local

  const summer = zonedTimeParts('2026-07-08T05:30:00Z', BERLIN);
  assert.equal(summer.date, '2026-07-08');
  assert.equal(summer.minute, 450); // 07:30 local (CEST)

  const afterMidnight = zonedTimeParts('2026-12-08T23:30:00Z', BERLIN);
  assert.equal(afterMidnight.date, '2026-12-09');
  assert.equal(afterMidnight.minute, 30);
});

test('shift matching uses local wall time instead of UTC', () => {
  const shift = { date: '2026-12-08', start_time: '06:00', end_time: '14:00' };
  // 05:30Z is 06:30 in Berlin: inside the 06:00–14:00 shift.
  assert.equal(shiftContainsTime(shift, zonedTimeParts('2026-12-08T05:30:00Z', BERLIN)), true);
  // 13:30Z is 14:30 in Berlin: after the shift.
  assert.equal(shiftContainsTime(shift, zonedTimeParts('2026-12-08T13:30:00Z', BERLIN)), false);
});

test('night shift is summarized once on the shift start date', () => {
  const events = [
    { employee_id: 'e1', event_type: 'check_in', effective_time: '2026-12-08T21:00:00.000Z', server_time: '2026-12-08T21:00:00.000Z' },
    { employee_id: 'e1', event_type: 'break_start', effective_time: '2026-12-08T22:00:00.000Z', server_time: '2026-12-08T22:00:00.000Z' },
    { employee_id: 'e1', event_type: 'break_end', effective_time: '2026-12-08T22:30:00.000Z', server_time: '2026-12-08T22:30:00.000Z' },
    { employee_id: 'e1', event_type: 'check_out', effective_time: '2026-12-09T01:00:00.000Z', server_time: '2026-12-09T01:00:00.000Z' }
  ];
  const shifts = [{ employeeId: 'e1', date: '2026-12-08', start: '22:00', end: '06:00' }];

  const summary = summarizeEvents(events, shifts, BERLIN);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].date, '2026-12-08');
  assert.equal(summary[0].breakMinutes, 30);
  assert.equal(summary[0].workedMinutes, 210);
  assert.equal(summary[0].plannedMinutes, 480);
  assert.equal(summary[0].status, 'closed');
});

test('shiftContainsTime accepts database Date rows and start/end fallbacks', () => {
  const shift = { date: new Date('2026-12-08T00:00:00Z'), start: '06:00', end: '14:00' };
  assert.equal(shiftContainsTime(shift, zonedTimeParts('2026-12-08T05:30:00Z', BERLIN)), true);
  assert.equal(shiftContainsTime(shift, zonedTimeParts('2026-12-08T13:30:00Z', BERLIN)), false);
});

test('night shift is matched at its real calendar day despite the driver Date value', () => {
  // PostgreSQL liefert die DATE-Spalte als Zeitstempel: 20.12. ist als
  // 2026-12-19T23:00Z gespeichert. Früher wurde daraus der 19.12., wodurch
  // Nachtschichten ab 18:00 nicht erkannt wurden (Buchung abgelehnt).
  const shift = { date: new Date('2026-12-19T23:00:00Z'), start_time: '18:00', end_time: '06:00' };
  // 21:00 Berliner Zeit am 20.12.
  assert.equal(shiftContainsTime(shift, zonedTimeParts('2026-12-20T20:00:00Z', BERLIN)), true);
  // 02:00 Berliner Zeit am 21.12. (Fortsetzung der Nachtschicht)
  assert.equal(shiftContainsTime(shift, zonedTimeParts('2026-12-21T01:00:00Z', BERLIN)), true);
  // 10:00 Berliner Zeit am 20.12. (vor der Schicht)
  assert.equal(shiftContainsTime(shift, zonedTimeParts('2026-12-20T09:00:00Z', BERLIN)), false);
});

test('shift end time is still detected for a running night shift', () => {
  // Die Endzeit-Berechnung nutzt dasselbe Datumsfeld; vor der Korrektur lag
  // das Datum einen Tag zu früh und die Schicht endete scheinbar schon gestern.
  // 21:00 Berliner Zeit, Schicht 18:00–06:00: noch 9 Stunden bis zum Ende.
  const shift = { date: new Date('2026-12-19T23:00:00Z'), start_time: '18:00', end_time: '06:00' };
  assert.equal(earlyCheckoutMinutes(shift, '2026-12-20T20:00:00Z', BERLIN), 540);
});

test('resolveShiftForTime handles DB dates, night shifts and ambiguity', () => {
  const shifts = [
    { id: 'day', employee_id: 'e1', site_id: 'o1', date: new Date('2026-12-08T00:00:00Z'), start_time: '06:00', end_time: '14:00' },
    { id: 'night', employee_id: 'e1', site_id: 'o1', date: new Date('2026-12-08T00:00:00Z'), start_time: '22:00', end_time: '06:00' }
  ];
  // 06:30 local on Dec 8 -> day shift
  assert.equal(resolveShiftForTime(shifts, 'e1', 'o1', '2026-12-08T05:30:00Z', BERLIN), 'day');
  // 01:30 local on Dec 9 -> night shift that started on Dec 8
  assert.equal(resolveShiftForTime(shifts, 'e1', 'o1', '2026-12-09T00:30:00Z', BERLIN), 'night');
  // 16:00 local on Dec 8 -> outside every shift
  assert.equal(resolveShiftForTime(shifts, 'e1', 'o1', '2026-12-08T15:00:00Z', BERLIN), null);
  // Another site -> no match
  assert.equal(resolveShiftForTime(shifts, 'e1', 'other', '2026-12-08T05:30:00Z', BERLIN), null);
  // Overlapping shifts -> ambiguous instead of guessing
  const overlapping = [...shifts, { id: 'late', employee_id: 'e1', site_id: 'o1', date: '2026-12-08', start_time: '12:00', end_time: '20:00' }];
  assert.equal(resolveShiftForTime(overlapping, 'e1', 'o1', '2026-12-08T11:00:00Z', BERLIN), 'ambiguous');
});

test('a check-in at 18:00 resolves to the current night shift, not the next one', () => {
  // Exakt der Karakus-Fall: 18:00 Berlin am 20.12., Schichten 20.12 und 21.12.
  // Die DATE-Spalten liegen als 2026-12-19T23:00Z bzw. 2026-12-20T23:00Z vor.
  const shifts = [
    { id: 's20', employee_id: 'e1', site_id: 'o1', date: new Date('2026-12-19T23:00:00Z'), start_time: '18:00', end_time: '06:00' },
    { id: 's21', employee_id: 'e1', site_id: 'o1', date: new Date('2026-12-20T23:00:00Z'), start_time: '18:00', end_time: '06:00' }
  ];
  assert.equal(resolveShiftForTime(shifts, 'e1', 'o1', '2026-12-20T17:00:00.000Z', BERLIN), 's20');
});

test('summarizeEvents accepts start_time/end_time shift rows', () => {
  const events = [
    { employee_id: 'e2', event_type: 'check_in', effective_time: '2026-12-08T05:00:00.000Z', server_time: '2026-12-08T05:00:00.000Z' },
    { employee_id: 'e2', event_type: 'check_out', effective_time: '2026-12-08T13:00:00.000Z', server_time: '2026-12-08T13:00:00.000Z' }
  ];
  const shifts = [{ employeeId: 'e2', date: '2026-12-08', start_time: '06:00', end_time: '14:00' }];

  const summary = summarizeEvents(events, shifts, BERLIN);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].workedMinutes, 480);
});

test('device token verification rejects missing and malformed tokens', async () => {
  const settingsSecret = 'test-settings-secret';
  const encrypted = encryptSecret('device-secret', settingsSecret);
  let queries = 0;
  let legacyAllowed = true;
  const client = {
    query: async () => {
      queries += 1;
      return { rows: [{ id: 'd1', registration_secret_enc: encrypted, legacy_auth_allowed: legacyAllowed }] };
    }
  };

  assert.equal(await verifyDeviceToken(client, 'd1', '', settingsSecret), false);
  assert.equal(queries, 0, 'missing token must not touch the database');

  assert.equal(await verifyDeviceToken(client, 'd1', 'x', settingsSecret), false);
  assert.equal(queries, 1);

  assert.equal(await verifyDeviceToken(client, 'd1', 'device-secret', settingsSecret), true);
  assert.equal(queries, 2);

  legacyAllowed = false;
  assert.equal(await verifyDeviceToken(client, 'd1', 'device-secret', settingsSecret), false);
  assert.equal(queries, 3, 'devices without the explicit legacy-compatibility flag must reject HMAC');
});

test('lockEmployee takes a row lock before reading the latest event', async () => {
  const queries = [];
  const client = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    }
  };

  await lockEmployee(client, 'e1');
  assert.equal(queries.length, 1);
  assert.match(queries[0].sql, /FOR UPDATE/i);
  assert.deepEqual(queries[0].params, ['e1']);
});

test('terminal and web event paths lock the employee before reading state', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'),
    'utf8'
  );

  const terminal = source.slice(
    source.indexOf('async function processTerminalEvent'),
    source.indexOf("router.post('/terminal/events/book'")
  );
  assert.ok(terminal.indexOf('lockEmployee(client, tag.employee_id)') > -1);
  assert.ok(terminal.indexOf('lockEmployee(client, tag.employee_id)') < terminal.indexOf('const previous = await latestEvent'));

  const web = source.slice(
    source.indexOf('async function processEvent'),
    source.indexOf("router.post('/events/check-in'")
  );
  assert.ok(web.indexOf('lockEmployee(client, employeeId)') > -1);
  assert.ok(web.indexOf('lockEmployee(client, employeeId)') < web.indexOf('const previous = await latestEvent'));
});