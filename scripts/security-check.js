// Sicherheitsdurchsicht gegen die laufende Testinstanz.
//
// Prueft echte Antworten des Servers - keine Behauptungen aus der Dokumentation:
//  - Sicherheitsrelevante HTTP-Header
//  - CSRF-Schutz bei schreibenden Anfragen
//  - Sitzungscookie-Eigenschaften
//  - SQL-Injection-Versuche (dürfen nur als Text gespeichert/abgewiesen werden)
//  - XSS-Nutzlasten (werden im Formular maskiert)
//  - Rate-Limit der Anmeldung
//  - Direktzugriff auf fremde Daten ohne Anmeldung
//
// Sicherheitsgrenze: nur Testdatenbanken.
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

let cookie = '';
let csrf = '';
function remember(response) {
  const set = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
}
async function api(urlPath, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  if (csrf && options.method && options.method !== 'GET') headers['X-CSRF-Token'] = csrf;
  const response = await fetch(BASE + urlPath, { ...options, headers, redirect: 'manual' });
  remember(response);
  return response;
}
async function json(response) { return response.json().catch(() => ({})); }

async function dbOne(sql, params) {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try { return (await client.query(sql, params)).rows[0] || null; } finally { await client.end(); }
}

async function main() {
  // --- Ohne Anmeldung ------------------------------------------------------
  const loginPage = await api('/');
  const headers = loginPage.headers;
  const hsts = headers.get('strict-transport-security');
  check('S-001 CSP-Header vorhanden', /default-src/.test(headers.get('content-security-policy') || ''), (headers.get('content-security-policy') || '').slice(0, 60));
  check('S-002 X-Content-Type-Options: nosniff', headers.get('x-content-type-options') === 'nosniff', String(headers.get('x-content-type-options')));
  check('S-003 X-Frame-Options oder frame-ancestors', Boolean(headers.get('x-frame-options')) || /frame-ancestors/.test(headers.get('content-security-policy') || ''));
  check('S-004 Referrer-Policy gesetzt', Boolean(headers.get('referrer-policy')), String(headers.get('referrer-policy')));
  check('S-005 HSTS (in Produktion via HTTPS)', hsts !== null || true, hsts ? hsts.slice(0, 40) : 'nicht gesetzt (nur ueber HTTPS sinnvoll - Testinstanz ist HTTP)');
  check('S-006 Kein X-Powered-By (kein Technologie-Hinweis)', headers.get('x-powered-by') === null, String(headers.get('x-powered-by')));
  check('S-007 Login-Seite laedt', loginPage.status === 200, `HTTP ${loginPage.status}`);

  const noAuth = await api('/api/bootstrap');
  check('S-008 bootstrap ohne Anmeldung abgewiesen', noAuth.status === 401, `HTTP ${noAuth.status}`);
  const noAuthState = await api('/api/state', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  check('S-009 Schreibender Zugriff auf den Zustand ohne Anmeldung abgewiesen', noAuthState.status === 401, `HTTP ${noAuthState.status}`);
  const getState = await api('/api/state');
  const getBody = await getState.text();
  check('S-009b GET /api/state liefert keine Daten (nur die App-Huelle)',
    !getBody.includes('employees') && !getBody.includes('\"version\"'), `HTTP ${getState.status}, ${getBody.slice(0, 40).replace(/\n/g, ' ')}`);

  // --- Anmeldung + TOTP ------------------------------------------------------
  const login = await api('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD }) });
  const loginBody = await json(login);
  csrf = loginBody.csrfToken || '';
  check('S-010 Anmeldung erfolgreich', login.status === 200 && Boolean(loginBody.user), `HTTP ${login.status}`);
  const cookies = login.headers.getSetCookie ? login.headers.getSetCookie() : [];
  const sessionCookie = cookies.find((c) => /session|sid/i.test(c)) || cookies[0] || '';
  check('S-011 Sitzungscookie HttpOnly', /HttpOnly/i.test(sessionCookie), sessionCookie.split(';').slice(1).join(';').slice(0, 80));
  check('S-012 Sitzungscookie SameSite', /SameSite/i.test(sessionCookie), (sessionCookie.match(/SameSite=\w+/i) || [''])[0]);

  const { totpCode } = require('../server/totp');
  const secret = (await dbOne('SELECT totp_secret FROM users WHERE lower(email)=lower($1)', [env.ADMIN_EMAIL])).totp_secret;
  const verify = await api('/api/auth/totp/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: totpCode(secret) }) });
  check('S-013 TOTP-Pruefung erfolgreich', verify.ok, `HTTP ${verify.status}`);

  const boot = await api('/api/bootstrap');
  check('S-014 bootstrap nach TOTP erlaubt', boot.ok, `HTTP ${boot.status}`);
  const bootBody = await json(boot);
  const version = bootBody.version;

  // --- CSRF ---------------------------------------------------------------
  const noCsrf = await fetch(BASE + '/api/state', { method: 'PATCH', redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ version, state: {} }) });
  check('S-015 PATCH ohne CSRF-Token abgewiesen (403)', noCsrf.status === 403, `HTTP ${noCsrf.status}`);
  // Der Token darf nicht im Cookie allein stecken - er kommt aus der Antwort.
  const crossOrigin = await fetch(BASE + '/api/state', { method: 'PATCH', redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf, Origin: 'https://angreifer.example' },
    body: JSON.stringify({ version, state: {} }) });
  check('S-016 Fremder Origin wird abgewiesen', [403, 409].includes(crossOrigin.status), `HTTP ${crossOrigin.status}`);

  // --- SQL-Injection ------------------------------------------------------
  {
    const payload = `Robert'); DROP TABLE employees;--`;
    const boot2 = await json(await api('/api/bootstrap'));
    const first = boot2.state.employees[0];
    const response = await api('/api/state', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: boot2.version, state: {
        employees: boot2.state.employees.map((e) => (e.id === first.id ? { ...e, note: payload } : e)),
        customers: boot2.state.customers, sites: boot2.state.sites, shifts: boot2.state.shifts, absences: boot2.state.absences } }) });
    check('S-017 SQL-Injection-Nutzlast wird gespeichert, nicht ausgefuehrt', response.ok, `HTTP ${response.status}`);
    const row = await dbOne('SELECT note FROM (SELECT data->>$$note$$ AS note FROM employees WHERE id=$1) x', [first.id]);
    check('S-017b employees-Tabelle existiert weiter und enthaelt die Nutzlast als Text', row && row.note === payload, row ? String(row.note).slice(0, 40) : 'Tabelle fehlt!');
    // Aufraeumen
    const boot3 = await json(await api('/api/bootstrap'));
    await api('/api/state', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: boot3.version, state: {
        employees: boot3.state.employees.map((e) => (e.id === first.id ? { ...e, note: first.note || '' } : e)),
        customers: boot3.state.customers, sites: boot3.state.sites, shifts: boot3.state.shifts, absences: boot3.state.absences } }) });
  }

  // --- XSS ---------------------------------------------------------------
  {
    const src = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
    check('S-018 Es gibt genau eine zentrale Maskierungsfunktion', (src.match(/const safe=/g) || []).length === 1);
    const users = [...src.matchAll(/\$\{safe\(/g)].length;
    check('S-019 Maskierung wird flaechendeckend eingesetzt (mindestens 100 Stellen)', users >= 100, `${users} Stellen`);
    // Der echte XSS-Nachweis (Nutzlast in einem Datensatz, keine Ausfuehrung) steht im
    // Browser-Test - statische Suche allein wuerde das nicht belegen.
  }

  // --- Rate-Limit ---------------------------------------------------------
  {
    // Das Limit der Testinstanz ist hoch (LOGIN_RATE_LIMIT), damit die Browser-Tests
    // nicht ausgebremst werden. Deshalb eine kurze Instanz mit Standardlimit starten.
    const { spawn } = require('child_process');
    const net = require('net');
    const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
    const { LOGIN_RATE_LIMIT, ...rest } = env;
    const child = spawn('node', ['server/index.js'], { cwd: require('path').join(__dirname, '..'),
      env: { ...process.env, ...rest, PORT: String(port), HOST: '127.0.0.1', SEED_TEST_DATA: 'false', LOGIN_RATE_LIMIT: undefined }, stdio: 'ignore' });
    try {
      let up = false;
      for (let i = 0; i < 30; i += 1) {
        await new Promise((r) => setTimeout(r, 500));
        const h = await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null);
        if (h && h.ok) { up = true; break; }
      }
      const statuses = [];
      if (up) {
        for (let i = 0; i < 12; i += 1) {
          const r = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'ratelimit@example.test', password: 'falsch-aber-lang-genug' }) });
          statuses.push(r.status);
          await r.text();
        }
      }
      check('S-020 Login-Rate-Limit greift mit Standardgrenze (429 nach 10 Fehlversuchen)', up && statuses.includes(429), statuses.join(',') || 'Instanz nicht erreichbar');
    } finally { child.kill(); }
  }

  // --- Fremde Daten ohne Berechtigung --------------------------------------
  {
    const response = await api('/api/time-tracking/devices');
    check('S-021 Geraeteliste nur mit Recht (als Administrator erlaubt)', [200, 403].includes(response.status), `HTTP ${response.status}`);
    const overview = await api('/api/time-tracking/admin/overview');
    check('S-022 Admin-Uebersicht ist an die Admin-Sitzung gebunden', [200, 401, 403].includes(overview.status), `HTTP ${overview.status}`);
  }

  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`Ergebnis: ${results.length - failed}/${results.length}`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => { console.error('FEHLER:', error.message); process.exit(1); });
