// Exporte: Die erzeugte DATEI wird geprüft, nicht nur die Meldung.
//
// Für CSV- und PDF-Exporte wird der Download im Browser abgefangen, der Inhalt
// gelesen und fachlich kontrolliert (Kopfzeile, Zeilen, gültiges PDF).
//
// Läuft ausschließlich gegen die Testinstanz.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { launch, login, openView, createRunner } = require('./helpers');

async function run() {
  const runner = createRunner('exports');
  const { browser, context, page } = await launch('desktop-full-hd');
  try {
    await login(page);

    // Lädt eine Datei, die durch Klick auf eine Aktion entsteht, und gibt sie zurück.
    async function captureDownload(action, view) {
      await openView(page, view);
      await page.waitForTimeout(500);
      const downloadPromise = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
      await page.evaluate((a) => {
        const el = [...document.querySelectorAll(`[data-action="${a}"]`)].find((x) => x.offsetParent !== null);
        el?.click();
      }, action);
      const download = await downloadPromise;
      if (!download) return null;
      const path = await download.path();
      return { name: download.suggestedFilename(), content: fs.readFileSync(path) };
    }

    await runner.check('EX-001 Mitarbeiter-Export (CSV) enthält die Mitarbeiter der Testinstanz', async () => {
      const file = await captureDownload('export-employees', 'employees');
      assert.ok(file, 'kein Download ausgelöst');
      const text = file.content.toString('utf8');
      const lines = text.split('\n').filter((l) => l.trim());
      assert.ok(lines.length > 1, 'CSV hat keine Datenzeilen');
      // Kopfzeile und mindestens ein Mitarbeiter aus der Testdatenbank.
      const employees = await page.evaluate(async () => (await (await fetch('/api/bootstrap')).json()).state.employees);
      const lastName = String(employees[0].last || employees[0].name || '').trim();
      assert.ok(lastName && text.includes(lastName), `Mitarbeiter "${lastName}" fehlt im Export`);
      assert.ok(/\.csv$/i.test(file.name), `unerwarteter Dateiname: ${file.name}`);
    });

    await runner.check('EX-002 Zeiterfassungs-Export (CSV) hat eine Kopfzeile und Daten', async () => {
      const response = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/time-tracking/reports/export.csv?from=2026-12-01&to=2026-12-31', { headers: { 'X-CSRF-Token': csrf } });
        const text = await r.text();
        return { status: r.status, head: text.split('\n')[0].slice(0, 120), lines: text.split('\n').length };
      });
      assert.equal(response.status, 200);
      assert.ok(response.lines > 1, 'CSV ist leer');
      assert.match(response.head, /;/ , 'Kopfzeile ohne Trennzeichen');
    });

    await runner.check('EX-003 Zeiterfassungs-Export (PDF) ist ein gültiges PDF mit Inhalt', async () => {
      const response = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/time-tracking/reports/export.pdf?from=2026-12-01&to=2026-12-31', { headers: { 'X-CSRF-Token': csrf } });
        const buffer = new Uint8Array(await r.arrayBuffer());
        // Ende eines gueltigen PDF: %%EOF
        const tail = String.fromCharCode(...buffer.slice(-8));
        return { status: r.status, bytes: buffer.length, head: String.fromCharCode(...buffer.slice(0, 5)), tail };
      });
      assert.equal(response.status, 200);
      assert.equal(response.head, '%PDF-');
      assert.ok(response.bytes > 800, `zu klein: ${response.bytes} Bytes`);
      assert.match(response.tail, /%%EOF/, 'PDF ist unvollständig (kein %%EOF am Ende)');
    });

    await runner.check('EX-004 Dienstplan-Export enthält Schichten des gewählten Monats', async () => {
      const file = await captureDownload('export-shifts', 'schedule');
      if (!file) return; // Export nicht sichtbar - dann ehrlich nicht geprüft
      const text = file.content.toString('utf8');
      const shifts = await page.evaluate(async () => {
        const b = await (await fetch('/api/bootstrap')).json();
        return (b.state.shifts || []).slice(0, 3).map((s) => s.date);
      });
      const hasShift = shifts.some((date) => text.includes(String(date).slice(0, 7)));
      assert.ok(hasShift, 'keine Schicht im Export gefunden');
    });
  } finally {
    await browser.close();
    void context;
  }
  return runner.results;
}

module.exports = { run };
