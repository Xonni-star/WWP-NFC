// Importiert den Januar-2027-Dienstplan der Kooperativen Leitstellen.
//
// Zuordnung (vom Betreiber bestätigt):
//   GT/GN  -> Polizei-Leitstelle, GT 06:00-18:00, GN 18:00-06:00
//   NT/NN  -> Feuerwehr-Leitstelle, NT 06:00-18:00, NN 18:00-06:00
//   RD     -> Feuerwehr-Leitstelle, Revierdienst 21:00-07:00
//   U      -> Abwesenheit "Urlaub"
//   F, -   -> kein Dienst
//
// Vorher werden die vorhandenen Januar-Platzhalter ersetzt.
// Trockenlauf mit --dry-run.
'use strict';
const fs = require('fs');
const path = require('path');
const { Client } = require('/home/xonni/WWP-NFC/node_modules/pg');
const XLSX = require('/tmp/xlsx-read/node_modules/xlsx');

const FILE = '/home/xonni/.hermes/profiles/hompage/attachments/web-fdf7ee4d9f52aeac-BIM-Kooperative-Leitstellen-2027-Januar-V1.xlsx';
const POLICE_SITE = 's-mxu9ooqz-t6z1';
const FIRE_SITE = 's-mxu9oor1-1szd';
const YEAR = 2027;
const MONTH = 1; // Januar (Tag n steht in Spalte n+3)
const DRY_RUN = process.argv.includes('--dry-run');

const raw = fs.readFileSync('/home/xonni/.config/wachtwerk/apleona.env', 'utf8');
const env = Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
  const i = line.indexOf('=');
  let value = line.slice(i + 1);
  if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
  return [line.slice(0, i), value];
}));

// Dienste: Kürzel -> Zeiten und Objekt.
const CODES = {
  GT: { site: POLICE_SITE, start: '06:00:00', end: '18:00:00', label: 'Tagdienst' },
  GN: { site: POLICE_SITE, start: '18:00:00', end: '06:00:00', label: 'Nachtdienst' },
  NT: { site: FIRE_SITE, start: '06:00:00', end: '18:00:00', label: 'Tagdienst' },
  NN: { site: FIRE_SITE, start: '18:00:00', end: '06:00:00', label: 'Nachtdienst' },
  RD: { site: FIRE_SITE, start: '21:00:00', end: '07:00:00', label: 'Revierdienst' }
};

const wb = XLSX.readFile(FILE);
const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });

// Personen aus dem Plan: Personalnummer, Name, Dienste je Tag.
const planned = [];
for (const row of rows) {
  const number = String(row[0] || '').trim();
  const name = String(row[2] || '').trim();
  // Personalnummer darf fehlen (im Plan steht dann "-"): die Person wird
  // trotzdem erfasst und später über den Nachnamen zugeordnet.
  const hasNumber = /^\d+$/.test(number);
  if ((number && !hasNumber && number !== '-') || !name.includes(',')) continue;
  // Spaltenaufbau: 0 Personalnummer, 1 Anrede, 2 Name, 3 = Tag 1, 4 = Tag 2, ...
  // (die Kopfzeile beginnt mit den Wochentagen direkt nach dem Namen)
  const days = {};
  for (let day = 1; day <= 31; day += 1) {
    const value = String(row[day + 2] || '').trim();
    if (value) days[day] = value;
  }
  planned.push({ number, name, days });
}

