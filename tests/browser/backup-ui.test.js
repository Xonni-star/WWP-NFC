// Backup-Oberflaeche im Browser: hochladen -> Liste -> einspielen -> loeschen.
//
// Der echte Ablauf wird durchgeklickt - nicht nur, ob der Knopf reagiert:
// Am Ende wird in der Datenbank geprueft, dass der eingespielte Stand gilt.
//
// Laeuft ausschliesslich gegen die Testinstanz.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { launch, login, openView, createRunner } = require('./helpers');

async function run() {
  const runner = createRunner('backup-ui');
  const { browser, page } = await launch('desktop-full-hd');
  let uploadedName = null;
  try {
    await login(page);

    await runner.check('BU-001 Backup in der Oberfläche erstellen und in der Liste sehen', async () => {
      await openView(page, 'settings');
      await page.waitForSelector('[data-action="create-backup"]', { timeout: 10000 });
      const before = await page.locator('[data-action="download-backup"]').count();
      await page.click('[data-action="create-backup"]');
      // Auf die aktualisierte Liste warten (Zustand, nicht feste Zeit).
      await page.waitForFunction((n) => document.querySelectorAll('[data-action="download-backup"]').length > n, before, { timeout: 20000 });
      assert.ok(await page.locator('[data-action="download-backup"]').count() > before);
    });

    await runner.check('BU-002 Hochgeladene Backup-Datei erscheint in der Liste', async () => {
      // Eine echte Backup-Datei erzeugen - ueber den Server (das Backup selbst ist 600 und
      // gehoert xonni; hier reicht ein gueltiges Backup mit dem aktuellen Stand).
      const filePath = '/tmp/bu-test-backup.json.gz';
      const made = await page.evaluate(async () => {
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/admin/backup', { method: 'POST', headers: { 'X-CSRF-Token': csrf } });
        return r.ok ? (await r.json()).name : null;
      });
      assert.ok(made, 'Backup konnte nicht erzeugt werden');
      const downloaded = await page.evaluate(async (name) => {
        const r = await fetch(`/api/admin/backup/${encodeURIComponent(name)}`);
        const buffer = new Uint8Array(await r.arrayBuffer());
        return { ok: r.ok, bytes: [...buffer] };
      }, made);
      assert.ok(downloaded.ok, 'Download fehlgeschlagen');
      fs.writeFileSync(filePath, Buffer.from(downloaded.bytes));

      const before = await page.locator('[data-action="download-backup"]').count();
      await page.setInputFiles('#backup-file', filePath);
      await page.click('[data-action="upload-backup"]');
      await page.waitForFunction((n) => document.querySelectorAll('[data-action="download-backup"]').length > n, before, { timeout: 20000 });
      uploadedName = await page.locator('[data-action="restore-backup"]').first().getAttribute('data-id');
      assert.ok(uploadedName, 'hochgeladenes Backup nicht in der Liste');
      fs.unlinkSync(filePath);
    });

    await runner.check('BU-003 Ungueltige Datei wird abgewiesen (kein Eintrag)', async () => {
      const badFile = '/tmp/bu-test-bad.json.gz';
      fs.writeFileSync(badFile, zlib.gzipSync(JSON.stringify({ format: 'fremd', tables: {} })));
      const before = await page.locator('[data-action="download-backup"]').count();
      // Alten Erfolgs-Toast entfernen, sonst kann der Warten die Meldung
      // vom vorherigen Upload statt der neuen Ablehnung sehen.
      await page.evaluate(() => { const t = document.querySelector('#toast-root'); if (t) t.innerHTML=''; });
      await page.setInputFiles('#backup-file', badFile);
      await page.click('[data-action="upload-backup"]');
      // Warten auf die konkrete Ablehnung (nicht auf das allgemeine Wort
      // „Backup“, das auch der Erfolgs-Toast enthält) bis zu 10 s.
      await page.waitForFunction(() => {
        const text = document.querySelector('#toast-root')?.textContent || '';
        return /Format|ungültig|abgelehnt/i.test(text);
      }, null, { timeout: 10000 }).catch(() => {});
      const toastText = await page.textContent('#toast-root').catch(() => '');
      assert.match(toastText || '', /Format|ungültig|abgelehnt/i, `Meldung: ${toastText || ''}`);
      assert.equal(await page.locator('[data-action="download-backup"]').count(), before, 'Liste hat sich veraendert');
      fs.unlinkSync(badFile);
    });

    await runner.check('BU-004 Einspielen in der Oberfläche stellt den Stand wieder her', async () => {
      // Etwas nachweisbar ändern, dann das Backup einspielen.
      const marker = `bu-test-${Date.now()}`;
      const added = await page.evaluate(async (id) => {
        const boot = await (await fetch('/api/bootstrap')).json();
        const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
        const r = await fetch('/api/state', { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ version: boot.version, state: {
            employees: [...boot.state.employees, { id, first: 'BU', last: 'Test', number: 'BU-1', status: 'Aktiv' }],
            customers: boot.state.customers, sites: boot.state.sites, shifts: boot.state.shifts, absences: boot.state.absences } }) });
        return r.ok;
      }, marker);
      assert.ok(added, 'Testdatensatz konnte nicht angelegt werden');

      // Bestaetigung: die App fragt mit prompt() - hier die Antwort vorab setzen.
      await page.evaluate((name) => {
        window.alert = () => {};
        window.prompt = () => 'WIEDERHERSTELLEN';
        const btn = [...document.querySelectorAll('[data-action="restore-backup"]')].find((b) => b.dataset.id === name);
        btn?.click();
      }, uploadedName);
      // Nach dem Einspielen wird zur Neuanmeldung umgeleitet (Sitzungen werden
      // beim vollen Restore ersetzt). Die Bestaetigung erscheint als alert().
      await page.waitForURL((url) => !url.pathname.startsWith('/app'), { timeout: 30000 });
      // Erneut anmelden und in der Datenbank pruefen: der Testdatensatz ist weg.
      await login(page);
      const stillThere = await page.evaluate(async (id) => {
        const r = await fetch('/api/bootstrap');
        const boot = await r.json().catch(() => ({}));
        if (!boot.state) throw new Error(`bootstrap HTTP ${r.status}: ${JSON.stringify(boot).slice(0, 120)}`);
        return boot.state.employees.some((e) => e.id === id);
      }, marker);
      assert.equal(stillThere, false, 'Der Testdatensatz ist nach dem Einspielen noch vorhanden');
    });

    await runner.check('BU-005 Hochgeladenes Backup wieder loeschen', async () => {
      if (!uploadedName) return;
      await openView(page, 'settings');
      await page.waitForSelector('[data-action="download-backup"]', { timeout: 15000 });
      const before = await page.locator('[data-action="download-backup"]').count();
      await page.evaluate((name) => {
        window.confirm = () => true;
        const btn = [...document.querySelectorAll('[data-action="delete-backup"]')].find((b) => b.dataset.id === name);
        btn?.click();
      }, uploadedName);
      await page.waitForFunction((n) => document.querySelectorAll('[data-action="download-backup"]').length < n, before, { timeout: 15000 });
    });
  } finally {
    await browser.close();
    void path;
  }
  return runner.results;
}

module.exports = { run };
