// Testgruppe: Responsive Darstellung.
//
// Sichert ab: Die Webverwaltung bleibt auf den geforderten Auflösungen (1920×1080
// bis 390×844) bedienbar, ohne horizontales Überlaufen der Seite, und die
// Navigation (Seitenleiste bzw. Hamburger-Menü) funktioniert auf jeder Größe.

const assert = require('node:assert/strict');
const { launch, login, VIEWPORTS, shot, createRunner } = require('./helpers');

async function run() {
  const runner = createRunner('responsive');
  const { browser, page } = await launch('desktop-full-hd');
  try {
    await login(page);
    for (const [name, size] of Object.entries(VIEWPORTS)) {
      await runner.check(`Darstellung bei ${size.width}×${size.height} (${name})`, async () => {
        await page.setViewportSize(size);
        await page.goto(page.url(), { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.nav-item');
        await page.waitForTimeout(300);
        // Kein horizontales Überlaufen der Seite.
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 2, `horizontaler Überlauf: ${overflow}px`);
        // Navigation: Hamburger unterhalb von 780px (CSS-Bruchpunkt), sonst
        // sichtbare Seitenleiste.
        if (size.width < 780) {
          assert.equal(await page.isVisible('#mobile-menu'), true);
        } else {
          assert.equal(await page.isVisible('#sidebar'), true);
        }
        const folder = size.width <= 768 ? 'mobile' : 'handbuch';
        await shot(page, folder, `responsive-${name}-${size.width}x${size.height}`);
      });
    }
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
