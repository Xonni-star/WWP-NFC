// Navigations- und Ansichts-Test: Alle Menüpunkte der Webverwaltung öffnen,
// jede Ansicht muss laden, Inhalte zeigen und darf keinen JavaScript-Fehler
// erzeugen.
//
// Läuft ausschließlich gegen die Testinstanz (eigene Testdatenbank,
// synthetische Daten – keine Produktivdaten).
const assert = require('node:assert/strict');
const { launch, login, openView, shot, createRunner } = require('./helpers');

// Alle Ansichten der Webverwaltung (aus server/views/app.html).
const VIEWS = [
  ['dashboard', 'Überblick'],
  ['schedule', 'Dienstplanung'],
  ['employees', 'Mitarbeiter'],
  ['sites', 'Kunden & Objekte'],
  ['absences', 'Abwesenheiten'],
  ['time-tracking', 'Zeiterfassung'],
  ['reports', 'Berichte'],
  ['users', 'Benutzer'],
  ['settings', 'Einstellungen']
];

async function run() {
  const runner = createRunner('views');
  const { browser, page } = await launch('desktop-full-hd');
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error.message).slice(0, 160)));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text().slice(0, 160)); });

  try {
    await login(page);
    for (const [view, title] of VIEWS) {
      await runner.check(`V-${view}: Ansicht "${title}" lädt mit Inhalt`, async () => {
        errors.length = 0;
        await openView(page, view);
        await page.waitForFunction(
          (value) => document.querySelector('#page')?.innerText.includes(value),
          title, { timeout: 10000 }
        );
        const text = await page.textContent('#page');
        assert.ok(text && text.trim().length > 40, 'Ansicht zeigt kaum Inhalt');
        assert.deepEqual(errors, [], `JavaScript-Fehler: ${errors.join(' | ')}`);
        await shot(page, 'browser-tests', `ansicht-${view}`);
      });
    }
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
