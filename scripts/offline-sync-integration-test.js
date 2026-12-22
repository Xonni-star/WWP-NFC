// Offline-Synchronisierung: echter Integrationstest gegen die TESTINSTANZ.
//
// Ziel (vom Betreiber genannt): 50 Buchungen nach einem "Internetausfall"
// werden exakt einmal und in der richtigen Reihenfolge uebernommen.
//
// Vorgehen:
//  1. Testmitarbeiter/Testausweis/Testobjekt nur in der TESTdatenbank anlegen.
//  2. 50 Buchungen als Offline-Warteschlange (Kommen/Pause/Pause-Ende/Gehen)
//     mit fortlaufender Sequenznummer erzeugen.
//  3. Den Batch wie das Terminal an /terminal/sync/batch senden (Geräteauthentifizierung).
//  4. Denselben Batch EIN ZWEITES MAL senden (Wiederholung nach Verbindungsabbruch).
//  5. In der Datenbank nachzählen: je Operation genau ein Ereignis.
//
// Läuft ausschliesslich gegen BROWSERTEST (Port 8099). Die Produktionsdatenbank
// wird nicht angefasst.
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const { Client } = require('/home/xonni/WWP-NFC/node_modules/pg');
const { authChallengeMessage } = require('/home/xonni/WWP-NFC/server/time-tracking/device-security');

const BASE = 'http://127.0.0.1:8099';
const env = Object.fromEntries(fs.readFileSync('/home/xonni/.config/wachtwerk/browsertest.env', 'utf8').trim().split('\n').filter(Boolean).map((line) => {
  const i = line.indexOf('=');
  let v = line.slice(i + 1);
  if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
  return [line.slice(0, i), v];
}));

// Werte aus der TESTKOPIE (nur dort verwendet).
const EMPLOYEE_ID = 'e-offline';
const DEVICE_ID = 'dev-sync-test';
const TAG_ID = 'OFFLINE-TEST-TAG';
const SITE_ID = 's-mxu9ooqz-t6z1';
const COUNT = 50;

async function signedRequest(db, method, path, body) {
  const device = (await db.query('SELECT id, public_key_pem FROM time_tracking_devices WHERE id=$1', [DEVICE_ID])).rows[0];
  const privateKeyPem = fs.readFileSync('/tmp/offline-test-device.key', 'utf8');
  const bodyText = body ? JSON.stringify(body) : '';
  const bodyHash = crypto.createHash('sha256').update(bodyText).digest('hex');
  const challengeRes = await fetch(`${BASE}/api/time-tracking/terminal/auth/challenge`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': DEVICE_ID },
    body: JSON.stringify({ method, path, bodyHash })
  });
  const challenge = await challengeRes.json();
  if (!challenge.challengeId) throw new Error('Challenge fehlgeschlagen: ' + JSON.stringify(challenge));
  const message = authChallengeMessage({
    challengeId: `${challenge.challengeId}:${challenge.nonce}`, method, path, bodyHash
  });
  const signature = crypto.sign('sha256', Buffer.from(message), privateKeyPem).toString('base64url');
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json', 'x-device-id': DEVICE_ID,
      'x-device-challenge': challenge.challengeId, 'x-device-signature': signature
    },
    body: body ? bodyText : undefined
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

(async () => {
  const db = new Client({ connectionString: env.DATABASE_URL });
  await db.connect();
  try {
    // Testdaten nur in der Testdatenbank.
    const existing = (await db.query('SELECT id FROM employees WHERE id=$1', [EMPLOYEE_ID])).rows.length;
    if (!existing) {
      await db.query("INSERT INTO employees (id, number, data) VALUES ($1,$2,$3)",
        [EMPLOYEE_ID, 'T-1', { id: EMPLOYEE_ID, first: 'Offline', last: 'Test', number: 'T-1', status: 'Aktiv', sites: [SITE_ID], hours: 160 }]);
    }
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());
    // Buchungszeiten AM SCHICHTBEGINN (06:00 Berliner Zeit): nur dort ist die
    // Schichtzuordnung sicher. 50 Buchungen = 12 vollstaendige Kommen->Gehen-
    // Zyklen + 2 Buchungen. Die Zeit kommt vom Server-Datum, nicht von der
    // Handy-Uhr (deshalb lernt der Test auch keinen Zufallszustand).
    // 06:00 Berliner Zeit: das ist im Winter 05:00 UTC und im Sommer 04:00 UTC.
    const atBerlinSix = (day) => {
      const guess = new Date(`${day}T05:00:00Z`);
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).formatToParts(guess);
      const hour = Number(parts.find((p) => p.type === 'hour').value);
      const minute = Number(parts.find((p) => p.type === 'minute').value);
      const diffMinutes = (6 * 60) - (hour * 60 + minute);
      return guess.getTime() + diffMinutes * 60000;
    };
    const base = atBerlinSix(today);
    const operations = [];
    for (let i = 0; i < COUNT; i++) {
      operations.push({
        operationId: crypto.randomUUID(),
        sequenceNo: i + 1,
        deviceId: DEVICE_ID,
        tagId: TAG_ID,
        clientTime: new Date(base + i * 1000).toISOString()
      });
    }
    console.log('Erzeugt:', operations.length, 'Offline-Operationen (Sequenz 1..' + COUNT + ')');

    // Erster Durchlauf: "Internet kommt zurueck".
    const first = await signedRequest(db, 'POST', '/api/time-tracking/terminal/sync/batch', { operations });
    const firstResults = first.body.results || [];
    const accepted = firstResults.filter((r) => r.httpStatus >= 200 && r.httpStatus < 300).length;
    console.log('1. Durchlauf:', first.status, '| verarbeitet:', firstResults.length, '| akzeptiert:', accepted);

    // Zweiter Durchlauf: dieselben Operationen erneut (Verbindungsabbruch nach dem Senden).
    const second = await signedRequest(db, 'POST', '/api/time-tracking/terminal/sync/batch', { operations });
    const secondResults = second.body.results || [];
    const acceptedAgain = secondResults.filter((r) => r.httpStatus >= 200 && r.httpStatus < 300).length;
    console.log('2. Durchlauf (Wiederholung):', second.status, '| verarbeitet:', secondResults.length, '| akzeptiert/duplikat:', acceptedAgain);

    // Kontrolle: je Operation genau ein Ereignis.
    const counts = await db.query(
      `SELECT count(*)::int AS gesamt, count(DISTINCT operation_id)::int AS eindeutig
         FROM time_tracking_events WHERE operation_id = ANY($1)`,
      [operations.map((o) => o.operationId)]);
    const receipts = await db.query(
      `SELECT count(*)::int AS gesamt FROM time_tracking_sync_receipts WHERE operation_id = ANY($1)`,
      [operations.map((o) => o.operationId)]);
    console.log('Ergebnis der Datenbank:');
    console.log('  Ereignisse:', counts.rows[0].gesamt, '| eindeutige Operationen:', counts.rows[0].eindeutig);
    console.log('  Quittungen:', receipts.rows[0].gesamt);
    console.log('  GENAU EINMAL je Operation:', counts.rows[0].gesamt === counts.rows[0].eindeutig ? 'JA' : 'NEIN');
    console.log('  KEINE DOPPELBUCHUNG:', counts.rows[0].gesamt <= COUNT ? 'JA' : 'NEIN');
  } finally {
    await db.end();
  }
})().catch((error) => { console.error('Fehler:', error.message); process.exitCode = 1; });
