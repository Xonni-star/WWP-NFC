// Testgruppe: Rollen und Berechtigungen.
//
// Sichert ab: Mitarbeiter sehen keine Verwaltungsmenüs und erhalten auf
// Verwaltungs-APIs keinen Zugriff; Objektleitungen sehen Verwaltungsmenüs,
// dürfen aber keine Benutzer verwalten. Berechtigungen müssen serverseitig
// gelten, nicht nur in der Oberfläche ausgeblendet sein.

const assert = require('node:assert/strict');
const { launch, login, openView, createRunner, ACCOUNTS, BASE_URL } = require('./helpers');

async function csrf(page) {
  const response = await page.request.get(BASE_URL + '/api/auth/me');
  const body = await response.json();
  return body.csrfToken || '';
}

async function run() {
  const runner = createRunner('roles');
  const { browser, page } = await launch('desktop-full-hd');
  try {
    await runner.check('Mitarbeiter sieht keine Verwaltungsmenüs', async () => {
      await login(page, ACCOUNTS.employee, { waitForNav: false });
      // Erst wenn die App die Rolle am Body gesetzt hat, ist die Navigation
      // fertig gefiltert.
      await page.waitForFunction(() => document.body.classList.contains('role-employee'), { timeout: 15000 });
      const visible = await page.evaluate(() =>
        [...document.querySelectorAll('.nav-item')]
          .filter((item) => item.offsetParent !== null)
          .map((item) => item.dataset.view)
      );
      assert.ok(!visible.includes('users'), `unerwartete Ansicht: ${visible}`);
      assert.ok(!visible.includes('settings'), `unerwartete Ansicht: ${visible}`);
      assert.ok(!visible.includes('employees'), `unerwartete Ansicht: ${visible}`);
    });

    await runner.check('Mitarbeiter erhält auf Verwaltungs-API 403', async () => {
      const response = await page.request.get(BASE_URL + '/api/admin/settings');
      assert.equal(response.status(), 403);
    });

    await runner.check('Mitarbeiter kann keine Zeitbuchung für andere verändern', async () => {
      const response = await page.request.post(BASE_URL + '/api/time-tracking/events/manual', {
        headers: { 'x-csrf-token': await csrf(page) },
        data: { employeeId: 'e-001', eventType: 'check_in', eventTime: '2026-12-01T08:00', manualReason: 'test' }
      });
      assert.ok([401, 403].includes(response.status()), `unerwarteter Status ${response.status()}`);
    });

    await runner.check('Objektleitung sieht Verwaltungsmenüs', async () => {
      await login(page, ACCOUNTS.siteLead);
      // Nach dem Login liegt die Seite ggf. schon auf dem Dashboard; ein
      // waitForURL auf "dashboard" würde hier scheinbar nicht navigieren und
      // fälschlich time-out. Die Navigation wird direkt geprüft.
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.nav-item')].some((item) => item.offsetParent !== null),
        null, { timeout: 15000 }
      );
      const visible = await page.evaluate(() =>
        [...document.querySelectorAll('.nav-item')]
          .filter((item) => item.offsetParent !== null)
          .map((item) => item.dataset.view)
      );
      assert.ok(visible.includes('employees'), `Ansichten: ${visible}`);
    });

    await runner.check('Objektleitung kann keine Benutzer verwalten', async () => {
      const response = await page.request.get(BASE_URL + '/api/admin/users');
      assert.equal(response.status(), 403);
    });

    await runner.check('Abmeldung: danach ist keine API mehr erreichbar', async () => {
      const token = await csrf(page);
      await page.request.post(BASE_URL + '/api/auth/logout', { headers: { 'x-csrf-token': token } });
      const response = await page.request.get(BASE_URL + '/api/bootstrap');
      assert.ok([401, 403].includes(response.status()), `unerwarteter Status ${response.status()}`);
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
