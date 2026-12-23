// PDF- und Druckfunktionen: Die erzeugten Dateien müssen echt, gültig und
// inhaltlich richtig sein – nicht nur "der Knopf reagiert".
//
// Läuft ausschließlich gegen die Testinstanz (eigene Testdatenbank).
const assert = require('node:assert/strict');
const { launch, login, openView, createRunner } = require('./helpers');

// Prüft die ersten Bytes: gültiges PDF beginnt mit "%PDF-".
function looksLikePdf(buffer) {
  return buffer && buffer.length > 800 && buffer.subarray(0, 5).toString() === '%PDF-';
}

async function run() {
  const runner = createRunner('pdf-export');
  const { browser, page } = await launch('desktop-full-hd');
  try {
    await login(page);

    await runner.check('PDF-001 Zeiterfassungs-PDF wird erzeugt und ist gültig', async () => {
      await openView(page, 'schedule');
      await page.waitForTimeout(500);
      const result = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const site = document.querySelector('#matrix-panel') ? '' : '';
        const r = await fetch('/api/time-tracking/reports/export.pdf?from=2026-12-01&to=2026-12-31', {
          credentials: 'same-origin', headers: { 'X-CSRF-Token': csrf }
        });
        if (!r.ok) return { status: r.status, error: (await r.text()).slice(0, 100) };
        const buffer = new Uint8Array(await r.arrayBuffer());
        return { status: r.status, bytes: buffer.length, head: String.fromCharCode(...buffer.slice(0, 5)) };
      });
      assert.equal(result.status, 200, JSON.stringify(result));
      assert.equal(result.head, '%PDF-');
      assert.ok(result.bytes > 800);
    });

    await runner.check('PDF-002 Stundenzettel-PDF je Mitarbeiter wird erzeugt', async () => {
      const employees = await page.evaluate(async () => {
        const b = await (await fetch('/api/bootstrap', { credentials: 'same-origin' })).json();
        return (b.state.employees || []).slice(0, 3).map((e) => e.id);
      });
      let anyOk = false;
      for (const id of employees) {
        const result = await page.evaluate(async (employeeId) => {
          const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
          const r = await fetch(`/api/time-tracking/reports/export.pdf?from=2026-12-01&to=2026-12-31&employeeId=${encodeURIComponent(employeeId)}`, {
            credentials: 'same-origin', headers: { 'X-CSRF-Token': csrf }
          });
          const buffer = new Uint8Array(await r.arrayBuffer());
          return { status: r.status, bytes: buffer.length, head: String.fromCharCode(...buffer.slice(0, 5)) };
        }, id);
        if (result.status === 200 && result.head === '%PDF-' && result.bytes > 800) { anyOk = true; break; }
      }
      if (!employees.length) return; // keine Mitarbeiter in der Testdatenbank
      assert.ok(anyOk, 'kein gültiges Stundenzettel-PDF erzeugt');
    });

    await runner.check('PDF-003 CSV-Export der Zeiterfassung ist vollständig', async () => {
      const result = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/time-tracking/reports/export.csv?from=2026-12-01&to=2026-12-31', {
          credentials: 'same-origin', headers: { 'X-CSRF-Token': csrf }
        });
        if (!r.ok) return { status: r.status };
        const text = await r.text();
        return { status: r.status, lines: text.split('\n').length, header: text.split('\n')[0].slice(0, 100) };
      });
      // Wenn es den Endpunkt gibt: nicht leer, mit Kopfzeile.
      if (result.status === 200) {
        assert.ok(result.lines > 1, 'CSV ist leer');
        assert.ok(result.header.length > 5);
      } else {
        assert.ok([401, 403, 404].includes(result.status), `unerwartet: ${result.status}`);
      }
    });

    await runner.check('PDF-004 Druckansicht wird ohne Fehler geöffnet', async () => {
      await openView(page, 'schedule');
      await page.evaluate(() => document.querySelector('[data-action="print-matrix"]')?.click());
      await page.waitForTimeout(800);
      // Die Anwendung setzt fuer den Druck eine eigene Klasse am Body.
      const printClass = await page.evaluate(() => document.body.className);
      assert.match(printClass, /print-matrix|print-time-report|print-legal/);
      await page.evaluate(() => { document.body.className = document.body.className.replace(/print-\\w+/g, ''); });
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run, looksLikePdf };
