// Test: Verhalten bei einer Datenbankunterbrechung waehrend laufender Vorgaenge.
//
// Aufbau (beruehrt NIE den echten Datenbankserver):
//   Testserver (eigener Port) -> lokaler TCP-Proxy -> Testdatenbank
// Der Proxy wird mitten im Betrieb gekappt und spaeter wieder geoeffnet.
//
// Geprueft wird:
//   D-001 waehrend der Unterbrechung: Fehlerantwort statt Haengen
//   D-002 Serverprozess bleibt am Leben (Health antwortet weiter)
//   D-003 nach Wiederherstellung: Anfragen funktionieren wieder (Pool erholt sich)
//   D-004 keine halben Daten: Version nach fehlgeschlagenem Schreiben unveraendert
//   D-005 keine unbehandelte Ausnahme im Serverprotokoll
//
// Sicherheitsgrenze: nur Testdatenbanken (Name muss test/demo/iso enthalten).
'use strict';
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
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
const dbUrl = new URL(env.DATABASE_URL);
const dbName = dbUrl.pathname.replace(/^\//, '');
if (!/(test|demo|iso)/i.test(dbName)) {
  console.error(`ABBRUCH: "${dbName}" sieht nicht nach einer Testdatenbank aus.`);
  process.exit(1);
}

// Freie Ports waehlen: feste Ports koennen schon von anderen Servern belegt
// sein - dann wuerde man einen fremden Prozess testen (schon einmal passiert).
async function freePort() {
  const net = require('net');
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
let PROXY_PORT = 0;
let SERVER_PORT = 0;
let SERVER_BASE = '';
const results = [];
const check = (name, ok, info = '') => { results.push([name, ok, info]); console.log(`${ok ? 'BESTANDEN' : 'FEHLGESCHLAGEN'}\t${name}\t${info}`); };

// --- TCP-Proxy mit abschaltbaren Verbindungen ------------------------------
const proxySockets = new Set();
let proxyOpen = true;
const proxy = net.createServer((downstream) => {
  if (!proxyOpen) { downstream.destroy(); return; }
  const upstream = net.connect(Number(dbUrl.port || 5432), dbUrl.hostname.replace(/^\[|\]$/g, ''));
  proxySockets.add(downstream); proxySockets.add(upstream);
  downstream.pipe(upstream); upstream.pipe(downstream);
  const close = () => { downstream.destroy(); upstream.destroy(); proxySockets.delete(downstream); proxySockets.delete(upstream); };
  downstream.on('error', close); upstream.on('error', close);
  downstream.on('close', close); upstream.on('close', close);
});

function cutProxy() {
  proxyOpen = false;
  for (const socket of proxySockets) socket.destroy();
  proxySockets.clear();
}
function restoreProxy() { proxyOpen = true; }

// --- Hilfen ----------------------------------------------------------------
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(urlPath, options = {}, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const response = await fetch(SERVER_BASE + urlPath, { ...options, signal: controller.signal });
    const body = await response.text();
    return { status: response.status, body, ms: Date.now() - started, headers: response.headers };
  } catch (error) {
    return { status: 0, body: error.name === 'AbortError' ? 'HAENGT (Timeout)' : error.message, ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  PROXY_PORT = await freePort();
  SERVER_PORT = await freePort();
  SERVER_BASE = `http://127.0.0.1:${SERVER_PORT}`;
  await new Promise((resolve) => proxy.listen(PROXY_PORT, '127.0.0.1', resolve));
  console.log(`Proxy: 127.0.0.1:${PROXY_PORT} -> ${dbUrl.hostname}:${dbUrl.port || 5432} (Testdatenbank ${dbName})`);

  const proxyUrl = `postgres://${dbUrl.username}:${encodeURIComponent(decodeURIComponent(dbUrl.password))}@127.0.0.1:${PROXY_PORT}/${dbName}`;
  const server = spawn('node', ['server/index.js'], {
    cwd: path.join(__dirname, '..'),
    // Die Werte der Testumgebung mitgeben (SETTINGS_SECRET, Admin-Konto ...),
    // nur DATABASE_URL zeigt ueber den Proxy.
    env: { ...process.env, ...env, DATABASE_URL: proxyUrl, PORT: String(SERVER_PORT), HOST: '127.0.0.1',
      SEED_TEST_DATA: 'false', LOGIN_RATE_LIMIT: '500', NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });

  try {
    // Warten bis der Testserver laeuft.
    let up = false;
    for (let i = 0; i < 40; i += 1) {
      const health = await request('/api/health', {}, 2000);
      if (health.status === 200) { up = true; break; }
      await sleep(500);
    }
    check('Vorbereitung: Testserver ueber Proxy erreichbar', up);
    if (!up) return;

    // Anmelden (mit TOTP, wie in der Testinstanz ueblich).
    const login = await request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD }) });
    if (login.status !== 200) {
      check('Vorbereitung: Anmeldung', false, `HTTP ${login.status}: ${login.body.slice(0, 100).replace(/\n/g, ' ')}`);
      return;
    }
    const cookie = (login.headers?.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
    const csrf = JSON.parse(login.body || '{}').csrfToken || '';
    const { totpCode } = require('../server/totp');
    const db = new Client({ connectionString: env.DATABASE_URL });
    await db.connect();
    const secret = (await db.query('SELECT totp_secret FROM users WHERE lower(email)=lower($1)', [env.ADMIN_EMAIL])).rows[0].totp_secret;
    await db.end();
    await request('/api/auth/totp/verify', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf },
      body: JSON.stringify({ code: totpCode(secret) }) });
    const boot = await request('/api/bootstrap', { headers: { Cookie: cookie } });
    check('Vorbereitung: Anmeldung und bootstrap', boot.status === 200, `HTTP ${boot.status}`);
    const versionBefore = JSON.parse(boot.body || '{}').version;

    // --- Unterbrechung ---
    cutProxy();
    const during = await request('/api/bootstrap', { headers: { Cookie: cookie } }, 15000);
    check('D-001 Waehrend der Unterbrechung: Fehlerantwort statt Haengen',
      during.status >= 500 || during.status === 0 ? during.status !== 0 : false,
      `HTTP ${during.status} in ${during.ms} ms: ${during.body.slice(0, 60).replace(/\n/g, ' ')}`);
    check('D-001b Fehlerantwort kommt schnell (unter 15 s)', during.ms < 15000, `${during.ms} ms`);

    // Health antwortet ehrlich mit 503 (Dienst nimmt keine Anfragen an), solange
    // die Datenbank weg ist - entscheidend ist: der Prozess lebt und antwortet.
    const healthDuring = await request('/api/health', {}, 5000);
    check('D-002 Serverprozess bleibt am Leben und antwortet (Health 503 waehrend Ausfall)',
      healthDuring.status === 503, `HTTP ${healthDuring.status}`);
    check('D-002b Serverprozess ist nicht abgestuerzt', server.exitCode === null, `Exit: ${server.exitCode}`);

    // Schreibversuch waehrend der Unterbrechung - darf nichts halb speichern.
    const writeDuring = await request('/api/state', { method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf },
      body: JSON.stringify({ version: versionBefore, state: {} }) }, 15000);
    check('D-001c Schreiben waehrend der Unterbrechung: sauberer Fehler',
      writeDuring.status >= 400, `HTTP ${writeDuring.status}: ${writeDuring.body.slice(0, 50).replace(/\n/g, ' ')}`);

    // --- Wiederherstellung ---
    restoreProxy();
    let recovered = null;
    for (let i = 0; i < 20; i += 1) {
      await sleep(500);
      recovered = await request('/api/bootstrap', { headers: { Cookie: cookie } }, 8000);
      if (recovered.status === 200) break;
    }
    check('D-003 Nach Wiederherstellung: Anfragen funktionieren wieder', recovered.status === 200, `HTTP ${recovered.status}`);

    const versionAfter = recovered.status === 200 ? JSON.parse(recovered.body).version : null;
    check('D-004 Keine halben Daten: Version nach fehlgeschlagenem Schreiben',
      versionAfter === versionBefore, `${versionBefore} -> ${versionAfter}`);

    const unhandled = /unhandled|UnhandledPromiseRejection|FATAL:  terminating connection|node:internal.*throw/i.test(serverLog);
    check('D-005 Keine unbehandelte Ausnahme im Serverprotokoll', !unhandled,
      unhandled ? (serverLog.match(/[^\n]*(unhandled|FATAL)[^\n]*/i) || [''])[0].slice(0, 80) : 'keine');
  } finally {
    server.kill();
    proxy.close();
    for (const socket of proxySockets) socket.destroy();
  }

  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`Ergebnis: ${results.length - failed}/${results.length}`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => { console.error('FEHLER:', error.message); process.exit(1); });
