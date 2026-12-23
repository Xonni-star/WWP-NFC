// Persistenz-Test für Kunden und Objekte: anlegen, bearbeiten, löschen –
// jeweils mit Datenbankkontrolle (nicht nur Erfolgsmeldung).
//
// Läuft ausschließlich gegen die Testinstanz (eigene Testdatenbank,
// synthetische Daten – keine Produktivdaten).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { launch, login, openView, shot, createRunner } = require('./helpers');

// Wartet, bis das gebuendelte Speichern (PATCH /api/state) abgeschlossen ist:
// entweder auf die naechste Antwort oder - wenn schon gespeichert wurde -
// auf einen kurzen Leerlauf. So prueft kein Test die Datenbank vor dem Speichern.
async function waitForSave(page, timeout = 15000) {
  const done = page.waitForResponse(
    (r) => r.url().includes('/api/state') && r.request().method() === 'PATCH',
    { timeout }
  ).catch(() => null);
  const result = await done;
  if (result) await result.finished().catch(() => {});
  // Nachlauf: die Ansicht aktualisiert sich direkt nach der Antwort.
  await page.waitForTimeout(300);
}

const SUFFIX = Date.now().toString(36).toUpperCase();
const CUSTOMER = `Testkunde ${SUFFIX}`;
const SITE = `Testobjekt ${SUFFIX}`;

function dbClient() {
  const { Client } = require('../../node_modules/pg');
  const raw = fs.readFileSync(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env', 'utf8');
  const env = Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = line.slice(i + 1);
    if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    return [line.slice(0, i), value];
  }));
  return new Client({ connectionString: env.DATABASE_URL });
}

async function dbOne(sql, params) {
  const client = dbClient();
  await client.connect();
  try { return (await client.query(sql, params)).rows[0] || null; } finally { await client.end(); }
}

