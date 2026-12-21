// Bestätigt die geplanten Schichten als geleistet (manuelle Buchungen).
//
// Vom Betreiber ausdrücklich bestätigt:
//   - Zeitraum 01.12.2026 bis 21.12.2026
//   - alle Mitarbeiter, Schicht planmäßig geleistet
//   - keine Pausenbuchung
//   - bewusst als manuelle Buchungen mit Grund im Audit-Log
//
// Vorgehen je Schicht (chronologisch je Mitarbeiter):
//   check_in  -> break_start -> break_end -> check_out
// Die Pause hat 0 Minuten (Pausen nein), damit die Zustandsfolge des Servers
// gültig ist und die geleistete Zeit der Schicht entspricht.
// Die Zeitpunkte werden aus den Schichtzeiten abgeleitet; der Server nimmt
// sie als effective_time einer manuellen Buchung.
//
// Sicherheit: Nur die Produktionsdatenbank, Trockenlauf mit --dry-run.
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const { Client } = require('/home/xonni/WWP-NFC/node_modules/pg');

const raw = fs.readFileSync('/home/xonni/.config/wachtwerk/apleona.env', 'utf8');
const env = Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
  const i = line.indexOf('=');
  let value = line.slice(i + 1);
  if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
  return [line.slice(0, i), value];
}));

const FROM = '2026-12-01';
const TO = '2026-12-21';
const REASON = 'Nachträgliche Bestätigung laut Dienstplan (vom Betreiber bestätigt)';
const DRY_RUN = process.argv.includes('--dry-run');

// Schichtdatum als Kalendertag (DATE-Spalte kommt als Zeitstempel der Firmenzeit).
function shiftDay(value) {
  if (value instanceof Date) {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', dateStyle: 'short' })
      .format(value);
  }
  return String(value).slice(0, 10);
}

function at(day, hms) {
  // Lokale Berliner Zeit als ISO mit Zeitzonenversatz.
  const [h, m] = String(hms).split(':').map(Number);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(`${day}T12:00:00Z`));
  const offset = parts.find((p) => p.type === 'hour') ? null : null;
  // Einfacher und verlässlicher: Datum + Uhrzeit als lokale Zeit konstruieren.
  const local = new Date(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`);
  const utc = new Date(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
  // Versatz der Zeitzone zum Zeitpunkt des Tages bestimmen.
  const berlin = new Date(new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'medium'
  }).format(utc).replace(' ', 'T'));
  const diff = berlin.getTime() - utc.getTime();
  return new Date(local.getTime() - diff).toISOString();
}

(async () => {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    const { rows: shifts } = await client.query(
      `SELECT id, employee_id, site_id, date, start_time, end_time
         FROM shifts
        WHERE date BETWEEN $1::date AND $2::date AND employee_id IS NOT NULL
        ORDER BY employee_id, date, start_time`, [FROM, TO]);
    const device = (await client.query(
      "SELECT id, site_id FROM time_tracking_devices WHERE security_status='active' ORDER BY last_seen_at DESC NULLS LAST LIMIT 1")).rows[0];
    const tags = new Map((await client.query('SELECT id, employee_id FROM time_tracking_tags')).rows.map((t) => [t.employee_id, t.id]));
    console.log('Schichten:', shifts.length, '| Terminal:', device?.id?.slice(0, 12), '| Ausweise:', tags.size);

    let planned = 0;
    let skipped = [];
    const operations = [];
    // Erneuter Lauf: Schichten, die schon Buchungen haben, nicht doppelt buchen.
    const bookedShifts = new Set((await client.query(
      'SELECT DISTINCT shift_id FROM time_tracking_events WHERE shift_id IS NOT NULL')).rows.map((r) => r.shift_id));
    for (const shift of shifts) {
      if (bookedShifts.has(shift.id)) {
        skipped.push([shift.employee_id, shift.id, 'bereits gebucht']);
        continue;
      }
      const tagId = tags.get(shift.employee_id);
      if (!tagId) { skipped.push([shift.employee_id, shift.id, 'kein Ausweis']); continue; }
      if (!device || device.site_id !== shift.site_id) { skipped.push([shift.employee_id, shift.id, 'kein Terminal am Objekt']); continue; }
      const day = shiftDay(shift.date);
      const [sh, sm] = String(shift.start_time).split(':').map(Number);
      const [eh, em] = String(shift.end_time).split(':').map(Number);
      const overnight = eh * 60 + em <= sh * 60 + sm;
      const endDay = overnight
        ? new Date(new Date(`${day}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10)
        : day;
      const startIso = at(day, shift.start_time);
      const endIso = at(endDay, shift.end_time);
      // Noch nicht beendete Schichten nicht bestätigen: Sie sind nicht
      // vollständig geleistet und würden sonst in die Zukunft gebucht.
      if (new Date(endIso).getTime() > Date.now()) {
        skipped.push([shift.employee_id, shift.id, 'Schicht noch nicht beendet']);
        continue;
      }
      const steps = [
        ['check_in', startIso],
        ['break_start', startIso],
        ['break_end', startIso],
        ['check_out', endIso]
      ];
      for (const [eventType, iso] of steps) operations.push({ shift, eventType, iso });
      planned += (new Date(endIso) - new Date(startIso)) / 3600000;
    }
    console.log('Buchungen:', operations.length, '| geplante Stunden:', planned.toFixed(1));
    console.log('übersprungen:', skipped.length, skipped.slice(0, 3));
    if (DRY_RUN) { console.log('Trockenlauf – nichts geschrieben.'); return; }

    // Vorher-Stand der Ereignisse merken.
    const before = (await client.query('SELECT count(*)::int AS n FROM time_tracking_events')).rows[0].n;
    await client.query('BEGIN');
    try {
      let booked = 0;
      for (const op of operations) {
        const { shift, eventType, iso } = op;
        const id = crypto.randomUUID();
        const operationId = 'manual-confirm-' + id;
        const hash = crypto.createHash('sha256').update(operationId).digest('hex');
        const stateAfter = { check_in: 'checked_in', break_start: 'on_break', break_end: 'checked_in', check_out: 'checked_out' }[eventType];
        await client.query(
          `INSERT INTO time_tracking_events
             (id,operation_id,payload_hash,sequence_no,employee_id,site_id,shift_id,device_id,tag_id,event_type,client_time,server_time,effective_time,state_after,status,source)
           VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,$8,$9,$10,$11,$10,$12,'accepted','manual_entry')`,
          [id, operationId, hash, shift.employee_id, shift.site_id, shift.id, device.id, tags.get(shift.employee_id), eventType, iso, new Date().toISOString(), stateAfter]);
        await client.query(
          'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
          ['u-admin', 'time_tracking_event_manual',
           { eventId: id, employeeId: shift.employee_id, siteId: shift.site_id, shiftId: shift.id, eventType, time: iso, manualReason: REASON }]);
        booked += 1;
      }
      await client.query('UPDATE meta SET version = version + 1 WHERE id = 1');
      await client.query('COMMIT');
      console.log('gebucht:', booked, 'Ereignisse (vorher', before, ', nachher', before + booked, ')');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Fehler – alles zurückgerollt:', error.message);
      process.exitCode = 1;
    }
  } finally {
    await client.end();
  }
})();
