// Stabilitaets- und Belastungstests (NUR gegen die Testinstanz).
//
// Aufruf:
//   node scripts/stability-test.js load     - Lese-/Schreiblast, Parallelitaet, grosse Datenmengen
//   node scripts/stability-test.js verify   - nach dem Serverneustart: Daten unveraendert?
//
// Sicherheitsgrenze: Das Skript verweigert jede Datenbank, deren Name nicht
// eindeutig eine Testdatenbank ist, und legt nur Datensaetze mit dem Praefix
// st-test- an, die es wieder entfernt.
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
const check = (name, ok, info = '') => results.push([name, ok, info]);

// Minimaler Cookie-Keep fuer die angemeldete Sitzung.
let cookie = '';
let csrf = '';
function remember(response) {
  const set = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  for (const c of set) cookie = c.split(';')[0];
}
async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  if (csrf && options.method && options.method !== 'GET') headers['X-CSRF-Token'] = csrf;
  const response = await fetch(BASE + path, { ...options, headers });
  remember(response);
  return response;
}
async function login() {
  const response = await api('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD })
  });
  if (!response.ok) throw new Error(`Anmeldung fehlgeschlagen: ${response.status}`);
  const body = await response.json();
  csrf = body.csrfToken || '';
  // Zweiter Faktor: Der Code wird aus dem in der Testdatenbank gespeicherten
  // Secret erzeugt (nur Testinstanz - in Produktion gibt es das Secret nie heraus).
  const { totpCode } = require('../server/totp');
  const { Client } = require('../node_modules/pg');
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  let secret;
  try {
    secret = (await client.query('SELECT totp_secret FROM users WHERE lower(email)=lower($1)', [env.ADMIN_EMAIL])).rows[0]?.totp_secret;
  } finally { await client.end(); }
  if (!secret) throw new Error('Kein TOTP-Secret in der Testdatenbank');
  const verify = await api('/api/auth/totp/verify', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: totpCode(secret) })
  });
  if (!verify.ok) throw new Error(`TOTP-Pruefung fehlgeschlagen: ${verify.status}`);
  csrf = (await (await api('/api/auth/me')).json()).csrfToken;
}
async function bootstrap() {
  const response = await api('/api/bootstrap');
  if (!response.ok) throw new Error(`bootstrap: ${response.status}`);
  return response.json();
}
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}
function serverPid() {
  const out = require('child_process').execSync(`ss -ltnp 2>/dev/null | grep -E ':${env.PORT || 8099}\\b' || true`, { encoding: 'utf8' });
  const match = out.match(/pid=(\d+)/);
  return match ? Number(match[1]) : null;
}
function rssKb(pid) {
  if (!pid) return null;
  const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
  return Number(status.match(/VmRSS:\s+(\d+)/)[1]);
}
async function dbOne(sql, params) {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try { return (await client.query(sql, params)).rows[0] || null; } finally { await client.end(); }
}
async function dbState() {
  return dbOne(`SELECT
      (SELECT count(*)::int FROM employees) AS employees,
      (SELECT count(*)::int FROM shifts) AS shifts,
      (SELECT count(*)::int FROM users) AS users,
      (SELECT md5(COALESCE(string_agg(h,'' ORDER BY h),'')) FROM (SELECT md5(e::text) h FROM employees e) x) AS employees_sum,
      (SELECT version FROM meta WHERE id=1) AS version`);
}

