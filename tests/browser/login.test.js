// Testgruppe: Anmeldung, Abmeldung und Sitzungsschutz.
//
// Sichert ab: Ohne Anmeldung darf keine geschützte Seite oder API erreichbar
// sein; nach der Abmeldung ist die Sitzung ungültig; falsche Zugangsdaten
// werden abgelehnt, ohne Konten zu verraten.

const assert = require('node:assert/strict');
const { launch, login, shot, createRunner, ACCOUNTS, BASE_URL } = require('./helpers');

async function run() {
  const runner = createRunner('login');
  const { browser, page } = await launch('desktop-full-hd');
  try {
    await runner.check('Anmeldeseite wird vollständig angezeigt', async () => {
      await page.goto(BASE_URL + '/', { waitUntil: 'domcontentloaded' });
      assert.match(await page.title(), /Wachtwerk/);
      assert.equal(await page.isVisible('#login-form'), true);
      assert.equal(await page.isVisible('#email'), true);
      assert.equal(await page.isVisible('#password'), true);
      await shot(page, 'handbuch', '01-login-desktop');
    });

    await runner.check('Geschützte Seite ohne Anmeldung leitet zur Anmeldung', async () => {
      await page.goto(BASE_URL + '/app', { waitUntil: 'domcontentloaded' });
      assert.match(page.url(), /\/$|\/apleona\/?$/);
    });

    await runner.check('API ohne Anmeldung wird abgewiesen', async () => {
      const response = await page.request.get(BASE_URL + '/api/bootstrap');
      assert.equal(response.status(), 401);
    });

    await runner.check('Falsche Zugangsdaten werden abgelehnt', async () => {
      await page.goto(BASE_URL + '/', { waitUntil: 'domcontentloaded' });
      await page.fill('#email', 'niemand@example.invalid');
      await page.fill('#password', 'falsches-passwort');
      await page.click('#login-form button[type=submit]');
      await page.waitForTimeout(800);
      assert.equal((await page.textContent('#login-error')).trim().length > 0, true);
      assert.match(page.url(), /\/$|\/apleona\/?$/);
    });

    await runner.check('Anmeldung als Administrator funktioniert', async () => {
      await login(page, ACCOUNTS.admin);
      assert.match(page.url(), /\/app/);
      const nav = await page.$$eval('.nav-item', (items) => items.length);
      assert.ok(nav >= 5, `erwartete Navigation, gefunden: ${nav}`);
      await shot(page, 'handbuch', '02-dashboard-desktop');
    });

    await runner.check('API mit Anmeldung ist erreichbar', async () => {
      const response = await page.request.get(BASE_URL + '/api/bootstrap');
      assert.equal(response.status(), 200);
    });

    await runner.check('Abmeldung beendet die Sitzung', async () => {
      await page.goto(BASE_URL + '/app', { waitUntil: 'domcontentloaded' });
      // Abmelden über das Profilmenü der Oberfläche.
      await page.click('[data-action="profile-menu"]');
      await page.click('[data-action="logout"]');
      await page.waitForURL(/\/$/, { timeout: 10000 });
      const response = await page.request.get(BASE_URL + '/api/bootstrap');
      assert.equal(response.status(), 401);
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
