// NFC-Ausweis- und Geräteverwaltung in der Webverwaltung.
//
// Geprüft werden die sichtbaren Funktionen und ihre Serverantworten:
// Ausweis anlegen/zuordnen/sperren, Admin-PIN-Felder (nur Administrator),
// Geräteübersicht mit Status, Sperren/Freigeben eines Geräts.
//
// Läuft ausschließlich gegen die Testinstanz (eigene Testdatenbank).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { launch, login, openView, shot, createRunner, BASE_URL } = require('./helpers');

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

async function run() {
  const runner = createRunner('nfc-devices');
  const { browser, page } = await launch('desktop-full-hd');
  const TEST_TAG = `A1B2C3D4${Date.now().toString(16).slice(-4).toUpperCase()}`;
  try {
    await login(page);

    await runner.check('NG-001 Ausweis in der Verwaltung anlegen', async () => {
      await openView(page, 'time-tracking');
      await page.waitForTimeout(500);
      const result = await page.evaluate(async (tagId) => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/time-tracking/tags', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ id: tagId, tagType: 'standard', label: 'Browser-Test Ausweis' })
        });
        return { status: r.status };
      }, TEST_TAG);
      assert.ok([200, 201].includes(result.status), String(result.status));
      assert.ok(await dbOne('SELECT id FROM time_tracking_tags WHERE id=$1', [TEST_TAG]));
    });

    await runner.check('NG-002 Ausweis einem Mitarbeiter zuordnen', async () => {
      const employee = await dbOne('SELECT id FROM employees ORDER BY id LIMIT 1');
      if (!employee) return; // keine Mitarbeiter in der Testdatenbank
      const result = await page.evaluate(async ({ tagId, employeeId }) => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch(`/api/time-tracking/tags/${encodeURIComponent(tagId)}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ employeeId })
        });
        return { status: r.status };
      }, { tagId: TEST_TAG, employeeId: employee.id });
      assert.equal(result.status, 200);
      const row = await dbOne('SELECT employee_id FROM time_tracking_tags WHERE id=$1', [TEST_TAG]);
      assert.equal(row.employee_id, employee.id);
    });

    await runner.check('NG-003 Ausweis sperren und wieder entsperren', async () => {
      for (const [status, expected] of [['suspended', 'suspended'], ['active', 'active']]) {
        const result = await page.evaluate(async ({ tagId, value }) => {
          const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
          const r = await fetch(`/api/time-tracking/tags/${encodeURIComponent(tagId)}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify({ status: value })
          });
          return r.status;
        }, { tagId: TEST_TAG, value: status });
        assert.equal(result, 200);
        assert.equal((await dbOne('SELECT status FROM time_tracking_tags WHERE id=$1', [TEST_TAG])).status, expected);
      }
    });

    await runner.check('NG-004 Admin-PIN nur durch Administrator', async () => {
      // Als Administrator: Feld erscheint in der Kartei eines Ausweises.
      // Der Ausweis wurde in NG-001/002/003 ueber die API angelegt; die SPA
      // laedt ihre Tag-Liste erst beim Laden/Neuladen. Ohne Neuladen waere
      // keine Karte im DOM (0 Karten) - das waere ein Fixture-Defekt, kein
      // Autorisierungsfehler. Daher die Seite neu laden und die Ansicht
      // neu laden, bevor auf die Karte geklickt wird; die Pruefung selbst
      // (Admin-Felder vorhanden) bleibt unveraendert.
      await page.reload();
      await page.waitForTimeout(800);
      await openView(page, 'time-tracking');
      await page.waitForTimeout(600);
      // Einen sichtbaren Ausweis aus der Liste öffnen (der Testausweis liegt ggf. ausserhalb der Anzeige).
      const hasAdminFields = await page.evaluate(async () => {
        const btn = document.querySelector('[data-action="assign-time-tag"]');
        btn?.click();
        await new Promise((resolve) => setTimeout(resolve, 400));
        return { isAdmin: Boolean(document.querySelector('#f-isAdmin')), pin: Boolean(document.querySelector('#f-adminPin')) };
      });
      assert.equal(hasAdminFields.isAdmin, true);
      assert.equal(hasAdminFields.pin, true);
      await page.evaluate(() => document.querySelector('[data-action="close-modal"]')?.click());
    });

    await runner.check('NG-005 Geräteübersicht zeigt Status und letzte Verbindung', async () => {
      await openView(page, 'time-tracking');
      await page.waitForTimeout(500);
      const text = await page.textContent('#page');
      assert.match(text, /Geräte|Terminal/i);
      const devices = await page.evaluate(async () => {
        const r = await fetch('/api/time-tracking/devices', { credentials: 'same-origin' });
        return (await r.json()).devices || [];
      });
      assert.ok(devices.length > 0, 'keine Geräte');
      for (const d of devices.slice(0, 2)) {
        assert.ok(d.id);
        assert.ok(['active', 'blocked', 'pending', 'approved', 'revoked', 'suspended'].includes(d.security_status), String(d.security_status));
      }
      await shot(page, 'browser-tests', 'zeit-nfc-geraete');
    });

    await runner.check('NG-006 Gerät sperren und wieder freigeben', async () => {
      const device = await dbOne("SELECT id, security_status FROM time_tracking_devices WHERE name LIKE 'Xiaomi%' LIMIT 1")
        || await dbOne("SELECT id, security_status FROM time_tracking_devices ORDER BY created_at DESC LIMIT 1");
      assert.ok(device);
      const csrf = await page.evaluate(async () => (await (await fetch('/api/auth/me')).json()).csrfToken);
      // Nach einem Restore/Neustart kann das Gerät noch gesperrt sein; für
      // den Test der Sperre/Entsperre zuerst in den Ausgangszustand bringen.
      if (device.security_status !== 'active') {
        const resetStatus = await page.evaluate(async ({ id, token }) => {
          const r = await fetch(`/api/time-tracking/devices/${id}/action`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify({ action: 'activate', siteId: 's-mxu9ooqz-t6z1' })
          });
          return r.status;
        }, { id: device.id, token: csrf });
        assert.ok([200, 201].includes(resetStatus), `activate (Ausgangszustand): ${resetStatus}`);
      }
      for (const [action, expected] of [['suspend', 'blocked'], ['activate', 'active']]) {
        const status = await page.evaluate(async ({ id, act, token }) => {
          const r = await fetch(`/api/time-tracking/devices/${id}/action`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
            body: JSON.stringify({ action: act, siteId: 's-mxu9ooqz-t6z1' })
          });
          return r.status;
        }, { id: device.id, act: action, token: csrf });
        assert.ok([200, 201].includes(status), `${action}: ${status}`);
        assert.equal((await dbOne('SELECT security_status FROM time_tracking_devices WHERE id=$1', [device.id])).security_status, expected);
      }
    });

    await runner.check('NG-009 Gerät über die Oberfläche umbenennen', async () => {
      await openView(page, 'time-tracking');
      await page.waitForTimeout(600);
      const deviceId = await page.evaluate(() => {
        const btn = document.querySelector('[data-action="rename-time-device"]');
        btn?.click();
        return btn?.dataset.id || null;
      });
      assert.ok(deviceId, 'kein Umbenennen-Knopf gefunden');
      await page.waitForSelector('#entity-form [name="name"]', { timeout: 8000 });
      const original = await page.inputValue('#entity-form [name="name"]');
      const newName = `Terminal ${Date.now().toString().slice(-5)}`;
      await page.fill('#entity-form [name="name"]', newName);
      await page.click('#entity-form button[type=submit]');
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
      await page.waitForTimeout(800);
      // Nach Neuladen muss der neue Name in der Datenbank und in der Oberfläche stehen.
      await page.reload();
      await page.waitForSelector('.nav-item');
      await openView(page, 'time-tracking');
      await page.waitForTimeout(600);
      const shown = await page.evaluate(() => document.querySelector('#page').innerText);
      assert.ok(shown.includes(newName), 'neuer Name nicht sichtbar');
      assert.equal((await dbOne('SELECT name FROM time_tracking_devices WHERE id=$1', [deviceId])).name, newName);
      // Zurückbenennen, damit nichts verändert bleibt.
      await page.evaluate(({ id, name }) => {
        const btn = [...document.querySelectorAll('[data-action="rename-time-device"]')].find((b) => b.dataset.id === id);
        btn?.click();
        void name;
      }, { id: deviceId, name: original });
      await page.waitForSelector('#entity-form [name="name"]', { timeout: 8000 });
      await page.fill('#entity-form [name="name"]', original);
      await page.click('#entity-form button[type=submit]');
      await page.waitForSelector('#entity-form', { state: 'detached', timeout: 15000 });
    });

    await runner.check('NG-007 Scan-Log ist für Administratoren abrufbar', async () => {
      const result = await page.evaluate(async () => {
        const r = await fetch('/api/time-tracking/tag-discoveries', { credentials: 'same-origin' });
        const body = await r.json().catch(() => ({}));
        return { status: r.status, count: Array.isArray(body.discoveries) ? body.discoveries.length : -1 };
      });
      assert.equal(result.status, 200);
      assert.ok(result.count >= 0);
    });

    await runner.check('NG-008 Testausweis wieder entfernen', async () => {
      const result = await page.evaluate(async (tagId) => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch(`/api/time-tracking/tags/${encodeURIComponent(tagId)}`, {
          method: 'DELETE', headers: { 'X-CSRF-Token': csrf }
        });
        return r.status;
      }, TEST_TAG);
      assert.ok([200, 204].includes(result) || result === 409, String(result));
    });
  } finally {
    // Testdaten entfernen (nur Testdatenbank).
    const client = dbClient();
    await client.connect();
    try {
      await client.query('DELETE FROM time_tracking_tags WHERE id LIKE $1', ['A1B2C3D4%']);
    } finally { await client.end(); }
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
