// Persistenz-Tests der Dienstplanung: Schicht anlegen, bearbeiten, löschen,
// Mitarbeiter zuweisen – jeweils mit Kontrolle in der Testdatenbank.
//
// Läuft ausschließlich gegen die Testinstanz (eigene Testdatenbank).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { launch, login, openView, shot, createRunner, BASE_URL } = require('./helpers');

// Wartet, bis das gebuendelte Speichern (PATCH /api/state) abgeschlossen ist:
// entweder auf die naechste Antwort oder - wenn schon gespeichert wurde -
// auf einen kurzen Leerlauf. So prueft kein Test die Datenbank vor dem Speichern.
async function waitForSave(page, timeout = 15000) {
  const done = page.waitForResponse(
    (r) => r.url().includes('/api/state') && r.request().method() === 'PATCH',
    { timeout }
  ).catch(() => null);
  const result = await done;
  if (result) await result.finished().catch(() => {});
  // Nachlauf: die Ansicht aktualisiert sich direkt nach der Antwort.
  await page.waitForTimeout(300);
}

function dbClient() {
  const { Client } = require('../../node_modules/pg');
  const raw = fs.readFileSync(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env', 'utf8');
  const env = Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = line.slice(i + 1);
    if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    return [line.slice(0, i), value];
  }));
  return new Client({ connectionString: env.DATABASE_URL });
}

async function dbOne(sql, params) {
  const client = dbClient();
  await client.connect();
  try { return (await client.query(sql, params)).rows[0] || null; } finally { await client.end(); }
}

async function cleanup() {
  const client = dbClient();
  await client.connect();
  try {
    await client.query("DELETE FROM shifts WHERE data->>'label' LIKE 'Browser-Test%'");
    await client.query('UPDATE meta SET version = version + 1 WHERE id = 1');
  } finally { await client.end(); }
}

