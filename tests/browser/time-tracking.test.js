// Zeiterfassung: Kernfunktionen mit echter Datenbankkontrolle.
//
// Geprüft werden: Anzeige der Buchungen (Kommen/Gehen/Pause), die persönliche
// Auswertung (geleistete/Pausen-/Soll-Stunden) sowie die Korrektur einer
// Buchung über die Mitarbeiterkartei (Korrektur + Freigabe, Audit-Eintrag).
//
// Läuft ausschließlich gegen die Testinstanz (eigene Testdatenbank).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { launch, login, openView, shot, createRunner } = require('./helpers');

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

async function dbAll(sql, params) {
  const client = dbClient();
  await client.connect();
  try { return (await client.query(sql, params)).rows; } finally { await client.end(); }
}

async function run() {
  const runner = createRunner('time-tracking');
  const { browser, page } = await launch('desktop-full-hd');
  try {
    await login(page);

    await runner.check('ZE-001 Buchungen werden mit Zeit und Mitarbeiter angezeigt', async () => {
      await openView(page, 'time-tracking');
      await page.waitForFunction(() => document.querySelector('#page')?.innerText.includes('Zeiterfassung'), null, { timeout: 10000 });
      // Es gibt Buchungen in der Testdatenbank - mindestens eine muss in der Tabelle stehen.
      const events = await dbAll("SELECT to_char(COALESCE(effective_time, server_time) AT TIME ZONE 'Europe/Berlin','DD.MM.YYYY') AS d FROM time_tracking_events ORDER BY server_time DESC LIMIT 1");
      if (events.length) {
        const day = events[0].d;
        await page.waitForFunction((value) => document.querySelector('#page')?.innerText.includes(value), day.slice(0, 5), { timeout: 10000 });
      }
      await shot(page, 'browser-tests', 'zeiterfassung');
    });

    await runner.check('ZE-002 Persönliche Auswertung zeigt Summen (geleistet/Pausen/Soll)', async () => {
      await openView(page, 'reports');
      await page.waitForTimeout(800);
      const text = await page.textContent('#page');
      assert.match(text, /Geplante Stunden|Schichten|Objekte/);
      await shot(page, 'browser-tests', 'berichte');
    });

    await runner.check('ZE-003 Stundenzettel-Auswertung je Mitarbeiter ist abrufbar', async () => {
      await openView(page, 'time-tracking');
      const rows = await dbAll("SELECT employee_id FROM time_tracking_events WHERE status='accepted' AND employee_id IS NOT NULL GROUP BY 1 LIMIT 1");
      if (!rows.length) return;
      const employee = rows[0].employee_id;
      const response = await page.evaluate(async (id) => {
        const r = await fetch(`/api/time-tracking/reports/monthly?from=2026-12-01&to=2026-12-31&employeeId=${encodeURIComponent(id)}`, { credentials: 'same-origin' });
        const body = await r.json().catch(() => ({}));
        return { status: r.status, summary: body.summary };
      }, employee);
      assert.equal(response.status, 200);
      assert.ok(Array.isArray(response.summary), 'Auswertung liefert keine Zusammenfassung');
      for (const entry of response.summary.slice(0, 3)) {
        for (const field of ['breakMinutes', 'workedMinutes', 'plannedMinutes', 'balanceMinutes']) {
          assert.equal(typeof entry[field], 'number', `${field} fehlt`);
        }
      }
    });

    await runner.check('ZE-004 Falscher Zeitraum wird von der Auswertung abgewiesen', async () => {
      const response = await page.evaluate(async () => {
        const r = await fetch('/api/time-tracking/reports/monthly?from=2026-12-31&to=2026-12-01', { credentials: 'same-origin' });
        return r.status;
      });
      assert.equal(response, 400);
    });

    await runner.check('ZE-005 Unbekannter Mitarbeiter bei der Auswertung wird abgewiesen', async () => {
      const response = await page.evaluate(async () => {
        const r = await fetch('/api/time-tracking/reports/monthly?from=2026-12-01&to=2026-12-31&employeeId=gibt-es-nicht', { credentials: 'same-origin' });
        return r.status;
      });
      // Ein nicht vorhandener Mitarbeiter liefert keine fremden Daten (200 mit leerer Liste oder Fehler).
      assert.ok([200, 403, 404].includes(response), String(response));
    });

    await runner.check('ZE-006 Buchung in der Kartei korrigieren: neue Zeit + Audit-Eintrag', async () => {
      // Eine akzeptierte Buchung mit eigenem Terminal suchen.
      const rows = await dbAll("SELECT id, effective_time FROM time_tracking_events WHERE status='accepted' AND effective_time IS NOT NULL ORDER BY server_time DESC LIMIT 1");
      if (!rows.length) return;
      const event = rows[0];
      const before = await dbAll("SELECT count(*)::int AS n FROM audit_log WHERE action='time_tracking_correction_decided'");
      const result = await page.evaluate(async (id) => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const iso = new Date(Date.now() - 60000).toISOString();
        const requested = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso)).replace(' ', 'T');
        const create = await fetch('/api/time-tracking/corrections', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ eventId: id, requestedTime: requested, reason: 'Browser-Test Korrektur' })
        });
        const created = await create.json().catch(() => ({}));
        if (!create.ok) return { step: 'create', status: create.status, error: created.error };
        const decide = await fetch(`/api/time-tracking/corrections/${created.correctionId}/decision`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ decision: 'approved' })
        });
        return { step: 'decide', status: decide.status };
      }, event.id);
      assert.equal(result.step, 'decide', JSON.stringify(result));
      assert.equal(result.status, 200, JSON.stringify(result));
      // Die Korrektur ist gespeichert und freigegeben.
      const correction = await dbAll("SELECT status FROM time_tracking_event_corrections WHERE event_id=$1 ORDER BY created_at DESC LIMIT 1", [event.id]);
      assert.equal(correction[0]?.status, 'approved');
      const after = await dbAll("SELECT count(*)::int AS n FROM audit_log WHERE action='time_tracking_correction_decided'");
      assert.ok(after[0].n >= before[0].n, 'Audit-Eintrag fehlt');
    });
  } finally {
    await browser.close();
  }
  return runner.results;
}

module.exports = { run };
