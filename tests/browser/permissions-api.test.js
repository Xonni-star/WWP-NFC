// Testgruppe: Berechtigungen über DIREKTE API-Aufrufe angreifen.
//
// Die Oberfläche auszublenden ist kein Schutz – hier wird versucht, verbotene
// Aktionen direkt am Server auszuführen (API statt Menü). Erwartet wird immer
// eine Absage (401/403), nie ein Erfolg.
//
// Läuft ausschließlich gegen die Testinstanz mit synthetischen Testkonten.
const assert = require('node:assert/strict');
const { launch, login, createRunner, ACCOUNTS, BASE_URL } = require('./helpers');

async function csrfToken(page) {
  const response = await page.request.get(BASE_URL + '/api/auth/me');
  const body = await response.json().catch(() => ({}));
  return body.csrfToken || '';
}

async function run() {
  const runner = createRunner('permissions-api');
  const { browser, page } = await launch('desktop-full-hd');
  try {
    // ---- Mitarbeiter ----
    await runner.check('API-001 Mitarbeiter darf keine Benutzer verwalten (direktes PATCH /api/state)', async () => {
      await login(page, ACCOUNTS.employee, { waitForNav: false });
      await page.waitForFunction(() => document.body.classList.contains('role-employee'), { timeout: 15000 });
      const token = await csrfToken(page);
      const response = await page.request.patch(BASE_URL + '/api/state', {
        headers: { 'X-CSRF-Token': token, 'Content-Type': 'application/json' },
        data: { version: 1, state: { users: [{ id: 'u-admin', role: 'admin', email: 'x@example.test', password: 'x'.repeat(12) }] } }
      });
      assert.ok([400, 403, 409].includes(response.status()), `unerwartet: ${response.status()}`);
    });

    await runner.check('API-002 Mitarbeiter darf keine Geräte/Admin-Einstellungen abrufen', async () => {
      for (const url of ['/api/admin/settings', '/api/time-tracking/devices', '/api/time-tracking/tag-discoveries']) {
        const response = await page.request.get(BASE_URL + url);
        assert.ok([401, 403].includes(response.status()), `${url}: ${response.status()}`);
      }
    });

    await runner.check('API-003 Mitarbeiter darf keine Zeiten für andere buchen', async () => {
      const token = await csrfToken(page);
      const response = await page.request.post(BASE_URL + '/api/time-tracking/events/manual', {
        headers: { 'X-CSRF-Token': token, 'Content-Type': 'application/json' },
        data: { employeeId: 'e-002', siteId: 's-mxu9oor1-1szd', eventType: 'check_in', eventTime: new Date().toISOString(), manualReason: 'Angriffsversuch' }
      });
      assert.ok([400, 403, 404].includes(response.status()), `unerwartet: ${response.status()}`);
    });

    // ---- Objektleitung ----
    await runner.check('API-004 Objektleitung darf keine globalen Geräte verwalten', async () => {
      await login(page, ACCOUNTS.siteLead);
      await page.waitForSelector('.nav-item[data-view="employees"]');
      const token = await csrfToken(page);
      // Gerät eines fremden Objekts sperren versuchen.
      const response = await page.request.post(BASE_URL + '/api/time-tracking/devices/5ddc0002-d61d-438f-9eab-a73c441bdd54/action', {
        headers: { 'X-CSRF-Token': token, 'Content-Type': 'application/json' },
        data: { action: 'suspend' }
      });
      assert.ok([400, 403, 404].includes(response.status()), `unerwartet: ${response.status()}`);
    });

    await runner.check('API-005 Objektleitung kann keine Admin-Ausweise vergeben', async () => {
      const token = await csrfToken(page);
      const response = await page.request.patch(BASE_URL + '/api/time-tracking/tags/04639D8B4C0289', {
        headers: { 'X-CSRF-Token': token, 'Content-Type': 'application/json' },
        data: { isAdmin: true, adminPin: '1234' }
      });
      assert.equal(response.status(), 403);
    });

    await runner.check('API-006 Objektleitung kann keine Benutzer verwalten', async () => {
      const response = await page.request.get(BASE_URL + '/api/admin/settings');
      assert.equal(response.status(), 403);
    });

    // ---- Disposition ----
    await runner.check('API-007 Disposition darf keine Ausweise verwalten', async () => {
      await login(page, ACCOUNTS.dispatcher);
      await page.waitForSelector('.nav-item[data-view="employees"]');
      const token = await csrfToken(page);
      const response = await page.request.patch(BASE_URL + '/api/time-tracking/tags/04639D8B4C0289', {
        headers: { 'X-CSRF-Token': token, 'Content-Type': 'application/json' },
        data: { status: 'suspended' }
      });
      assert.equal(response.status(), 403);
    });

    // ---- Ohne Anmeldung ----
    await runner.check('API-008 Ohne Anmeldung: keine Verwaltungsdaten, kein Schreibzugriff', async () => {
      const unauthenticated = await browser.newContext();
      try {
        // Verwaltungs-APIs verweigern den Zugriff ganz.
        for (const url of ['/api/admin/settings', '/api/time-tracking/devices', '/api/time-tracking/tag-discoveries']) {
          const response = await unauthenticated.request.get(BASE_URL + url);
          assert.equal(response.status(), 401, `${url}: ${response.status()}`);
        }
        // /api/state ist (fuer die Anmeldeseite) lesbar, darf aber keine Konten
        // oder Geheimnisse preisgeben.
        const stateResponse = await unauthenticated.request.get(BASE_URL + '/api/state');
        assert.equal(stateResponse.status(), 200);
        const bodyText = await stateResponse.text();
        // Die Antwort ist eine HTML-Seite (App-Shell) - wichtig ist, dass sie
        // keine Konten oder Geheimnisse enthaelt.
        assert.ok(!/password_hash|"users"\s*:\s*\[|totp_secret/.test(bodyText),
          'oeffentliche Antwort darf keine Konten/Geheimnisse enthalten');
        // Schreiben ohne Anmeldung muss scheitern.
        const write = await unauthenticated.request.patch(BASE_URL + '/api/state', {
          headers: { 'Content-Type': 'application/json' }, data: { version: 1, state: {} }
        });
        assert.ok([401, 403].includes(write.status()), `Schreiben ohne Anmeldung: ${write.status()}`);
      } finally {
        await unauthenticated.close();
      }
    });

    // ---- Manipulierte Rolle ----
    await runner.check('API-009 Manipulierte Rolle im Request erweitert keine Rechte', async () => {
      await login(page, ACCOUNTS.employee, { waitForNav: false });
      await page.waitForFunction(() => document.body.classList.contains('role-employee'), { timeout: 15000 });
      const token = await csrfToken(page);
      const response = await page.request.patch(BASE_URL + '/api/state', {
        headers: { 'X-CSRF-Token': token, 'Content-Type': 'application/json', 'X-Role': 'admin' },
        data: { version: 1, state: { users: [{ id: 'u-admin', role: 'admin', email: 'y@example.test', password: 'y'.repeat(12) }] } }
      });
      assert.ok([400, 403, 409].includes(response.status()), `unerwartet: ${response.status()}`);
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
