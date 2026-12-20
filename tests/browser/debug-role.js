// Diagnose: Rollenmenü eines Mitarbeiterkontos in der Testinstanz.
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

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await (await browser.newContext()).newPage();
  await page.goto(BASE + '/');
  await page.fill('#email', 'm.yilmaz@nordwacht.example');
  await page.fill('#password', 'Wachtwerk-Test-2026!');
  await page.click('#login-form button[type=submit]');
  await page.waitForTimeout(1500);
  console.log('url after login:', page.url());
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  const { rows } = await client.query("SELECT totp_secret FROM users WHERE lower(email)='m.yilmaz@nordwacht.example'");
  await client.end();
  if (await page.isVisible('#verify-code')) {
    await page.fill('#verify-code', totpCode(rows[0].totp_secret, Date.now() + 30000));
    await page.click('#verify-form button[type=submit]');
    await page.waitForTimeout(2000);
  }
  console.log('url now:', page.url());
  console.log('body class:', await page.evaluate(() => document.body.className));
  console.log('user card:', (await page.textContent('.user-card').catch(() => '')).replace(/\s+/g, ' ').slice(0, 80));
  const nav = await page.evaluate(() => [...document.querySelectorAll('.nav-item')].filter(i => i.offsetParent !== null).map(i => i.dataset.view));
  console.log('visible nav:', nav.join(','));
  await browser.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
