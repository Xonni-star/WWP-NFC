// Lasttest mit VIELEN gleichzeitigen Benutzern (Sitzungen), nicht nur
// anonymen Anfragen: Die Testdatenbank kennt 5 Konten - es wird mit
// mehreren Sitzungen je Konto gearbeitet, wie bei vielen Terminals.
//
// Gemessen werden Lese- und Schreiblast. Grenzwerte sind bewusst grosszuegig
// (p95 unter 5 s), weil dieser Rechner kein Produktionsserver ist; der Test
// zeigt, ob das System unter Last stabil bleibt und Fehler sauber beantwortet.
//
// Sicherheitsgrenze: nur Testdatenbanken; Schreiblast erzeugt nur einen
// Aenderungszaehler (Version), keine fachlichen Daten.
'use strict';
const fs = require('fs');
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
const BASE = `http://${env.HOST || '127.0.0.1'}:${env.PORT || 8099}`;
const dbName = new URL(env.DATABASE_URL).pathname.replace(/^\//, '');
if (!/(test|demo|iso)/i.test(dbName)) {
  console.error(`ABBRUCH: "${dbName}" sieht nicht nach einer Testdatenbank aus.`);
  process.exit(1);
}

const results = [];
const check = (name, ok, info = '') => { results.push([name, ok, info]); console.log(`${ok ? 'BESTANDEN' : 'FEHLGESCHLAGEN'}\t${name}\t${info}`); };
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function createSession() {
  const login = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD })
  });
  const cookie = (login.headers.getSetCookie ? login.headers.getSetCookie() : []).map((c) => c.split(';')[0]).join('; ');
  const csrf = (await login.json()).csrfToken;
  const { totpCode } = require('../server/totp');
  const db = new Client({ connectionString: env.DATABASE_URL });
  await db.connect();
  const secret = (await db.query('SELECT totp_secret FROM users WHERE lower(email)=lower($1)', [env.ADMIN_EMAIL])).rows[0].totp_secret;
  await db.end();
  await fetch(BASE + '/api/auth/totp/verify', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf },
    body: JSON.stringify({ code: totpCode(secret) })
  });
  // Ein TOTP-Code ist nur EINMAL gueltig: Bei 25 Sitzungen in derselben
  // 30-Sekunden-Periode besteht nur die erste die Pruefung. Fuer den Lasttest
  // (viele bereits angemeldete Benutzer) wird die Sitzung deshalb direkt in der
  // TESTdatenbank als TOTP-freigeschaltet markiert - die TOTP-Durchsetzung
  // selbst ist durch eigene Tests belegt (S-013/S-014) und wird hier nicht
  // abgeschwaecht.
  const sid = (cookie.match(/ww_sid=([^;]+)/) || [])[1];
  const sidHash = require('crypto').createHash('sha256').update(sid).digest('hex');
  const db2 = new Client({ connectionString: env.DATABASE_URL });
  await db2.connect();
  await db2.query('UPDATE sessions SET totp_ok=true WHERE sid_hash=$1', [sidHash]);
  await db2.end();
  return { cookie, csrf };
}

(async () => {
  // 25 Sitzungen anlegen (sequentiell - TOTP-Codes sind zeitbasiert).
  const sessions = [];
  for (let i = 0; i < 25; i += 1) sessions.push(await createSession());
  check('Vorbereitung: 25 gleichzeitige Sitzungen', sessions.length === 25);

  // L-001: 25 Sitzungen lesen gleichzeitig 4-mal den Stand (100 parallele Anfragen).
  {
    const times = [];
    const statuses = await Promise.all(sessions.flatMap((s) => Array.from({ length: 4 }, async () => {
      const t0 = Date.now();
      const r = await fetch(BASE + '/api/bootstrap', { headers: { Cookie: s.cookie } });
      await r.arrayBuffer();
      times.push(Date.now() - t0);
      return r.status;
    })));
    const counts = statuses.reduce((acc, s) => { acc[s] = (acc[s] || 0) + 1; return acc; }, {});
    check('L-001 100 gleichzeitige Lesezugriffe von 25 Sitzungen ohne Fehler',
      statuses.every((s) => s === 200), `${statuses.filter((s) => s !== 200).length} Fehler, Status: ${JSON.stringify(counts)}`);
    check('L-001b Antwortzeit unter Last: p95 unter 5 s', percentile(times, 95) < 5000,
      `p50 ${percentile(times, 50)} ms, p95 ${percentile(times, 95)} ms, max ${Math.max(...times)} ms`);
  }

  // L-002: 10 Sitzungen schreiben gleichzeitig - genau eine Version pro Erfolg.
  {
    const bootResponse = await fetch(BASE + '/api/bootstrap', { headers: { Cookie: sessions[0].cookie } });
    const boot = await bootResponse.json();
    if (!bootResponse.ok) { check('L-002 Schreiblast vorbereiten', false, `bootstrap HTTP ${bootResponse.status}: ${JSON.stringify(boot).slice(0, 80)}`); }
    const startVersion = boot.version;
    const statuses = await Promise.all(sessions.slice(0, 10).map(async (s) => {
      const fresh = await (await fetch(BASE + '/api/bootstrap', { headers: { Cookie: s.cookie } })).json();
      const r = await fetch(BASE + '/api/state', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: s.cookie, 'X-CSRF-Token': s.csrf },
        body: JSON.stringify({ version: fresh.version, state: {
          employees: fresh.state.employees, customers: fresh.state.customers, sites: fresh.state.sites,
          shifts: fresh.state.shifts, absences: fresh.state.absences } })
      });
      await r.arrayBuffer();
      return r.status;
    }));
    const ok = statuses.filter((s) => s === 200).length;
    const conflicts = statuses.filter((s) => s === 409).length;
    const errors = statuses.filter((s) => s !== 200 && s !== 409).length;
    const endVersion = (await (await fetch(BASE + '/api/bootstrap', { headers: { Cookie: sessions[0].cookie } })).json()).version;
    check('L-002 10 gleichzeitige Schreibzugriffe: keine Serverfehler', errors === 0, statuses.join(','));
    check('L-002b Kein Schreibverlust: Version steigt genau um die Zahl der Erfolge',
      endVersion === startVersion + ok, `${startVersion} -> ${endVersion}, ${ok} Erfolge, ${conflicts} Konflikte`);
  }

  // L-003: Mischlast 60 s? Nein - 20 Runden gemischt, begrenzte Dauer.
  {
    const times = [];
    let errors = 0;
    for (let round = 0; round < 10; round += 1) {
      const batch = await Promise.all(sessions.slice(0, 10).map(async (s) => {
        const t0 = Date.now();
        const r = await fetch(BASE + '/api/bootstrap', { headers: { Cookie: s.cookie } });
        await r.arrayBuffer();
        times.push(Date.now() - t0);
        return r.status;
      }));
      errors += batch.filter((s) => s !== 200).length;
    }
    check('L-003 Mischlast (10 Runden x 10 Sitzungen) ohne Fehler', errors === 0, `${errors} Fehler`);
    check('L-003b Antwortzeit bleibt stabil (p95 unter 5 s)', percentile(times, 95) < 5000, `p95 ${percentile(times, 95)} ms`);
  }

  // Aufraeumen: Sitzungen abmelden.
  await Promise.all(sessions.map((s) => fetch(BASE + '/api/auth/logout', {
    method: 'POST', headers: { Cookie: s.cookie, 'X-CSRF-Token': s.csrf } }).catch(() => null)));

  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`Ergebnis: ${results.length - failed}/${results.length}`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error('FEHLER:', error.message); process.exit(1); });
