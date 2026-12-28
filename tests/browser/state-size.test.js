'use strict';

// Regressionstest fuer den groessen /api/state-Payload: Der komplette State
// ist groesser als die uebrigen JSON-Endpunkte. Die Route braucht ein hoeheres
// Body-Limit als die globalen 512 KiB, die Fehlerantwort muss 413 liefern.

const assert = require('node:assert/strict');
const { launch, login, createRunner, ACCOUNTS, BASE_URL } = require('./helpers');

async function csrf(page) {
  const response = await page.request.get(BASE_URL + '/api/auth/me');
  return (await response.json()).csrfToken || '';
}

async function run() {
  const runner = createRunner('state-size');
  const { browser, page } = await launch('desktop-full-hd');
  try {
    await runner.check('Payload ueber 512 KiB /api/state wird gespeichert', async () => {
      await login(page, ACCOUNTS.admin);
      const bootstrap = await (await page.request.get(BASE_URL + '/api/bootstrap')).json();
      const state = bootstrap.state;
      const big = 'x'.repeat(560000);
      state.changeLog = Array.isArray(state.changeLog) ? state.changeLog : [];
      state.changeLog.push({
        id: `test-large-${Date.now()}`,
        at: new Date().toISOString(),
        byId: bootstrap.user.id,
        byName: bootstrap.user.name,
        byRole: bootstrap.user.role,
        employeeId: null,
        siteId: null,
        action: 'test-large-payload',
        detail: big,
        reason: 'test'
      });
      const token = await csrf(page);
      const response = await page.request.patch(BASE_URL + '/api/state', {
        headers: { 'content-type': 'application/json', 'x-csrf-token': token },
        data: { version: bootstrap.version, state }
      });
      assert.equal(response.status(), 200, await response.text());
    });

    await runner.check('Payload ueber 2 MiB liefert 413', async () => {
      await login(page, ACCOUNTS.admin);
      const token = await csrf(page);
      const response = await page.request.patch(BASE_URL + '/api/state', {
        headers: { 'content-type': 'application/json', 'x-csrf-token': token },
        data: { version: 1, state: { users: [], changeLog: ['x'.repeat(2500000)] } }
      });
      assert.equal(response.status(), 413, await response.text());
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };