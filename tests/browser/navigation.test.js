// Testgruppe: Navigation, Dashboard und alle Hauptansichten.
//
// Sichert ab: Jede in der Seitenleiste angebotene Ansicht ist erreichbar,
// rendert vollständig (ohne leeren Hauptbereich) und erzeugt keine
// JavaScript-Fehler. Zusätzlich entstehen die Handbuch-Screenshots.

const assert = require('node:assert/strict');
const { launch, login, openView, shot, createRunner } = require('./helpers');

const VIEWS = [
  ['dashboard', 'Überblick'],
  ['schedule', 'Dienstplanung'],
  ['employees', 'Mitarbeiter'],
  ['sites', 'Kunden & Objekte'],
  ['users', 'Benutzer & Rechte'],
  ['absences', 'Abwesenheiten'],
  ['reports', 'Berichte'],
  ['time-tracking', 'Zeiterfassung'],
  ['settings', 'Einstellungen']
];

async function run() {
  const runner = createRunner('navigation');
  const { browser, page } = await launch('desktop-full-hd');
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await login(page);

    for (const [view, title] of VIEWS) {
      await runner.check(`Ansicht "${title}" lädt vollständig`, async () => {
        await openView(page, view);
        const crumb = (await page.textContent('#crumb')).trim();
        assert.equal(crumb, title);
        const text = (await page.textContent('#page')).trim();
        assert.ok(text.length > 30, 'Hauptbereich ist leer');
        await shot(page, 'handbuch', `${String(VIEWS.findIndex(v => v[0] === view) + 2).padStart(2, '0')}-${view}-desktop`);
      });
    }

    await runner.check('Keine JavaScript-Fehler während der Navigation', async () => {
      assert.deepEqual(pageErrors, []);
    });

    await runner.check('Mobile Navigation (Hamburger) funktioniert', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(page.url(), { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#mobile-menu');
      await page.click('#mobile-menu');
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => document.querySelector('#sidebar').classList.contains('open')), true);
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