async function load() {
  await login();

  // ST-001: 100 parallele Lesezugriffe.
  {
    const times = [];
    const responses = await Promise.all(Array.from({ length: 100 }, async () => {
      const t0 = Date.now();
      const r = await api('/api/bootstrap');
      times.push(Date.now() - t0);
      await r.arrayBuffer();
      return r.status;
    }));
    const all200 = responses.every((s) => s === 200);
    check('ST-001 100 parallele Lesezugriffe (bootstrap)', all200, `p50 ${percentile(times, 50)} ms, p95 ${percentile(times, 95)} ms, max ${Math.max(...times)} ms`);
    check('ST-001b Antwortzeit p95 unter 5 s', percentile(times, 95) < 5000, `${percentile(times, 95)} ms`);
  }

  // ST-002: Gleichzeitige Aenderungen - optimistisches Sperren.
  {
    const boot = await bootstrap();
    const version = boot.version;
    const employee = boot.state.employees[0];
    const patch = (suffix) => api('/api/state', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version,
        state: {
          employees: boot.state.employees.map((e) => (e.id === employee.id
            ? { ...e, note: `${e.note || ''}`.trim() + suffix } : e)),
          customers: boot.state.customers, sites: boot.state.sites, shifts: boot.state.shifts, absences: boot.state.absences
        }
      })
    });
    const [a, b] = await Promise.all([patch('[A]'), patch('[B]')]);
    const statuses = [a.status, b.status].sort();
    check('ST-002 Gleichzeitige Aenderungen: genau eine gewinnt, die andere wird abgewiesen',
      statuses[0] === 200 && statuses[1] === 409, `Status: ${statuses.join(', ')}`);
    await a.arrayBuffer(); await b.arrayBuffer();
    const after = await dbState();
    check('ST-002b Version ist genau um 1 gestiegen', Number(after.version) === Number(version) + 1, `${version} -> ${after.version}`);
    // Aenderung zuruecksetzen.
    const fresh = await bootstrap();
    const patchReset = await api('/api/state', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: fresh.version,
        state: {
          employees: fresh.state.employees.map((e) => (e.id === employee.id ? { ...e, note: employee.note || '' } : e)),
          customers: fresh.state.customers, sites: fresh.state.sites, shifts: fresh.state.shifts, absences: fresh.state.absences
        }
      })
    });
    await patchReset.arrayBuffer();
    check('ST-002c Aenderung sauber zurueckgesetzt', patchReset.ok, String(patchReset.status));
  }

  // ST-003: Grosse Datenmenge - 150 zusaetzliche Mitarbeiter.
  {
    const boot = await bootstrap();
    const before = boot.state.employees.length;
    const extra = Array.from({ length: 150 }, (_, i) => ({
      id: `st-test-${String(i).padStart(3, '0')}`, first: `Last${i}`, last: `Test${i}`,
      number: `ST-${i}`, status: 'Aktiv', siteId: boot.state.sites[0]?.id || null
    }));
    const t0 = Date.now();
    const response = await api('/api/state', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: boot.version,
        state: { employees: [...boot.state.employees, ...extra],
          customers: boot.state.customers, sites: boot.state.sites, shifts: boot.state.shifts, absences: boot.state.absences }
      })
    });
    await response.arrayBuffer();
    const saveMs = Date.now() - t0;
    check('ST-003 150 zusaetzliche Mitarbeiter gespeichert', response.ok, `${saveMs} ms`);
    const t1 = Date.now();
    const big = await bootstrap();
    const loadMs = Date.now() - t1;
    check('ST-003b Alle 150 nach Neuladen vorhanden', big.state.employees.filter((e) => String(e.id).startsWith('st-test-')).length === 150,
      `${before} -> ${big.state.employees.length}`);
    check('ST-003c Ladezeit mit grosser Datenmenge unter 5 s', loadMs < 5000, `${loadMs} ms`);
    // Aufraeumen.
    const cleanup = await api('/api/state', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version: big.version,
        state: { employees: big.state.employees.filter((e) => !String(e.id).startsWith('st-test-')),
          customers: big.state.customers, sites: big.state.sites, shifts: big.state.shifts, absences: big.state.absences }
      })
    });
    await cleanup.arrayBuffer();
    const afterCleanup = await bootstrap();
    check('ST-003d Aufgeraeumt: wieder die urspruengliche Zahl', afterCleanup.state.employees.length === before,
      `${afterCleanup.state.employees.length} (vorher ${before})`);
  }

  // ST-004: Wiederholte Aufrufe, Speicherverbrauch.
  {
    const pid = serverPid();
    const rssBefore = rssKb(pid);
    let failures = 0;
    for (let round = 0; round < 10; round += 1) {
      const batch = await Promise.all(Array.from({ length: 20 }, () => api('/api/bootstrap').then(async (r) => { await r.arrayBuffer(); return r.status; })));
      failures += batch.filter((s) => s !== 200).length;
    }
    const rssAfter = rssKb(pid);
    check('ST-004 200 wiederholte Aufrufe ohne Fehler', failures === 0, `${failures} Fehler`);
    check('ST-004b Speicherzuwachs begrenzt (unter 100 MB)', rssBefore !== null && rssAfter - rssBefore < 100 * 1024,
      `${Math.round(rssBefore / 1024)} MB -> ${Math.round(rssAfter / 1024)} MB`);
  }

  // Stand fuer den Neustart-Vergleich festhalten.
  const snapshot = await dbState();
  fs.writeFileSync('/tmp/stability-before.json', JSON.stringify(snapshot));
  console.log('Stand vor dem Neustart gesichert:', JSON.stringify(snapshot));

  // ST-005: Falsche Datenbankkonfiguration - der Server muss mit einer klaren
  // Meldung abbrechen, nicht still weiterlaufen. Freier Port, sonst wuerde ein
  // bereits laufender Server geprueft (das ist bei diesem Test schon passiert).
  {
    const { spawnSync } = require('child_process');
    const net = require('net');
    const freePort = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    });
    const run = spawnSync('node', ['server/index.js'], {
      cwd: require('path').join(__dirname, '..'),
      env: { ...process.env, DATABASE_URL: 'postgres://niemand:niemand@127.0.0.1:5999/gibt_es_nicht', PORT: String(freePort), HOST: '127.0.0.1' },
      timeout: 60000, encoding: 'utf8'
    });
    const output = `${run.stdout || ''}${run.stderr || ''}`;
    check('ST-005 Falsche Datenbank: Server bricht mit klarer Meldung ab',
      run.status !== 0 && /Datenbank nicht erreichbar/.test(output),
      `Exit ${run.status}, Meldung: ${(output.match(/Error: [^\n]*/) || [''])[0].slice(0, 60)}`);
  }

  report();
}

async function verify() {
  const before = JSON.parse(fs.readFileSync('/tmp/stability-before.json', 'utf8'));
  await login();
  const response = await api('/api/health');
  check('ST-006 Server nach Neustart wieder erreichbar', response.ok, `HTTP ${response.status}`);
  const after = await dbState();
  check('ST-006b Daten nach Neustart unveraendert (Mitarbeiter, Schichten, Benutzer, Summe, Version)',
    JSON.stringify(before) === JSON.stringify(after), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
  report();
}

function report() {
  let failed = 0;
  for (const [name, ok, info] of results) {
    if (!ok) failed += 1;
    console.log(`${ok ? 'BESTANDEN' : 'FEHLGESCHLAGEN'}\t${name}\t${info}`);
  }
  console.log(`Ergebnis: ${results.length - failed}/${results.length}`);
  process.exit(failed ? 1 : 0);
}

const mode = process.argv[2];
(mode === 'verify' ? verify() : load()).catch((error) => { console.error('FEHLER:', error.message); process.exit(1); });
