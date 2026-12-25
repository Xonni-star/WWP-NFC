// DMS-Tabelle: leerer Zustand und Zeilen mit genau acht Spalten.
//
// Regressionsfall: Die Leerzustandszeile der Dokumententabelle nutzte
// colspan="7", obwohl die Tabelle acht Spalten hat (neue OrdnerSpalte).
// Der Test prüft:
//  - leere Dokumentliste auf Smartphone, Tablet, Laptop und Desktop,
//  - 8 Kopfzellen und colspan="8" in der Leerzustandszeile,
//  - keine horizontale Überlauf-Regressionsgefahr auf kleinen Screens,
//  - eine echte Zeile hat ebenfalls 8 Zellen (OrdnerSpalte enthalten),
//  - die übrigen DMS-Tabellen behalten ihre Spaltenanzahl.
//
// Ablage: ausschließlich die isolierte Testinstanz/Testdatenbank. Der
// hochgeladene Testdatei-Wert wird im finally wieder entfernt.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('../../node_modules/pg');
const { launch, login, createRunner, DMS_STORAGE_DIR } = require('./helpers');

function loadEnv(file) {
  const raw = fs.readFileSync(file, 'utf8');
  return Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = line.slice(i + 1);
    if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
      value = value.slice(1, -1);
    }
    return [line.slice(0, i), value];
  }));
}
const env = loadEnv(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env');

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const runId = `${Date.now().toString(36)}-${process.pid}`;
const documentTitle = `UI-Tabelle-Leerzeile ${runId}`;
const viewports = ['smartphone', 'tablet-portrait', 'laptop', 'desktop-full-hd'];

async function withDb(fn) {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}

async function openDms(page) {
  // Unter 780px ist die Seitenleiste off-canvas: zuerst das Hamburger-Menü
  // öffnen, sonst liegt der DMS-Menüpunkt außerhalb des Viewports (gefunden
  // von DMV-001/002 auf 390px/768px).
  const width = page.viewportSize()?.width || 0;
  if (width < 780) {
    await page.click('#mobile-menu');
    await page.waitForSelector('#sidebar.open', { timeout: 5000 });
  }
  await page.click('[data-view="dms"]');
  await page.waitForSelector('#dms-search', { timeout: 15000 });
  await page.waitForFunction(() => {
    const table = document.querySelector('.table-panel table');
    return table && table.querySelectorAll('thead th').length > 0;
  }, null, { timeout: 15000 });
}

async function applyNoMatch(page, term) {
  await page.fill('#dms-search', term);
  await page.click('[data-action="dms-filter"]');
  await page.waitForFunction(() => {
    const empty = document.querySelector('.table-panel tbody tr td[colspan]');
    return empty && empty.textContent.includes('Keine Dokumente vorhanden');
  }, null, { timeout: 15000 });
}

async function checkEmptyState(viewport) {
  const term = `no-match-${runId}-${viewport}`;
  const { browser, page } = await launch(viewport);
  try {
    await login(page);
    await openDms(page);
    await applyNoMatch(page, term);

    const headerCount = await page.locator('.table-panel thead th').count();
    assert.equal(headerCount, 8, `${viewport}: Die Dokumenttabelle muss 8 Spalten haben`);

    const empty = page.locator('.table-panel tbody tr td[colspan]');
    assert.equal(await empty.count(), 1, `${viewport}: genau eine Leerzustandszeile erwartet`);
    assert.equal(await empty.getAttribute('colspan'), '8', `${viewport}: colspan muss der Spaltenanzahl entsprechen`);
    assert.match(await empty.innerText(), /Keine Dokumente vorhanden/);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `${viewport}: Horizontalüberlauf um ${overflow}px`);
  } finally {
    await browser.close();
  }
}

