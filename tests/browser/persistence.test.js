// Testgruppe: Anlegen, Speichern und Persistenz in der Webverwaltung.
//
// Jeder Test führt den vollständigen Ablauf aus: Formular öffnen, Testdaten
// eingeben, speichern, prüfen, Seite neu laden und kontrollieren, dass der
// Datensatz serverseitig gespeichert wurde (nicht nur angezeigt).
//
// Testdaten: ausschließlich künstliche Werte in der Testinstanz
// (http://127.0.0.1:8099, eigene Testdatenbank). Jeder Lauf verwendet einen
// eindeutigen Zufallssuffix, damit Wiederholungen nicht an bereits vorhandenen
// Datensätzen scheitern. Am Ende räumt cleanupTestData() die Testdaten direkt in
// der Testdatenbank auf (die Instanz ist ausdrücklich dafür vorgesehen).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { launch, login, openView, shot, createRunner } = require('./helpers');

const SUFFIX = Date.now().toString(36).slice(-5).toUpperCase();
const TEST_EMPLOYEE = { first: 'Test', last: `Person${SUFFIX}`, number: `T-${SUFFIX}` };
const TEST_CUSTOMER = `Browser Test GmbH ${SUFFIX}`;
const TEST_SITE = `Testobjekt Nord ${SUFFIX}`;

// Liest die Umgebungsdatei der Testinstanz (nur Testdatenbank).
function testDatabaseUrl() {
  const raw = fs.readFileSync(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env', 'utf8');
  const env = Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = line.slice(i + 1);
    if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    return [line.slice(0, i), value];
  }));
  return env.DATABASE_URL;
}

