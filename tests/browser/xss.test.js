// XSS im echten Browser: Eine Nutzlast wird in einem Datensatz gespeichert
// und in der Oberflaeche angezeigt. Sie muss als TEXT erscheinen - niemals
// ausgefuehrt werden (kein Dialog, kein Skript-Einschub).
//
// Laeuft ausschliesslich gegen die Testinstanz.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { launch, login, openView, createRunner } = require('./helpers');

const PAYLOAD = `<img src=x onerror="window.__xssExecuted=true"><script>window.__xssExecuted=true</script>`;

function dbUrl() {
  const raw = fs.readFileSync(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env', 'utf8');
  const line = raw.split('\n').find((l) => l.startsWith('DATABASE_URL='));
  return line.slice('DATABASE_URL='.length).replace(/^'|'$/g, '');
}

async function run() {
  const runner = createRunner('xss');
  const { browser, page } = await launch('desktop-full-hd');
  let dialogs = 0;
  page.on('dialog', async (dialog) => { dialogs += 1; await dialog.dismiss(); });
  try {
    await login(page);

    // Nutzlast im Telefonfeld eines Mitarbeiters speichern (wird angezeigt) (ueber die App-API).
    const target = await page.evaluate(async (payload) => {
      let boot = await (await fetch('/api/bootstrap')).json();
      let first = boot.state.employees[0];
      const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
      if (!first) {
        // Unabhaengig von der Reihenfolge der Testgruppen: eigenen Datensatz anlegen.
        first = { id: `xss-test-${Date.now()}`, first: 'XSS', last: 'Test', number: 'XSS-1', status: 'Aktiv' };
        const r = await fetch('/api/state', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ version: boot.version, state: {
            employees: [...boot.state.employees, first],
            customers: boot.state.customers, sites: boot.state.sites, shifts: boot.state.shifts, absences: boot.state.absences } })
        });
        if (!r.ok) throw new Error(`Testmitarbeiter konnte nicht angelegt werden: ${r.status}`);
        boot = await (await fetch('/api/bootstrap')).json();
      }
      const r = await fetch('/api/state', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ version: boot.version, state: {
          employees: boot.state.employees.map((e) => (e.id === first.id ? { ...e, phone: payload } : e)),
          customers: boot.state.customers, sites: boot.state.sites, shifts: boot.state.shifts, absences: boot.state.absences } })
      });
      return { id: first.id, originalNote: first.phone || '', ok: r.ok };
    }, PAYLOAD);
    assert.ok(target.ok, 'Nutzlast konnte nicht gespeichert werden');

    await runner.check('XS-001 Nutzlast wird in der Mitarbeiterliste als Text angezeigt', async () => {
      await page.reload();
      await page.waitForSelector('.nav-item');
      await openView(page, 'employees');
      await page.waitForTimeout(700);
      const executed = await page.evaluate(() => Boolean(window.__xssExecuted));
      assert.equal(executed, false, 'XSS wurde ausgefuehrt!');
      assert.equal(dialogs, 0, 'Ein Dialog wurde geoeffnet');
      // Als Text sichtbar: das rohe Markup steht im Textinhalt, nicht als Element.
      const text = await page.textContent('#page');
      assert.ok(text.includes('<img src=x'), 'Nutzlast fehlt im Text (nicht gespeichert?)');
      const injectedElements = await page.evaluate(() => document.querySelectorAll('#page img[src="x"]').length);
      assert.equal(injectedElements, 0, 'Das <img> wurde als Element eingefuegt');
    });

    await runner.check('XS-002 Nutzlast auch im Bearbeiten-Dialog nur Text', async () => {
      await page.evaluate((id) => document.querySelector(`[data-action="edit-employee"][data-id="${id}"]`)?.click(), target.id);
      await page.waitForSelector('#entity-form', { timeout: 8000 });
      await page.waitForTimeout(400);
      const executed = await page.evaluate(() => Boolean(window.__xssExecuted));
      assert.equal(executed, false, 'XSS wurde im Dialog ausgefuehrt!');
      const fieldValue = await page.inputValue('#entity-form [name="phone"]').catch(() => '');
      assert.equal(fieldValue, PAYLOAD, 'Das Feld ist veraendert');
      const injected = await page.evaluate(() => document.querySelectorAll('#entity-form img[src="x"]').length);
      assert.equal(injected, 0);
      await page.evaluate(() => document.querySelector('[data-action="close-modal"]')?.click());
    });

    // Aufraeumen: urspruengliche Notiz zurueckschreiben.
    await page.evaluate(async (original) => {
      const boot = await (await fetch('/api/bootstrap')).json();
      const first = boot.state.employees[0];
      const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
      await fetch('/api/state', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ version: boot.version, state: {
          employees: boot.state.employees.map((e) => (e.id === first.id ? { ...e, phone: original } : e)),
          customers: boot.state.customers, sites: boot.state.sites, shifts: boot.state.shifts, absences: boot.state.absences } })
      });
    }, target.originalNote);
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