async function checkRowWithDocument() {
  const { browser, page } = await launch('desktop-full-hd');
  let docId = null;
  try {
    await login(page);
    const uploaded = await page.evaluate(async ({ title, name, bytes }) => {
      const csrf = (await (await fetch('/api/auth/me')).json()).csrfToken;
      const r = await fetch(`/api/dms/documents?name=${encodeURIComponent(name)}&titel=${encodeURIComponent(title)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf', 'X-CSRF-Token': csrf },
        body: new Uint8Array(bytes)
      });
      let body = null;
      try { body = await r.json(); } catch (_) {}
      return { status: r.status, body };
    }, { title: documentTitle, name: `table-empty-${runId}.pdf`, bytes: [...PDF] });

    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    docId = uploaded.body.id;

    await page.reload();
    await openDms(page);
    const row = page.locator(`tr[data-doc-id="${docId}"]`);
    await row.waitFor({ timeout: 15000 });

    assert.equal(await row.locator('td').count(), 8, 'Eine Dokumentzeile muss 8 Zellen haben (inkl. Ordner/ Aktionen)');
    assert.equal(await row.locator('td[data-folder-id]').count(), 1, 'Ordner-Spalte muss in der Zeile enthalten sein');
    assert.equal(await row.locator('[data-action="dms-details"]').count(), 1);
    assert.equal(await row.locator('[data-action="dms-download"]').count(), 1);
  } finally {
    if (docId) {
      await withDb(async (c) => {
        const versions = (await c.query('SELECT storage_name FROM dms_document_versions WHERE document_id=$1', [docId])).rows;
        await c.query('DELETE FROM dms_audit WHERE document_id=$1', [docId]);
        await c.query('DELETE FROM dms_document_versions WHERE document_id=$1', [docId]);
        await c.query('DELETE FROM dms_documents WHERE id=$1', [docId]);
        for (const v of versions) {
          for (const dir of [path.join('/home/xonni/.local/share/wachtwerk/dms'), DMS_STORAGE_DIR]) {
            const p = path.join(dir, v.storage_name.slice(0, 2), v.storage_name);
            if (fs.existsSync(p)) fs.unlinkSync(p);
          }
        }
      }).catch((error) => console.error('Cleanup dms-empty-table fehlgeschlagen:', error.message));
    }
    await browser.close();
  }
}

async function checkOtherTablesKeepTheirColumns() {
  const { browser, page } = await launch('desktop-full-hd');
  try {
    await login(page);
    await openDms(page);

    const checks = [
      ['approvals', 6],
      ['personal', 3],
      ['sites', 2],
      ['customers', 2]
    ];
    for (const [tab, expectedColumns] of checks) {
      await page.click(`[data-action="dms-tab"][data-tab="${tab}"]`);
      await page.waitForFunction((t) => document.querySelector(`[data-action="dms-tab"][data-tab="${t}"]`)?.classList.contains('btn-primary'), tab, { timeout: 10000 });
      // Die jeweilige Panel-Tabelle (bzw. die Dokumenttabelle im Archiv) muss
      // ihre Spaltenbehauptung behalten. Bei gefüllten Panels zählen die
      // Kopfzellen der ersten Tabelle im Panel; die Leerzustandszeile falls
      // ohne Datensätze.
      const actual = await page.evaluate(() => {
        const tables = [...document.querySelectorAll('#page table')];
        const panel = tables.find((t) => t.closest('.panel') && t.closest('.panel').querySelector('h2'))?.querySelectorAll('thead th').length || 0;
        return panel;
      });
      assert.ok(actual > 0, `${tab}: Tabelle mit Kopfzellen nicht gefunden`);
      assert.equal(actual, expectedColumns, `${tab}: erwartet ${expectedColumns} Spalten, gefunden ${actual}`);
    }

    // Archiv nutzt dieselbe acht-spaltige Dokumenttabelle.
    await page.click('[data-action="dms-tab"][data-tab="archive"]');
    await page.waitForFunction(() => document.querySelector('.table-panel thead th') !== null, null, { timeout: 10000 });
    assert.equal(await page.locator('.table-panel thead th').count(), 8, 'Archiv muss die acht Spalten der Dokumenttabelle verwenden');
  } finally {
    await browser.close();
  }
}

async function run() {
  const runner = createRunner('dms-empty-table');
  for (const [index, viewport] of viewports.entries()) {
    const number = String(index + 1).padStart(3, '0');
    await runner.check(`DMV-${number} Leerzustand mit colspan=8 auf ${viewport}`, async () => { await checkEmptyState(viewport); });
  }
  await runner.check('DMV-005 Tabelle mit Dokument hat 8 Zellen inkl. Ordner', async () => { await checkRowWithDocument(); });
  await runner.check('DMV-006 Übrige DMS-Tabellen behalten ihre Spaltenanzahl', async () => { await checkOtherTablesKeepTheirColumns(); });
  return runner.results;
}

module.exports = { run };