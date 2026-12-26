// Testgruppe: Online-Wachbuch im Browser.
//
// Geprüft werden die echten UI-Flüsle (erfassen, nachtragen, stornieren,
// Anhang) sowie die serverseitige Durchsetzung: Mitarbeiter sehen nur eigene
// Einträge, fremde Einträge/Anlagen und den Audit sind gesperrt, ungültige
// Objektzuordnungen werden abgelehnt. Läuft ausschließlich gegen die Testinstanz
// auf 8099 mit synthetischen Testdaten.
const assert = require('node:assert/strict');
const { launch, login, createRunner, ACCOUNTS, BASE_URL } = require('./helpers');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zm1sAAAAASUVORK5CYII=', 'base64');

async function openWachbuch(page) {
  await page.click('.nav-item[data-view="wachbuch"]');
  await page.waitForFunction(() => {
    const count = document.querySelector('#wb-count');
    return count && !count.textContent.includes('Lade');
  }, { timeout: 15000 });
}

async function csrf(page) {
  const response = await page.request.get(BASE_URL + '/api/auth/me');
  const body = await response.json().catch(() => ({}));
  return body.csrfToken || '';
}

function localInputValue(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Die Testdatenbank wird je Lauf neu/tagesaktuell geseedet (CI) oder kann
// noch die Zuordnung des Vortags enthalten (lokale Testinstanz). Deshalb
// weder Datum noch Objekt fest verdrahten, sondern über die Server-API eine
// aktive Zuordnung des Mitarbeiters innerhalb der letzten 24 h holen.
async function pickAssignment(page, employeeId) {
  const now = Date.now();
  const candidates = [new Date(now - 5 * 60 * 1000)];
  for (let hours = 12; hours <= 23; hours += 2) candidates.push(new Date(now - hours * 60 * 60 * 1000));
  for (const at of candidates) {
    const res = await page.request.get(`${BASE_URL}/api/wachbuch/object-assignments?employeeId=${encodeURIComponent(employeeId)}&from=${encodeURIComponent(at.toISOString())}`);
    if (!res.ok()) continue;
    const data = await res.json().catch(() => ({}));
    const active = (data.active || []).find((a) => a && a.siteId);
    if (active) return { at, siteId: active.siteId };
  }
  throw new Error(`Keine aktive Objektzuordnung für ${employeeId} innerhalb der letzten 24 h gefunden`);
}

async function run() {
  const runner = createRunner('wachbuch-ui');
  const { browser, page } = await launch('desktop-standard');
  let foreignId = null;
  try {
    // ---- Admin: vollständiger CRUD-Fluss über die Oberfläche ----
    await runner.check('W1 Admin: erfassen, nachtragen und stornieren im UI', async () => {
      await login(page, ACCOUNTS.admin);
      await openWachbuch(page);

      const title = 'W1 Admin ' + Date.now();
      const assignment = await pickAssignment(page, 'e1');
      await page.click('[data-wa="new"]');
      await page.waitForSelector('#wb-form', { timeout: 15000 });
      await page.selectOption('#wb-site', assignment.siteId);
      await page.fill('#wb-occuredAt', localInputValue(assignment.at));
      await page.fill('#wb-title', title);
      await page.fill('#wb-text', 'Eintrag aus dem Browser-Test für das Online-Wachbuch.');
      await page.click('[data-wa="submit-form"]');

      const row = page.locator('.wb-row', { hasText: title }).first();
      await row.waitFor({ timeout: 15000 });
      await row.click();
      await page.waitForSelector('#wb-detail-title', { timeout: 15000 });
      assert.ok((await page.textContent('#wb-detail-title')).includes(title));

      await page.click('[data-wa="amend"]');
      await page.waitForSelector('#wb-form', { timeout: 15000 });
      await page.fill('#wb-reason', 'UI-Nachtragen mit Begründung.');
      await page.fill('#wb-title', title + ' (geändert)');
      await page.click('[data-wa="submit-form"]');
      await page.waitForFunction(() => {
        const t = document.querySelector('#wb-detail-title');
        return t && t.textContent.includes('(geändert)');
      }, { timeout: 15000 });

      await page.click('[data-wa="cancel"]');
      await page.waitForSelector('#wb-cancel-form', { timeout: 15000 });
      await page.fill('#wb-cancel-form textarea', 'UI-Stornierung mit Begründung.');
      await page.click('[data-wa="submit-cancel"]');
      await page.waitForFunction((needle) => {
        const row = [...document.querySelectorAll('.wb-row')].find((r) => r.textContent.includes(needle));
        return Boolean(row && row.textContent.includes('Storniert'));
      }, title, { timeout: 15000 });
      const cancelled = page.locator('.wb-row', { hasText: title }).first();
      assert.ok((await cancelled.textContent()).includes('Storniert'), 'Stornierung nicht in der Liste sichtbar');
    });

    // ---- Employee: eigenes Eintrag, Anhang, Nachtragen, Fremdzugriff ----
    await runner.check('W2 Employee: eigener Eintrag, Anhang, Nachtragen und Sperren', async () => {
      await login(page, ACCOUNTS.employee);
      await openWachbuch(page);

      const meta = await page.evaluate(async () => (await fetch('/api/wachbuch/meta', { credentials: 'same-origin' })).json());
      assert.equal(meta.role, 'employee');
      assert.ok(meta.employeeId, 'Employee-ID fehlt');

      await page.click('[data-wa="new"]');
      await page.waitForSelector('#wb-form', { timeout: 15000 });
      const hiddenEmployee = await page.$eval('#wb-form input[name="employeeId"]', (el) => ({ value: el.value, type: el.type }));
      assert.equal(hiddenEmployee.value, meta.employeeId, 'Formular sendet nicht den eigenen Mitarbeiter');
      assert.equal(hiddenEmployee.type, 'hidden');

      const title = 'W2 Employee ' + Date.now();
      const assignment = await pickAssignment(page, meta.employeeId);
      await page.selectOption('#wb-site', assignment.siteId);
      await page.fill('#wb-occuredAt', localInputValue(assignment.at));
      await page.fill('#wb-title', title);
      await page.fill('#wb-text', 'Eintrag des Mitarbeiters aus dem Browser-Test.');
      await page.click('[data-wa="submit-form"]');
      const row = page.locator('.wb-row', { hasText: title }).first();
      await row.waitFor({ timeout: 15000 });
      await row.click();
      await page.waitForSelector('#wb-detail-title', { timeout: 15000 });

      // Anhang hochladen und sichtbar machen.
      await page.setInputFiles('input[data-wa="attach"]', { name: 'wachbuch-test.png', mimeType: 'image/png', buffer: PNG });
      await page.waitForFunction(() => document.querySelector('#wb-attachments')?.textContent.includes('wachbuch-test.png'), { timeout: 15000 });

      // Eigenen Eintrag nachtragen.
      await page.click('[data-wa="amend"]');
      await page.waitForSelector('#wb-form', { timeout: 15000 });
      await page.fill('#wb-reason', 'Employee-Nachtragen aus dem Browser-Test.');
      await page.fill('#wb-title', title + ' (employee geändert)');
      await page.click('[data-wa="submit-form"]');
      await page.waitForFunction(() => {
        const t = document.querySelector('#wb-detail-title');
        return t && t.textContent.includes('(employee geändert)');
      }, { timeout: 15000 });

      // Fremde Einträge/Anlagen und Audit müssen gesperrt sein.
      if (foreignId) {
        const foreign = await page.request.get(`${BASE_URL}/api/wachbuch/entries/${foreignId}`);
        assert.ok([403, 404].includes(foreign.status()), `Fremder Eintrag war lesbar (${foreign.status()})`);
      }
      const foreignCreate = await page.request.post(`${BASE_URL}/api/wachbuch/entries`, {
        data: {
          employeeId: 'e2', siteId: 's2', categoryId: 'cat-vorfall', entryType: 'vorfall',
          title: 'W2 Fremder Eintrag', text: 'Sollte abgelehnt werden.',
          occurredAt: assignment.at.toISOString(), source: 'web'
        },
        headers: { 'x-csrf-token': await csrf(page) }
      });
      assert.ok([403, 404].includes(foreignCreate.status()), `Mitarbeiter konnte fremden Eintrag anlegen (${foreignCreate.status()})`);
      const audit = await page.request.get(`${BASE_URL}/api/wachbuch/audit`);
      assert.ok([403, 404].includes(audit.status()), `Mitarbeiter hatte Audit-Zugriff (${audit.status()})`);
    });

    // ---- Admin: ungültige Zuordnung und Audit-Kette ----
    await runner.check('W3 Admin: unzulässige Zuordnung abgelehnt, Audit-Kette gültig', async () => {
      await login(page, ACCOUNTS.admin);
      await openWachbuch(page);

      const token = await csrf(page);
      const assignment = await pickAssignment(page, 'e1');
      // Negativtest: ein Objekt, das dem Mitarbeiter gerade NICHT zugeordnet
      // ist (die Seed-Daten koennen je nach Stand mehrere Objekte zuordnen).
      const meta = await page.evaluate(async () => (await fetch('/api/wachbuch/meta', { credentials: 'same-origin' })).json());
      const allowedSites = await page.evaluate(async (at) => {
        const res = await fetch(`/api/wachbuch/object-assignments?employeeId=e1&from=${encodeURIComponent(at)}`, { credentials: 'same-origin' });
        return ((await res.json()).active || []).map((a) => a.siteId);
      }, assignment.at.toISOString());
      const foreignSite = meta.sites.map((s) => s.id).find((id) => !allowedSites.includes(id));
      assert.ok(foreignSite, 'Kein nicht zugeordnetes Objekt für den Negativtest vorhanden');
      const bad = await page.request.post(`${BASE_URL}/api/wachbuch/entries`, {
        data: {
          employeeId: 'e1', siteId: foreignSite, categoryId: 'cat-vorfall', entryType: 'vorfall',
          title: 'W3 Ungültige Zuordnung', text: 'Sollte abgelehnt werden.',
          occurredAt: assignment.at.toISOString(), source: 'web'
        },
        headers: { 'x-csrf-token': token }
      });
      assert.equal(bad.status(), 422, 'Ungültige Objektzuordnung wurde nicht mit 422 abgelehnt');

      const verify = await page.request.post(`${BASE_URL}/api/wachbuch/audit/verify`, {
        data: { limit: 1000 },
        headers: { 'x-csrf-token': token }
      });
      assert.equal(verify.status(), 200);
      const data = await verify.json();
      assert.equal(data.ok, true, 'Audit-Kette ist nicht gültig');
      assert.ok(data.checked > 0, 'Audit-Kette wurde nicht geprüft');
      assert.ok((await page.textContent('#wb-audit')).includes('Audit'), 'Audit-Bereich für Admin fehlt');
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
