// Diagnose des Persistenz-Tests: was passiert nach dem Speichern?
const { chromium } = require('playwright-core');

const CHROME = '/home/xonni/.hermes/tools/chromium-1254/chrome-linux64/chrome';
const BASE = 'http://127.0.0.1:8099';

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR:', e.message.slice(0, 200)));
  await page.goto(BASE + '/');
  await page.fill('#email', 'admin@wwp-test.local');
  await page.fill('#password', 'Wachtwerk-Test-2026!');
  await page.click('#login-form button[type=submit]');
  await page.waitForTimeout(1500);
  if (await page.isVisible('#verify-code')) {
    const { totpCode } = require('../../server/totp');
    const { Client } = require('../../node_modules/pg');
    const fs = require('fs');
    const env = Object.fromEntries(fs.readFileSync('/home/xonni/.config/wachtwerk/browsertest.env', 'utf8').trim().split('\n').filter(Boolean).map((line) => {
      const i = line.indexOf('=');
      let v = line.slice(i + 1);
      if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
      return [line.slice(0, i), v];
    }));
    const client = new Client({ connectionString: env.DATABASE_URL });
    await client.connect();
    const { rows } = await client.query("SELECT totp_secret FROM users WHERE lower(email)='admin@wwp-test.local'");
    await client.end();
    await page.fill('#verify-code', totpCode(rows[0].totp_secret, Date.now() + 30000));
    await page.click('#verify-form button[type=submit]');
    await page.waitForURL(/\/app/);
  }
  await page.click('.nav-item[data-view="employees"]');
  await page.waitForTimeout(500);
  await page.click('[data-action="new-employee"]');
  await page.waitForSelector('#entity-form');
  await page.fill('#entity-form [name="first"]', 'Diag');
  await page.fill('#entity-form [name="last"]', 'Person');
  await page.click('#entity-form button[type=submit]');
  await page.waitForTimeout(2500);
  console.log('modal still open:', await page.isVisible('#entity-form'));
  console.log('toast:', await page.textContent('#toast-root').catch(() => 'n/a'));
  console.log('status line:', (await page.textContent('#page')).slice(0, 200).replace(/\s+/g, ' '));
  await page.screenshot({ path: '/tmp/diag-save.png' });
  await browser.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
