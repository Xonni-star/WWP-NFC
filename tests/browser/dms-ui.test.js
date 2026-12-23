// DMS-Oberflaeche im Browser: Die Ansicht muss laden, alle Tabs muessen
// funktionieren und die erwarteten Inhalte anzeigen - kein toter Knopf.
const assert = require('node:assert/strict');
const { launch, login, createRunner } = require('./helpers');

async function run() {
  const runner = createRunner('dms-ui');
  const { browser, page } = await launch('desktop-full-hd');
  const jsErrors = [];
  page.on('pageerror', (error) => jsErrors.push(String(error.stack || error.message).slice(0, 300)));
  try {
    await login(page);

    await runner.check('DU-001 DMS-Menuepunkt ist sichtbar und die Ansicht laedt', async () => {
      await page.click('[data-view="dms"]');
      await page.waitForSelector('[data-action="dms-tab"]', { timeout: 15000 });
      const title = await page.textContent('#page h1');
      assert.match(title, /Dokument/i);
      const cards = await page.locator('.role-card').count();
      assert.ok(cards >= 4, `Kennzahlen fehlen (${cards})`);
    });

    await runner.check('DU-002 Alle Tabs oeffnen sich und zeigen Inhalt', async () => {
      for (const tab of ['personal', 'sites', 'customers', 'archive', 'documents']) {
        const btn = await page.locator(`[data-action="dms-tab"][data-tab="${tab}"]`);
        await btn.click();
        // Auf den aktiven Tab warten (Zustand, nicht feste Zeit).
        await page.waitForFunction((t) => document.querySelector(`[data-action="dms-tab"][data-tab="${t}"]`)?.classList.contains('btn-primary'), tab, { timeout: 10000 });
      }
      assert.equal(jsErrors.length, 0, jsErrors[0] || '');
    });

    await runner.check('DU-003 Kunden & Vertraege zeigt die Kunden der Testinstanz', async () => {
      await page.click('[data-action="dms-tab"][data-tab="customers"]');
      // Warten, bis das Kundenpanel wirklich gerendert ist (nicht nur der Tab-Knopf).
      await page.waitForSelector('table:has-text("KUNDE")', { timeout: 15000 });
      const text = await page.textContent('#page');
      assert.match(text, /DOKUMENTE|KUNDE/);
    });

    await runner.check('DU-004 Archiv-Tab zeigt den leeren Zustand korrekt', async () => {
      await page.click('[data-action="dms-tab"][data-tab="archive"]');
      await page.waitForFunction(() => document.querySelector('[data-action="dms-tab"][data-tab="archive"]')?.classList.contains('btn-primary'), null, { timeout: 10000 });
      const text = await page.textContent('#page');
      assert.match(text, /Archiv/);
      assert.match(text, /Keine Dokumente vorhanden|Hochladen/);
    });

    await runner.check('DU-005 Upload-Knopf oeffnet die Dateiauswahl (kein toter Knopf)', async () => {
      await page.click('[data-action="dms-tab"][data-tab="documents"]');
      await page.waitForTimeout(500);
      // Dateiauswahl-Dialog abfangen: prüfen, dass ein input[type=file] erzeugt und geklickt wird.
      const clicked = await page.evaluate(() => {
        let seen = null;
        const original = HTMLInputElement.prototype.click;
        HTMLInputElement.prototype.click = function () { if (this.type === 'file') { seen = this.accept; this.dispatchEvent(new Event('cancel')); return; } return original.call(this); };
        document.querySelector('[data-action="dms-new"]')?.click();
        HTMLInputElement.prototype.click = original;
        return seen;
      });
      assert.ok(clicked !== null, 'Es wurde kein Dateiauswahl-Dialog geoeffnet');
      assert.match(clicked, /pdf/);
    });

    await runner.check('DU-006 Keine JavaScript-Fehler in der DMS-Ansicht', async () => {
      assert.equal(jsErrors.length, 0, jsErrors[0] || '');
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
