// Einstellungen: Unternehmensdaten und Server-/E-Mail-Einstellungen.
//
// Geprüft wird:
//  - Unternehmensdaten lassen sich speichern und bleiben nach Neuladen erhalten.
//  - Server-Einstellungen sind abrufbar; SMTP-Passwörter kommen NIE zurück.
//  - Ungültige Werte (Domain, Port, Absenderadresse) werden abgewiesen.
//  - Testmail ohne SMTP-Konfiguration gibt einen verständlichen Fehler.
//
// Läuft ausschließlich gegen die Testinstanz; keine echten E-Mails.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { launch, login, openView, shot, createRunner } = require('./helpers');

function dbOne() {
  // Wird nicht gebraucht: die Einstellungen liegen im Zustand/Server-Settings.
}

async function run() {
  const runner = createRunner('settings');
  const { browser, page } = await launch('desktop-full-hd');
  const originalCompany = {};
  try {
    await login(page);

    await runner.check('EI-001 Unternehmensdaten speichern und nach Neuladen behalten', async () => {
      await openView(page, 'settings');
      await page.waitForSelector('#company-form [name="phone"]', { timeout: 10000 });
      const before = await page.inputValue('#company-form [name="phone"]');
      originalCompany.phone = before;
      const newPhone = '030 ' + Date.now().toString().slice(-6);
      await page.fill('#company-form [name="phone"]', newPhone);
      await page.click('#company-form button[type=submit]');
      await page.waitForTimeout(1500);
      await page.reload();
      await page.waitForSelector('.nav-item');
      await openView(page, 'settings');
      await page.waitForSelector('#company-form [name="phone"]');
      assert.equal(await page.inputValue('#company-form [name="phone"]'), newPhone);
      await shot(page, 'browser-tests', 'einstellungen');
      // Zurücksetzen.
      await page.fill('#company-form [name="phone"]', before);
      await page.click('#company-form button[type=submit]');
      await page.waitForTimeout(1200);
    });

    await runner.check('EI-002 Server-Einstellungen abrufbar, SMTP-Passwort wird nie zurückgegeben', async () => {
      const result = await page.evaluate(async () => {
        const r = await fetch('/api/admin/settings', { credentials: 'same-origin' });
        const body = await r.json().catch(() => ({}));
        return { status: r.status, keys: Object.keys(body.settings || {}), passValue: (body.settings || {}).smtpPass };
      });
      assert.equal(result.status, 200);
      // Das Feld darf existieren, aber niemals das Passwort enthalten (immer leer).
      assert.equal(result.passValue, '', 'SMTP-Passwort darf nicht zurückgegeben werden');
      assert.ok(result.keys.includes('breakAutoCheckoutMinutes'), JSON.stringify(result.keys));
    });

    await runner.check('EI-003 Ungültige Domain wird abgewiesen', async () => {
      const status = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/admin/settings', {
          method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ publicUrl: 'keine-domain' })
        });
        return r.status;
      });
      assert.equal(status, 400);
    });

    await runner.check('EI-004 Ungültiger SMTP-Port wird abgewiesen', async () => {
      const status = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/admin/settings', {
          method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ smtpHost: 'smtp.example.test', smtpPort: 99999 })
        });
        return r.status;
      });
      assert.equal(status, 400);
    });

    await runner.check('EI-005 Testmail ohne SMTP-Konfiguration gibt verständlichen Fehler', async () => {
      const result = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/admin/settings/test-mail', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ to: 'test@example.test' })
        });
        return { status: r.status, error: (await r.json().catch(() => ({}))).error || '' };
      });
      // Entweder sauber abgewiesen oder (bei konfiguriertem SMTP) versendet - nie ein Absturz.
      assert.ok([200, 400, 502].includes(result.status), String(result.status));
      if (result.status !== 200) assert.ok(result.error.length > 5, 'Fehlermeldung fehlt');
    });

    await runner.check('EI-005b Ungültige Empfängeradresse wird abgewiesen', async () => {
      const status = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/admin/settings/test-mail', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ to: 'keine-mail' })
        });
        return r.status;
      });
      assert.equal(status, 400);
    });

    await runner.check('EI-006 Pausen-Einstellung speichern und wieder lesen', async () => {
      const result = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const current = (await (await fetch('/api/admin/settings')).json()).settings;
        const r = await fetch('/api/admin/settings', {
          method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ ...current, breakAutoCheckoutMinutes: 45 })
        });
        const after = (await (await fetch('/api/admin/settings')).json()).settings;
        // Zurücksetzen auf den ursprünglichen Wert.
        await fetch('/api/admin/settings', {
          method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ ...after, breakAutoCheckoutMinutes: current.breakAutoCheckoutMinutes })
        });
        return { status: r.status, value: after.breakAutoCheckoutMinutes, before: current.breakAutoCheckoutMinutes };
      });
      assert.equal(result.status, 200);
      assert.equal(result.value, 45);
    });

    await runner.check('EI-007 Ungültige Pausen-Einstellung wird abgewiesen', async () => {
      const status = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/admin/settings', {
          method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ breakAutoCheckoutMinutes: 9999 })
        });
        return r.status;
      });
      assert.equal(status, 400);
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