async function cleanup() {
  const client = dbClient();
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("DELETE FROM shifts WHERE data->>'siteId' IN (SELECT id FROM sites WHERE data->>'name' LIKE 'Testobjekt %')");
    await client.query("DELETE FROM sites WHERE data->>'name' LIKE 'Testobjekt %'");
    await client.query("DELETE FROM customers WHERE data->>'name' LIKE 'Testkunde %'");
    await client.query('UPDATE meta SET version = version + 1 WHERE id = 1');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

async function run() {
  const runner = createRunner('persistence-sites');
  const { browser, page } = await launch('desktop-full-hd');
  try {
    await cleanup();
    await login(page);

    await runner.check('KO-001 Kunde anlegen und in der Datenbank wiederfinden', async () => {
      await openView(page, 'sites');
      await page.click('[data-action="new-customer"]');
      await page.waitForSelector('#entity-form');
      await page.fill('#entity-form [name="name"]', CUSTOMER);
      await page.fill('#entity-form [name="contact"]', 'Testkontakt');
      await shot(page, 'browser-tests', 'kunde-anlegen');
      await page.click('#entity-form button[type=submit]');
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
      await waitForSave(page);
      const row = await dbOne("SELECT id, data->>'name' AS name FROM customers WHERE data->>'name' = $1", [CUSTOMER]);
      assert.ok(row, 'Kunde ist nicht in der Datenbank');
      await page.reload();
      await page.waitForSelector('.nav-item');
      await openView(page, 'sites');
      await page.waitForFunction((value) => document.querySelector('#page')?.innerText.includes(value), CUSTOMER, { timeout: 10000 });
    });

    await runner.check('KO-002 Kunde bearbeiten: Änderung ist dauerhaft gespeichert', async () => {
      const customer = await dbOne("SELECT id FROM customers WHERE data->>'name' = $1", [CUSTOMER]);
      assert.ok(customer);
      await openView(page, 'sites');
      await page.click('[data-action="show-sites-tab"][data-tab="customers"]').catch(() => {});
      await page.evaluate((id) => {
        const row = [...document.querySelectorAll('tr')].find((r) => r.innerHTML.includes(id));
        row?.querySelector('[data-action="edit-customer"]')?.click();
      }, customer.id);
      await page.waitForSelector('#entity-form');
      await page.fill('#entity-form [name="phone"]', '030 123456');
      await page.click('#entity-form button[type=submit]');
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
      await waitForSave(page);
      const updated = await dbOne("SELECT data->>'phone' AS phone FROM customers WHERE id = $1", [customer.id]);
      assert.equal(updated?.phone, '030 123456');
    });

    await runner.check('KO-003 Objekt anlegen, dem Kunden zuordnen und wiederfinden', async () => {
      const customer = await dbOne("SELECT id FROM customers WHERE data->>'name' = $1", [CUSTOMER]);
      await openView(page, 'sites');
      await page.click('[data-action="new-site"]');
      await page.waitForSelector('#entity-form');
      await page.fill('#entity-form [name="name"]', SITE);
      await page.fill('#entity-form [name="address"]', 'Teststraße 1, 10178 Berlin');
      await page.selectOption('#entity-form [name="customerId"]', customer.id);
      await page.click('#entity-form button[type=submit]');
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
      await waitForSave(page);
      const site = await dbOne("SELECT id, customer_id FROM sites WHERE data->>'name' = $1", [SITE]);
      assert.ok(site, 'Objekt ist nicht in der Datenbank');
      assert.equal(site.customer_id, customer.id);
    });

    await runner.check('KO-004 Kunde ohne Objekt bleibt in der Übersicht sichtbar', async () => {
      await openView(page, 'sites');
      await page.click('[data-action="show-sites-tab"][data-tab="customers"]').catch(() => {});
      await page.waitForFunction((value) => document.querySelector('#page')?.innerText.includes(value), CUSTOMER, { timeout: 10000 });
    });

    await runner.check('KO-005 Objekt löschen: Eintrag verschwindet aus der Datenbank', async () => {
      const site = await dbOne("SELECT id FROM sites WHERE data->>'name' = $1", [SITE]);
      assert.ok(site);
      await openView(page, 'sites');
      // In den Objekt-Reiter wechseln (die Ansicht startet auf Kunden).
      await page.evaluate(() => document.querySelector('[data-action="show-sites-tab"][data-tab="sites"]')?.click());
      await page.waitForTimeout(500);
      // Löschen fragt zweimal nach: Bestätigung und optionaler Grund.
      page.on('dialog', (dialog) => dialog.type() === 'prompt' ? dialog.accept('Browser-Test') : dialog.accept());
      const opened = await page.evaluate((id) => {
        const btn = [...document.querySelectorAll('[data-action="edit-site"]')].find((b) => b.dataset.id === id);
        if (btn) { btn.click(); return true; }
        return false;
      }, site.id);
      assert.ok(opened, `Objekt ${site.id} ist in der aktuellen Ansicht nicht anklickbar`);
      await page.waitForSelector('#entity-form');
      await page.click('[data-action="delete-site"]');
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
      // Das Speichern ist gebuendelt - nach dem Schliessen kurz warten.
      await waitForSave(page);
      assert.equal(await dbOne('SELECT id FROM sites WHERE id = $1', [site.id]), null);
    });

    await runner.check('KO-006 Pflichtfeld: Kunde ohne Namen wird nicht gespeichert', async () => {
      await openView(page, 'sites');
      await page.click('[data-action="new-customer"]');
      await page.waitForSelector('#entity-form');
      await page.click('#entity-form button[type=submit]');
      await page.waitForTimeout(400);
      assert.equal(await page.isVisible('#entity-form'), true);
      await shot(page, 'fehler', 'kunde-pflichtfeld');
      await page.evaluate(() => document.querySelector('[data-action="close-modal"]')?.click());
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 10000 });
    });
  } finally {
    await cleanup().catch(() => {});
    await browser.close();
  }
  return runner.results;
}

module.exports = { run, cleanup };