async function cleanupTestData() {
  const { Client } = require('../../node_modules/pg');
  const client = new Client({ connectionString: testDatabaseUrl() });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("DELETE FROM shifts WHERE data->>'siteId' IN (SELECT id FROM sites WHERE data->>'name' LIKE $1)", ['Testobjekt Nord%']);
    await client.query("DELETE FROM sites WHERE data->>'name' LIKE $1", ['Testobjekt Nord%']);
    await client.query("DELETE FROM customers WHERE data->>'name' LIKE $1", ['Browser Test GmbH%']);
    await client.query("DELETE FROM employees WHERE data->>'last' LIKE $1", ['Person%']);
    await client.query("UPDATE meta SET version = version + 1 WHERE id = 1");
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

async function run() {
  const runner = createRunner('persistence');
  const { browser, page } = await launch('desktop-full-hd');
  const consoleErrors = [];

  // Wartet, bis der Datensatz in der frisch geladenen Ansicht sichtbar ist.
  // Ein Neuladen setzt die App auf die Übersicht zurück; erst danach darf die
  // Zielansicht geöffnet werden, sonst trifft der Menü-Klick einen veralteten
  // Zustand aus dem vorherigen Test.
  async function expectInView(view, text) {
    await page.reload();
    await page.waitForSelector('.nav-item');
    await page.waitForFunction(() => document.querySelector('#crumb')?.textContent.trim() === 'Überblick', null, { timeout: 10000 });
    await openView(page, view);
    await page.waitForFunction((value) => document.querySelector('#page')?.innerText.includes(value), text, { timeout: 10000 });
  }

  // Schließt einen offenen Dialog zuverlässig über den Abbrechen-Knopf im DOM.
  async function closeModal() {
    const open = await page.isVisible('#entity-form').catch(() => false);
    if (!open) return;
    await page.evaluate(() => {
      const close = document.querySelector('[data-action="close-modal"]');
      if (close) close.click();
      else { const root = document.querySelector('#modal-root'); if (root) root.innerHTML = ''; }
    });
    await page.waitForSelector('#entity-form', { state: 'detached', timeout: 10000 });
  }

  try {
    await cleanupTestData();
    await login(page);

    await runner.check('MA-001 Mitarbeiter anlegen und nach Neuladen wiederfinden', async () => {
      await openView(page, 'employees');
      await page.click('[data-action="new-employee"]');
      await page.waitForSelector('#entity-form');
      await page.fill('#entity-form [name="first"]', TEST_EMPLOYEE.first);
      await page.fill('#entity-form [name="last"]', TEST_EMPLOYEE.last);
      await page.fill('#entity-form [name="number"]', TEST_EMPLOYEE.number);
      await shot(page, 'bestaetigte-funktionen', 'MA-001-formular');
      await page.click('#entity-form button[type=submit]');
      // Erfolgskriterium: das Formular schließt sich (die Speicherung ist bestätigt).
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
      await expectInView('employees', `${TEST_EMPLOYEE.first} ${TEST_EMPLOYEE.last}`);
      await shot(page, 'bestaetigte-funktionen', 'MA-001-nach-neuladen');
    });

    await runner.check('MA-002 Mitarbeiter bearbeiten und Änderung bleibt nach Neuladen', async () => {
      await openView(page, 'employees');
      const row = page.locator('tr', { hasText: `${TEST_EMPLOYEE.first} ${TEST_EMPLOYEE.last}` }).first();
      await row.locator('[data-action="edit-employee"]').click();
      await page.waitForSelector('#entity-form');
      await page.fill('#entity-form [name="phone"]', '030 999999');
      await page.click('#entity-form button[type=submit]');
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
      await page.reload();
      await page.waitForSelector('.nav-item');
      await openView(page, 'employees');
      await page.locator('tr', { hasText: `${TEST_EMPLOYEE.first} ${TEST_EMPLOYEE.last}` }).first()
        .locator('[data-action="edit-employee"]').click();
      await page.waitForSelector('#entity-form');
      assert.equal(await page.inputValue('#entity-form [name="phone"]'), '030 999999');
      await shot(page, 'bestaetigte-funktionen', 'MA-002-bearbeitet');
      await closeModal();
    });

    await runner.check('MA-003 Kunde anlegen, erscheint nach Neuladen in der Kundenliste', async () => {
      await openView(page, 'sites');
      await page.click('[data-action="new-customer"]');
      await page.waitForSelector('#entity-form');
      await page.fill('#entity-form [name="name"]', TEST_CUSTOMER);
      await page.fill('#entity-form [name="contact"]', 'Max Beispiel');
      await page.click('#entity-form button[type=submit]');
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
      await expectInView('sites', TEST_CUSTOMER);
      await page.click('[data-action="show-sites-tab"][data-tab="customers"]');
      await page.waitForFunction((value) => document.querySelector('#page')?.innerText.includes(value), TEST_CUSTOMER);
      await shot(page, 'bestaetigte-funktionen', 'MA-003-kunde-liste');
    });

    await runner.check('MA-004 Objekt anlegen und dem Kunden zuordnen', async () => {
      await openView(page, 'sites');
      await page.click('[data-action="new-site"]');
      await page.waitForSelector('#entity-form');
      await page.fill('#entity-form [name="name"]', TEST_SITE);
      await page.fill('#entity-form [name="address"]', 'Teststraße 1, 10178 Berlin');
      const customerOption = await page.locator('#entity-form [name="customerId"] option', { hasText: TEST_CUSTOMER }).first().getAttribute('value');
      await page.selectOption('#entity-form [name="customerId"]', customerOption);
      await page.click('#entity-form button[type=submit]');
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
      await expectInView('sites', TEST_SITE);
    });

    await runner.check('MA-005 Pflichtfeld: Mitarbeiter ohne Nachname wird nicht gespeichert', async () => {
      await openView(page, 'employees');
      const before = await page.$$eval('tbody tr', (rows) => rows.length);
      await page.click('[data-action="new-employee"]');
      await page.waitForSelector('#entity-form');
      await page.fill('#entity-form [name="first"]', 'Ohne');
      await page.click('#entity-form button[type=submit]');
      // HTML-Validierung (required) verhindert das Absenden: das Formular bleibt offen.
      await page.waitForTimeout(400);
      assert.equal(await page.isVisible('#entity-form'), true);
      const after = await page.$$eval('tbody tr', (rows) => rows.length);
      assert.equal(after, before);
      await shot(page, 'fehler', 'MA-005-pflichtfeld');
      await closeModal();
    });

    await runner.check('MA-006 Abbrechen verwirft Eingaben', async () => {
      await openView(page, 'employees');
      await page.click('[data-action="new-employee"]');
      await page.waitForSelector('#entity-form');
      await page.fill('#entity-form [name="first"]', 'Verworfen');
      await closeModal();
      await expectInView('employees', `${TEST_EMPLOYEE.first} ${TEST_EMPLOYEE.last}`);
      assert.doesNotMatch(await page.textContent('#page'), /Verworfen/);
    });

    await runner.check('MA-007 Testdatenbereinigung entfernt alle Testdatensätze', async () => {
      await cleanupTestData();
      await expectInView('sites', 'Kunden & Objekte');
      assert.doesNotMatch(await page.textContent('#page'), new RegExp(TEST_SITE));
    });
  } finally {
    await cleanupTestData().catch(() => {});
    await browser.close();
  }
  return runner.results;
}

module.exports = { run, cleanupTestData };
