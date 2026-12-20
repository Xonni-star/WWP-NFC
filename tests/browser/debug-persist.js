// Diagnose: Warum fehlt der gespeicherte Mitarbeiter nach dem Neuladen in der Ansicht?
const { chromium } = require('playwright-core');
const { totpCode } = require('../../server/totp');
const { Client } = require('../../node_modules/pg');
const fs = require('fs');

const CHROME = '/home/xonni/.hermes/tools/chromium-1254/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8099';
const env = Object.fromEntries(fs.readFileSync('/home/xonni/.config/wachtwerk/browsertest.env', 'utf8').trim().split('\n').filter(Boolean).map((line) => {
  const i = line.indexOf('=');
  let value = line.slice(i + 1);
  if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
  return [line.slice(0, i), value];
}));

async function db(query, params) {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try { return (await client.query(query, params)).rows; } finally { await client.end(); }
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
  await page.goto(BASE + '/');
  await page.fill('#email', 'admin@wwp-test.local');
  await page.fill('#password', 'Wachtwerk-Test-2026!');
  await page.click('#login-form button[type=submit]');
  await page.waitForTimeout(1500);
  if (await page.isVisible('#verify-code')) {
    const [row] = await db("SELECT totp_secret FROM users WHERE lower(email)='admin@wwp-test.local'");
    await page.fill('#verify-code', totpCode(row.totp_secret, Date.now() + 30000));
    await page.click('#verify-form button[type=submit]');
    await page.waitForURL(/\/app/);
  }
  await page.click('.nav-item[data-view="employees"]');
  await page.waitForTimeout(500);
  const suffix = Date.now().toString(36).slice(-4).toUpperCase();
  await page.click('[data-action="new-employee"]');
  await page.waitForSelector('#entity-form');
  await page.fill('#entity-form [name="first"]', 'Persist');
  await page.fill('#entity-form [name="last"]', 'Probe' + suffix);
  await page.fill('#entity-form [name="number"]', 'P-' + suffix);
  await page.click('#entity-form button[type=submit]');
  await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
  await page.waitForTimeout(800);

  const [beforeReload] = await db("SELECT count(*)::int AS n FROM employees WHERE data->>'last'=$1", ['Probe' + suffix]);
  console.log('DB before reload:', beforeReload.n);

  await page.reload();
  await page.waitForSelector('.nav-item');
  const [afterReload] = await db("SELECT count(*)::int AS n FROM employees WHERE data->>'last'=$1", ['Probe' + suffix]);
  console.log('DB after reload:', afterReload.n);

  // Wo steckt der Datensatz? In welchem Benutzer-Scope erscheint er?
  const users = await db("SELECT id, role, employee_id, site_ids FROM users");
  console.log('users:', JSON.stringify(users));
  await page.click('.nav-item[data-view="employees"]');
  await page.waitForTimeout(800);
  const text = await page.textContent('#page');
  console.log('in UI:', text.includes('Probe' + suffix));
  console.log('employee count line:', text.match(/\d+ Mitarbeiter[^·]*/)?.[0]);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