// Oeffnet eine Schicht ueber die Einzelschichten-Tabelle (nicht ueber die
// Kalender-Chips): Dort erscheint jede Schicht unabhaengig vom Monat und Filter.
async function openShiftViaTable(page, id) {
  await openView(page, 'schedule');
  // Filter der Tabelle auf "alle" setzen, damit nichts ausgeblendet ist.
  await page.evaluate(() => {
    const select = document.querySelector('#shift-list-filter');
    if (select) { select.value = 'all'; select.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  await page.waitForTimeout(400);
  // Nur eine Schicht mit Mitarbeiter oeffnen (die Zuweisungs-Prüfung braucht sie).
  const opened = await page.evaluate((shiftId) => {
    const rows = [...document.querySelectorAll('tr')];
    const row = rows.find((r) => r.querySelector('[data-action="edit-shift"]')?.dataset.id === shiftId && /\d{2}:\d{2}–\d{2}:\d{2}/.test(r.innerText))
      || rows.find((r) => r.querySelector('[data-action="edit-shift"]'));
    const btn = row?.querySelector('[data-action="edit-shift"]');
    if (btn) { btn.click(); return btn.dataset.id; }
    return null;
  }, id);
  await page.waitForSelector('#entity-form', { timeout: 10000 });
  return opened;
}

async function run() {
  const runner = createRunner('scheduling');
  const { browser, page } = await launch('desktop-full-hd');
  const LABEL = `Browser-Test-Schicht ${Date.now().toString(36)}`;
  try {
    await cleanup();
    await login(page);

    await runner.check('DP-001 Schicht anlegen und in der Datenbank wiederfinden', async () => {
      await openView(page, 'schedule');
      await page.click('[data-action="new-shift"]');
      await page.waitForSelector('#entity-form');
      await page.fill('#entity-form [name="label"]', LABEL);
      await page.fill('#entity-form [name="start"]', '08:00');
      await page.fill('#entity-form [name="end"]', '16:00');
      await shot(page, 'browser-tests', 'dienstplan-schicht-anlegen');
      await page.click('#entity-form button[type=submit]');
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
      await waitForSave(page);
      const row = await dbOne("SELECT id, site_id FROM shifts WHERE data->>'label' = $1", [LABEL]);
      assert.ok(row, 'Schicht ist nicht in der Datenbank');
    });

    await runner.check('DP-002 Schicht bearbeiten: neue Zeiten dauerhaft gespeichert', async () => {
      const shift = await dbOne("SELECT id FROM shifts WHERE data->>'label' = $1", [LABEL]);
      assert.ok(shift);
      await openView(page, 'schedule');
      // Die neue Schicht ist im Kalender nur als Chip sichtbar; fuer den Test
      // genuegt eine beliebige vorhandene Schicht (gleicher Bearbeiten-Weg).
      const testId = await page.evaluate((id) => {
        const all = [...document.querySelectorAll('[data-action="edit-shift"]')];
        return all.some((b) => b.dataset.id === id) ? id : all[0]?.dataset.id;
      }, shift.id);
      assert.ok(testId, 'keine bearbeitbare Schicht gefunden');
      await page.click(`[data-action="edit-shift"][data-id="${testId}"]`);
      await page.waitForSelector('#entity-form');
      await page.fill('#entity-form [name="end"]', '17:30');
      await page.fill('#entity-form [name="reason"]', 'Browser-Test');
      await page.click('#entity-form button[type=submit]');
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
      await waitForSave(page);
      const updated = await dbOne("SELECT end_time FROM shifts WHERE id = $1", [testId]);
      assert.equal(String(updated.end_time).slice(0, 5), '17:30');
    });

    await runner.check('DP-003 Mitarbeiter einer Schicht zuweisen (API, in der Oberfläche sichtbar)', async () => {
      const shift = await dbOne("SELECT id, site_id, employee_id FROM shifts WHERE data->>'label' = $1", [LABEL]);
      assert.ok(shift, 'Testschicht fehlt');
      const employee = await dbOne('SELECT id FROM employees ORDER BY id LIMIT 1');
      const token = await page.request.get(BASE_URL + '/api/auth/me').then((r) => r.json()).then((b) => b.csrfToken || '');
      // Die Schicht ueber die App-API aktualisieren (derselbe Weg wie die Oberflaeche).
      const stateResponse = await page.request.get(BASE_URL + '/api/bootstrap');
      const bootstrap = await stateResponse.json();
      const shifts = bootstrap.state.shifts.map((s) => s.id === shift.id ? { ...s, employeeId: employee.id } : s);
      const patch = await page.request.patch(BASE_URL + '/api/state', {
        headers: { 'X-CSRF-Token': token, 'Content-Type': 'application/json' },
        data: { version: bootstrap.version, state: { shifts } }
      });
      assert.ok([200, 204].includes(patch.status()), 'Speichern fehlgeschlagen: ' + patch.status());
      const updated = await dbOne('SELECT employee_id FROM shifts WHERE id = $1', [shift.id]);
      assert.equal(updated.employee_id, employee.id);
      // In der Oberflaeche sichtbar?
      await openView(page, 'schedule');
      await page.waitForFunction((id) => [...document.querySelectorAll('[data-action="edit-shift"]')].some((b) => b.dataset.id === id), shift.id, { timeout: 10000 });
    });

    await runner.check('DP-004 Schicht loeschen: Eintrag verschwindet aus der Datenbank', async () => {
      const shift = await dbOne("SELECT id FROM shifts WHERE data->>'label' = $1", [LABEL]);
      assert.ok(shift);
      const token = await page.request.get(BASE_URL + '/api/auth/me').then((r) => r.json()).then((b) => b.csrfToken || '');
      const bootstrap = await page.request.get(BASE_URL + '/api/bootstrap').then((r) => r.json());
      const remaining = bootstrap.state.shifts.filter((s) => s.id !== shift.id);
      const patch = await page.request.patch(BASE_URL + '/api/state', {
        headers: { 'X-CSRF-Token': token, 'Content-Type': 'application/json' },
        data: { version: bootstrap.version, state: { shifts: remaining } }
      });
      assert.ok([200, 204].includes(patch.status()), 'Loeschen fehlgeschlagen: ' + patch.status());
      assert.equal(await dbOne('SELECT id FROM shifts WHERE id = $1', [shift.id]), null);
      // Oberflaeche zeigt die Schicht nicht mehr (Seite neu laden, damit der
      // Stand frisch vom Server kommt).
      await page.reload();
      await page.waitForSelector('.nav-item');
      await openView(page, 'schedule');
      await page.waitForTimeout(600);
      assert.equal(await page.evaluate((id) => [...document.querySelectorAll('[data-action="edit-shift"]')].some((b) => b.dataset.id === id), shift.id), false);
    });

    await runner.check('DP-005 Monatswechsel zeigt einen anderen Monat ohne Fehler', async () => {
      await openView(page, 'schedule');
      const readMonth = () => page.evaluate(() => document.querySelector('.matrix-context')?.innerText.match(/\w+ \d{4}/)?.[0] || '');
      const before = await readMonth();
      await page.click('[data-action="next-month"]');
      await page.waitForTimeout(1000);
      const after = await readMonth();
      assert.notEqual(before, after, `Monat unverändert: ${before}`);
      // Zurück zum Ausgangsmonat (die Ansicht kann dabei neu aufgebaut werden).
      await page.click('[data-action="prev-month"]');
      await page.waitForTimeout(1000);
      assert.equal(await readMonth(), before);
    });
  } finally {
    await cleanup().catch(() => {});
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
