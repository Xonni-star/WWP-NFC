'use strict';

// Regressionstest fuer „Stammdienste übernehmen“:
// Die Neuerung wird sofort in der UI angezeigt, muss aber erst nach erfolgreichem
// /api/state-PATCH gespeichert sein. Ein noch laufender/failed Save darf nicht
// als erfolgreich gemeldet werden; nach Reload muessen die Stammdienste im Plan
// existieren. Der Test laeuft nur gegen die Testinstanz 8099 mit synthetischen
// Demo-Daten.

const assert = require('node:assert/strict');
const fs = require('fs');
const { Client } = require('pg');
const { launch, login, openView, createRunner, ACCOUNTS, BASE_URL } = require('./helpers');

const GENERATE = '[data-action="generate-standard-shifts"]';
const TEST_MONTH_FROM = '2031-06-01';
const TEST_MONTH_TO = '2031-07-01';

function dbClient() {
  const raw = fs.readFileSync(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env', 'utf8');
  const env = Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = line.slice(i + 1);
    if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    return [line.slice(0, i), value];
  }));
  return new Client({ connectionString: env.DATABASE_URL });
}

// Der Test laeuft mehrfach gegen dieselbe Test-DB. Den eigenen Monat
// zuerst leeren und die Version erhoehen, damit der folgende Save nicht mit
// einem alten Bootstrap-Verschnitt konfliktiert.
async function resetMonth(siteId) {
  const client = dbClient();
  await client.connect();
  try {
    await client.query('DELETE FROM shifts WHERE site_id=$1 AND date >= $2 AND date < $3', [siteId, TEST_MONTH_FROM, TEST_MONTH_TO]);
    await client.query('UPDATE meta SET version = version + 1 WHERE id = 1');
  } finally {
    await client.end();
  }
}

async function reloadApp(page) {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.nav-item', { timeout: 15000 });
}

async function bootstrapData(page, label) {
  const response = await page.request.get(BASE_URL + '/api/bootstrap');
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch (_) { throw new Error(`${label}: keine JSON-Antwort (${response.status()}): ${text.slice(0, 300)}`); }
  if (!data.state) throw new Error(`${label}: kein state im Bootstrap (keys: ${Object.keys(data).join(', ')})`);
  return data;
}

async function findPlanSite(page, bootstrap) {
  const sites = (bootstrap.state.sites || []).filter((s) => Array.isArray(s.shiftModels) && s.shiftModels.length > 0);
  assert.ok(sites.length > 0, 'Testdaten ohne Objekt mit Stammdiensten');
  return sites[0];
}

async function setMonth(page, year, monthIndex) {
  const want = new Date(year, monthIndex, 1).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
  for (let i = 0; i < 60; i += 1) {
    const label = ((await page.locator('.schedule-toolbar strong').first().textContent()) || '').trim();
    if (label === want) return;
    const next = page.locator('[data-action="next-month"]');
    const prev = page.locator('[data-action="prev-month"]');
    if (await next.count()) await next.click();
    else if (await prev.count()) await prev.click();
    else throw new Error('Monatswechsel nicht gefunden');
  }
  throw new Error(`Monat nicht gefunden: ${want}`);
}

async function acceptTakeoverConfirm(page) {
  const dialog = new Promise((resolve) => page.once('dialog', (d) => { d.accept(); resolve(); }));
  await page.locator(GENERATE).first().click();
  await dialog;
}

async function testNormalPersistence(page) {
  await login(page, ACCOUNTS.admin);
  const bootstrap2 = await bootstrapData(page, 'bootstrap2');
  const site = await findPlanSite(page, bootstrap2);
  await resetMonth(site.id);
  await reloadApp(page);
  await openView(page, 'schedule');
  // Monat Juni 2031 (fester Testmonat, keine Seed-Daten)
  await setMonth(page, 2031, 5);
  const before = await bootstrapData(page, 'before');
  const beforeCount = before.state.shifts.filter((s) => s.siteId === site.id && s.date.startsWith('2031-06-')).length;
  const patch = page.waitForResponse((r) => r.url().includes('/api/state') && r.request().method() === 'PATCH', { timeout: 15000 });
  await acceptTakeoverConfirm(page);
  await patch;
  // Warten, bis der /api/state-PATCH erfolgreich durch ist, dann neu laden.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.nav-item', { timeout: 15000 });
  await openView(page, 'schedule');
  await setMonth(page, 2031, 5);
  const after = await bootstrapData(page, 'after');
  const afterCount = after.state.shifts.filter((s) => s.siteId === site.id && s.date.startsWith('2031-06-')).length;
  assert.ok(afterCount > beforeCount, `Stammdienste nach Reload nicht gespeichert (${beforeCount} -> ${afterCount})`);
}

