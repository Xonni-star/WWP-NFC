// Diagnose der TOTP-Anmeldung in der Testinstanz (keine Produktivdaten).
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
  await page.fill('#email', 'admin@wwp-test.local');
  await page.fill('#password', 'Wachtwerk-Test-2026!');
  await page.click('#login-form button[type=submit]');
  await page.waitForTimeout(1500);
  const views = await page.evaluate(() => ['login-view', 'setup-view', 'verify-view'].map((id) => {
    const el = document.getElementById(id);
    if (!el) return `${id}:missing`;
    const style = getComputedStyle(el);
    return `${id}:${style.display === 'none' || style.visibility === 'hidden' ? 'hidden' : 'visible'}`;
  }));
  console.log('views:', views.join(', '));
  console.log('verify-code visible:', await page.isVisible('#verify-code').catch(() => false));
  console.log('setup-code visible:', await page.isVisible('#setup-code').catch(() => false));
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  const { rows } = await client.query("SELECT totp_secret, totp_last_counter FROM users WHERE lower(email)='admin@wwp-test.local'");
  await client.end();
  console.log('lastCounter:', rows[0].totp_last_counter);
  console.log('code now:', totpCode(rows[0].totp_secret), 'code +30s:', totpCode(rows[0].totp_secret, Date.now() + 30000));
  if (await page.isVisible('#verify-code')) {
    await page.fill('#verify-code', totpCode(rows[0].totp_secret, Date.now() + 30000));
    await page.click('#verify-form button[type=submit]');
    await page.waitForTimeout(1500);
    console.log('after verify url:', page.url());
    console.log('verify error:', (await page.textContent('#verify-error').catch(() => '')) || '');
  }
  await browser.close();
})().catch((error) => { console.error(error.message); process.exit(1); });
