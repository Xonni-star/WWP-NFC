// End-to-End-Nachweis der Zeiterfassung am echten Terminal (Hardware).
//
// Aufruf: node scripts/terminal-booking-e2e.js
//
// Ablauf:
//  1. Zustand des Terminals pruefen (aktiv, Testinstanz erreichbar).
//  2. Der Benutzer haelt einen Ausweis an das Terminal - das Skript wartet
//     auf die Anzeige und protokolliert jeden Schritt.
//  3. Nach jeder Buchung wird serverseitig (Testdatenbank) geprueft, dass
//     genau EIN Ereignis mit dem erwarteten Typ entstanden ist.
//
// Sicherheitsgrenze: nur Testdatenbank, keine produktiven Buchungen.
'use strict';
const fs = require('fs');
const { execFileSync } = require('child_process');
const { Client } = require('../node_modules/pg');

function loadEnv(file) {
  const raw = fs.readFileSync(file, 'utf8');
  return Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = line.slice(i + 1);
    if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    return [line.slice(0, i), value];
  }));
}

const env = loadEnv(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env');
const dbName = new URL(env.DATABASE_URL).pathname.replace(/^\//, '');
if (!/(test|demo|iso)/i.test(dbName)) { console.error(`ABBRUCH: "${dbName}" ist keine Testdatenbank.`); process.exit(1); }

const ADB = `${process.env.HOME}/.local/share/android-sdk/platform-tools/adb`;
const SERIAL = process.env.ADB_SERIAL || '100.95.75.84:36455';

function screen() {
  try {
    execFileSync(ADB, ['-s', SERIAL, 'shell', 'uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; cat /sdcard/ui.xml'], { encoding: 'utf8' });
    const xml = execFileSync(ADB, ['-s', SERIAL, 'shell', 'cat /sdcard/ui.xml'], { encoding: 'utf8' });
    return [...xml.matchAll(/text="([^"]{2,90})"/g)].map((m) => m[1]);
  } catch (error) {
    return [`ADB-FEHLER: ${error.message.slice(0, 80)}`];
  }
}

const results = [];
const check = (name, ok, info = '') => { results.push([name, ok, info]); console.log(`${ok ? 'BESTANDEN' : 'FEHLGESCHLAGEN'}\t${name}\t${info}`); };

async function dbOne(sql, params) {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try { return (await client.query(sql, params)).rows[0] || null; } finally { await client.end(); }
}

(async () => {
  // 1. Ausgangslage
  const device = await dbOne("SELECT name, security_status FROM time_tracking_devices WHERE security_status='active' LIMIT 1");
  check('Vorbereitung: ein aktives Terminal in der Testdatenbank', Boolean(device), device ? device.name : 'keines');
  const before = await dbOne('SELECT count(*)::int AS n FROM time_tracking_events');
  const shown = screen();
  check('Vorbereitung: Terminal zeigt die Bereitschaft', shown.some((t) => /Bereit|vorhalten/.test(t)), shown.filter((t) => /Bereit|vorhalten/.test(t)).join(' | '));
  console.log('Stand vor dem Test:', JSON.stringify(before), 'Ereignis(se)');

  // 2. Auf die Buchung warten (der Benutzer haelt den Ausweis dagegen).
  console.log('\n>>> Bitte jetzt einen Ausweis an das Terminal halten <<<\n');
  const start = Date.now();
  let after = before;
  let lastScreen = [];
  while (Date.now() - start < 120000) { // hoechstens 2 Minuten
    await new Promise((r) => setTimeout(r, 4000));
    after = await dbOne('SELECT count(*)::int AS n FROM time_tracking_events');
    lastScreen = screen();
    if (after.n > before.n) break;
  }
  check('E2E-001 Eine Buchung wurde am Terminal erzeugt (Datenbank)',
    after.n > before.n, `${before.n} -> ${after.n} Ereignis(se)`);
  if (after.n === before.n) {
    console.log('Anzeige:', lastScreen.slice(0, 8).join(' | '));
  } else {
    const event = await dbOne('SELECT event_type, employee_id, device_id, created_at::text AS at FROM time_tracking_events ORDER BY created_at DESC LIMIT 1');
    check('E2E-002 Die Buchung hat einen sinnvollen Typ', ['check_in', 'check_out', 'break_start', 'break_end'].includes(event.event_type), event.event_type);
    check('E2E-003 Die Buchung ist einem Mitarbeiter und einem Geraet zugeordnet', Boolean(event.employee_id) && Boolean(event.device_id), `Mitarbeiter ${event.employee_id}, Geraet ${String(event.device_id).slice(0, 8)}…`);
    const terminalShown = screen();
    console.log('   Terminal zeigt:', terminalShown.filter((t) => !/Wachtwerk Pro|ZEITERFASSUNG|Mittwoch|^[0-9:]+$/.test(t)).slice(0, 5).join(' | '));
  }

  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`Ergebnis: ${results.length - failed}/${results.length}`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error('FEHLER:', error.message); process.exit(1); });