(async () => {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    // Zuordnung: zuerst Personalnummer, sonst der Nachname - im Plan stehen
    // einzelne Zeilen ohne Personalnummer (nur "-"), z. B. Kügler.
    const employees = (await client.query("SELECT id, data->>'number' AS number, data->>'last' AS last FROM employees")).rows;
    const byNumber = new Map(employees.map((e) => [String(e.number).trim(), e.id]));
    const normalizeName = (name) => String(name || '').toLowerCase()
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
      .replace(/[^a-z]/g, '');
    const byName = new Map(employees.map((e) => [normalizeName(e.last), e.id]));

    const shifts = [];
    const absences = [];
    const unknownCodes = new Map();
    const missingEmployees = [];
    for (const person of planned) {
      const lastName = person.name.split(',')[0].trim();
      const employeeId = byNumber.get(person.number) || byName.get(normalizeName(lastName));
      if (!employeeId) { missingEmployees.push(`${person.number} ${person.name}`); continue; }
      for (const [dayText, code] of Object.entries(person.days)) {
        const day = Number(dayText);
        const date = `${YEAR}-${String(MONTH).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        if (code === 'U') { absences.push({ employeeId, date }); continue; }
        if (code === 'F' || code === '-') continue;
        const service = CODES[code];
        if (!service) { unknownCodes.set(code, (unknownCodes.get(code) || 0) + 1); continue; }
        shifts.push({ employeeId, siteId: service.site, date, ...service, code });
      }
    }
    const bySite = {};
    for (const s of shifts) bySite[s.siteId] = (bySite[s.siteId] || 0) + 1;
    console.log('Personen:', planned.length, '| Schichten:', shifts.length, '| Urlaubstage:', absences.length);
    console.log('je Objekt:', JSON.stringify(bySite));
    console.log('je Kürzel:', JSON.stringify(shifts.reduce((a, s) => (a[s.code] = (a[s.code] || 0) + 1, a), {})));
    if (unknownCodes.size) console.log('unbekannte Kürzel:', JSON.stringify([...unknownCodes]));
    if (missingEmployees.length) console.log('nicht zugeordnet:', missingEmployees.join(' | '));

    if (DRY_RUN) { console.log('Trockenlauf – nichts geschrieben.'); return; }

    await client.query('BEGIN');
    try {
      const removedShifts = await client.query(
        "DELETE FROM shifts WHERE date >= $1::date AND date < $2::date",
        [`${YEAR}-01-01`, `${YEAR}-02-01`]);
      const removedAbsences = await client.query(
        "DELETE FROM absences WHERE date >= $1::date AND date < $2::date",
        [`${YEAR}-01-01`, `${YEAR}-02-01`]);
      let inserted = 0;
      for (const s of shifts) {
        const id = `sh-jan27-${s.employeeId}-${s.date}-${s.code}`;
        // Die Schichtangaben liegen vollständig im JSONB-Feld `data`
        // (daraus liest der Server den Zustand) – nicht nur die Spalten.
        const record = {
          id,
          siteId: s.siteId,
          date: s.date,
          start: s.start.slice(0, 5),
          end: s.end.slice(0, 5),
          employeeId: s.employeeId,
          code: s.code,
          label: `${s.code} ${s.label}`,
          note: 'Aus BIM-Dienstplan 01/2027 (Excel)',
          source: 'januar-import-2027'
        };
        await client.query(
          `INSERT INTO shifts (id, site_id, date, start_time, end_time, employee_id, data)
           VALUES ($1,$2,$3::date,$4,$5,$6,$7)
           ON CONFLICT (id) DO NOTHING`,
          [id, s.siteId, s.date, s.start, s.end, s.employeeId, record]);
        inserted += 1;
      }
      for (const a of absences) {
        const id = `abs-jan27-${a.employeeId}-${a.date}`;
        // Die Abwesenheitstabelle speichert die Angaben im JSONB-Feld `data`.
        await client.query(
          `INSERT INTO absences (id, employee_id, date, data)
           VALUES ($1,$2,$3::date,$4)
           ON CONFLICT (id) DO NOTHING`,
          // Vollstaendiger Datensatz: der Server liest Abwesenheiten aus `data`.
          [id, a.employeeId, a.date,
           { id, employeeId: a.employeeId, date: a.date, type: 'Urlaub', note: 'Januar-Dienstplan 2027' }]);
      }
      await client.query('UPDATE meta SET version = version + 1 WHERE id = 1');
      await client.query('COMMIT');
      console.log('entfernte Platzhalter:', removedShifts.rowCount, '| entfernte Abwesenheiten:', removedAbsences.rowCount);
      console.log('angelegte Schichten:', inserted, '| Urlaubstage:', absences.length);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Fehler – alles zurückgerollt:', error.message);
      process.exitCode = 1;
    }
  } finally {
    await client.end();
  }
})();