async function testSlowSaveDoesNotShowSuccess(page) {
  await login(page, ACCOUNTS.admin);
  const initial = await bootstrapData(page, 'bootstrap-initial');
  const site = await findPlanSite(page, initial);
  await resetMonth(site.id);
  await reloadApp(page);
  const bootstrap = await bootstrapData(page, 'bootstrap');
  await openView(page, 'schedule');
  await setMonth(page, 2031, 5);
  // Save bewusst langsam machen: der Test prueft, dass keine Erfolgsmeldung
  // vor dem erfolgreichen /api/state-PATCH erscheint.
  await page.route('**/api/state', async (route) => {
    if (route.request().method() === 'PATCH') {
      await new Promise((r) => setTimeout(r, 2000));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: bootstrap.version }) });
    } else {
      await route.continue();
    }
  });
  await acceptTakeoverConfirm(page);
  await page.waitForTimeout(600);
  const toast = (await page.locator('#toast-root').textContent().catch(() => '')) || '';
  assert.ok(!/übernommen/i.test(toast), `Erfolgsmeldung vor erfolgreichem Save: ${toast}`);
  await page.waitForTimeout(2000);
  const toast2 = (await page.locator('#toast-root').textContent().catch(() => '')) || '';
  assert.ok(/übernommen/i.test(toast2), `Nach erfolgreichem Save fehlt Erfolgsmeldung: ${toast2}`);
  await page.unroute('**/api/state');
}

async function testFailedSaveRemovesNewShifts(page) {
  await login(page, ACCOUNTS.admin);
  const initial = await bootstrapData(page, 'bootstrap-initial');
  const site = await findPlanSite(page, initial);
  await resetMonth(site.id);
  await reloadApp(page);
  const bootstrap = await bootstrapData(page, 'bootstrap');
  await openView(page, 'schedule');
  await setMonth(page, 2031, 5);
  const before = await bootstrapData(page, 'before');
  const beforeCount = before.state.shifts.filter((s) => s.siteId === site.id && s.date.startsWith('2031-06-')).length;
  await page.route('**/api/state', async (route) => {
    if (route.request().method() === 'PATCH') {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Testfehler' }) });
    } else {
      await route.continue();
    }
  });
  await acceptTakeoverConfirm(page);
  await page.waitForTimeout(1200);
  const toast = (await page.locator('#toast-root').textContent().catch(() => '')) || '';
  assert.ok(!/übernommen/i.test(toast), `Fehlgeschlagener Save wurde als erfolgreich gemeldet: ${toast}`);
  const after = await bootstrapData(page, 'after');
  const afterCount = after.state.shifts.filter((s) => s.siteId === site.id && s.date.startsWith('2031-06-')).length;
  assert.equal(afterCount, beforeCount, `Nach fehlgeschlagenem Save im Plan: ${beforeCount} -> ${afterCount}`);
  await page.unroute('**/api/state');
}

async function run() {
  const runner = createRunner('standard-shifts-persistence');
  const { browser, page } = await launch('desktop-full-hd');
  try {
    await runner.check('Stammdienste übernehmen: nach Reload bleiben sie im Plan', async () => {
      await testNormalPersistence(page);
    });
    await runner.check('Langsamer Save: keine Erfolgsmeldung vor erfolgreichem PATCH', async () => {
      await testSlowSaveDoesNotShowSuccess(page);
    });
    await runner.check('Fehlgeschlagener Save: keine Erfolgsmeldung, keine unsaved Eintraege', async () => {
      await testFailedSaveRemovesNewShifts(page);
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };