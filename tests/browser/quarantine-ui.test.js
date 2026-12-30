// Testgruppe: Quarantäne-Verwaltung im Browser (P1.1 Hardening).
//
// Abdeckung:
// - Liste/Detail mit allen Backend-Zuständen, Objektbereich, Entscheidungsinfo
// - Prüfung starten / Freigeben / Ablehnen mit Pflichtbegründung (UI + 400 ohne Grund)
// - 403 Mitarbeiter, 403/404 Site-Lead außerhalb des Objekts (serverseitig)
// - Verschlüsselter Export: Download nur Ciphertext, kein Klartext,
//   no-store/nosniff, falsches/kurzes Passwort, manipulierte Metadaten blockieren Download
// - Regression: bestehende Ansichten/Navigation bleiben intakt
//
// Die Tests erzeugen ausschließlich synthetische Testdaten über die echten
// API-Endpunkte (Upload mit Gerätesignatur, serverseitige Entscheidungen).

const assert = require('node:assert/strict');
const fs = require('fs');
const { Client } = require('pg');
const { launch, login, openView, createRunner, ACCOUNTS, BASE_URL } = require('./helpers');
const fixtures = require('./quarantine-fixtures');
const qlib = require('../../server/time-tracking/quarantine');

const EXPORT_PASSWORD = fixtures.PASSWORD;
const MARKER_PREFIX = 'QUAR-TEST-MARKER-';

const STATUS_LABELS = [
  'Validiert',
  'In Prüfung',
  'Freigegeben zur manuellen Weiterbearbeitung',
  'Abgelehnt',
  'Verarbeitung abgeschlossen',
  'Verarbeitung fehlgeschlagen',
  'Integritätskonflikt'
];

function dbClient() {
  return new Client({ connectionString: fixtures.databaseUrl() });
}

async function api(page, method, p, body) {
  const boot = await page.request.get(new URL('/api/bootstrap', BASE_URL).toString());
  const data = await boot.json().catch(() => ({}));
  const res = await page.request.fetch(new URL(p, BASE_URL).toString(), {
    method,
    headers: { 'x-csrf-token': data.csrfToken, 'content-type': 'application/json' },
    data: body === undefined ? undefined : JSON.stringify(body)
  });
  let json = null;
  try { json = await res.json(); } catch (_) { json = null; }
  return { status: res.status(), body: json, headers: res.headers() };
}

async function openQuarantine(page) {
  // Die Seitenleiste-Eintrag wird beim Start injiziert; warten, bis er sichtbar ist.
  await page.locator('.nav-item[data-view="quarantine"]').waitFor({ state: 'visible', timeout: 15000 });
  await page.click('.nav-item[data-view="quarantine"]');
  await page.waitForTimeout(300);
}
  async function waitForQuarantineRows(page, expected) {
  await page.waitForFunction((count) => document.querySelectorAll('tr[data-quarantine-id]').length >= count, expected, { timeout: 15000 });
}

async function rowForOperation(page, operationId) {
  const row = page.locator(`tr[data-quarantine-id][data-operation-id="${operationId}"]`).first();
  await row.waitFor({ timeout: 10000 });
  return row;
}

async function waitForStatus(page, operationId, label) {
  await page.waitForFunction(({ operationId, label }) => {
    const rows = [...document.querySelectorAll('tr[data-quarantine-id]')];
    const row = rows.find((r) => r.dataset.operationId === operationId);
    return Boolean(row && row.innerText.includes(label));
  }, { operationId, label }, { timeout: 15000 });
}

async function openDecisionModal(page, operationId, actionLabel) {
  const row = await rowForOperation(page, operationId);
  const button = row.locator('button', { hasText: actionLabel }).first();
  await button.click();
  await page.waitForSelector('#quarantine-reason', { timeout: 10000 });
}

async function submitDecision(page, reason, decisionLabel) {
  await page.fill('#quarantine-reason', reason);
  await page.click(`.modal button[data-action="quarantine-submit-decision"]:has-text("${decisionLabel}")`);
  await page.waitForFunction(() => !document.querySelector('#quarantine-reason'), { timeout: 10000 });
}

async function startExport(page, password, { tamper = false, timeout = 20000 } = {}) {
  const openModal = page.locator('#modal-root .modal');
  if (await openModal.count()) await openModal.locator('[data-action="close-modal"]').first().click();
  await page.click('[data-action="quarantine-export"]');
  await page.fill('#quarantine-export-password', password);
  await page.fill('#quarantine-export-confirm', password);
  if (tamper) {
    await page.route('**/api/time-tracking/quarantine/export', async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      data.envelope.aad.recordCount = data.envelope.aad.recordCount + 1;
      await route.fulfill({ response, json: data });
    });
  }
  const downloadPromise = page.waitForEvent('download', { timeout }).catch(() => null);
  await page.click('[data-action="quarantine-export-run"]');
  const download = await downloadPromise;
  if (tamper) await page.unroute('**/api/time-tracking/quarantine/export');
  return download;
}

async function run() {
  const runner = createRunner('quarantine-ui');
  const fixturesData = await fixtures.ensureFixtures({ baseUrl: BASE_URL, runId: `p11-${Date.now()}` });
  const byOp = Object.fromEntries(fixturesData.records.map((r) => [r.key, r]));
  const db = dbClient();
  await db.connect();

  const counts = async () => (await db.query(
    'SELECT (SELECT count(*)::int FROM time_tracking_events) events, (SELECT count(*)::int FROM time_tracking_sync_receipts) receipts, (SELECT count(*)::int FROM time_tracking_quarantine_records) records'
  )).rows[0];

  try {
    await runner.check('Quarantäne-Ansicht: Navigation, Liste und alle Zustände', async () => {
      const { browser, page } = await launch('desktop-full-hd');
      try {
        await login(page, ACCOUNTS.admin);
        await openQuarantine(page);
        assert.equal((await page.textContent('#crumb')).trim(), 'Quarantäne');
        assert.equal(await page.locator('.nav-item[data-view="quarantine"]').isVisible(), true, 'Quarantäne ist in der Seitenleiste');
        await waitForQuarantineRows(page, 9);
        for (const label of STATUS_LABELS) {
          assert.ok((await page.textContent('#page')).includes(label), `Zustand nicht angezeigt: ${label}`);
        }
        assert.ok((await page.textContent('#page')).includes('keine normale Buchung'), 'Hinweis auf keine automatische Buchung fehlt');
        assert.ok((await page.locator('tr[data-quarantine-id]').count()) >= 9, 'Erwartete Anzahl Datensätze');
      } finally {
        await browser.close();
      }
    });

    await runner.check('Detail: Originaldaten, Konflikthinweis und keine Buchung', async () => {
      const { browser, page } = await launch('desktop-full-hd');
      try {
        await login(page, ACCOUNTS.admin);
        await openQuarantine(page);
        await waitForQuarantineRows(page, 9);
        await page.locator('tr[data-quarantine-id][data-operation-id="' + byOp.conflict.operationId + '"]').locator('button', { hasText: 'Details' }).click();
        await page.waitForSelector('.modal', { timeout: 10000 });
        const text = await page.textContent('.modal');
        assert.ok(text.includes(byOp.conflict.operationId), 'Detail zeigt den Datensatz');
        assert.ok(text.includes('Originaldaten'), 'Detail zeigt Originaldaten');
        assert.ok(text.includes('Integritätskonflikt'), 'Detail zeigt den Integritätskonflikt');
        assert.ok(text.includes('keine normale'), 'Detail erklärt: keine automatische Buchung');
        await page.click('.modal [data-action="close-modal"]');
      } finally {
        await browser.close();
      }
    });

    await runner.check('Prüfung starten + Freigeben mit Begründung; keine normale Buchung', async () => {
      const before = await counts();
      const { browser, page } = await launch('desktop-full-hd');
      try {
        await login(page, ACCOUNTS.admin);
        await openQuarantine(page);
        await waitForQuarantineRows(page, 9);
        await openDecisionModal(page, byOp.ui.operationId, 'Prüfung starten');
        await submitDecision(page, 'Offline-Sequenz und Zeitstempel geprüft, freigegeben zur Prüfung', 'Prüfung starten');
        await waitForStatus(page, byOp.ui.operationId, 'In Prüfung');
        await openDecisionModal(page, byOp.ui.operationId, 'Freigeben');
        await submitDecision(page, 'Inhalt, Sequenz und Gerätekorrelation geprüft – freigegeben für manuelle Weiterbearbeitung', 'Freigeben');
        await waitForStatus(page, byOp.ui.operationId, 'Freigegeben zur manuellen Weiterbearbeitung');
        assert.ok((await page.textContent('#toast-root')).includes('keine normale Buchung'), 'Toast weist auf keine Buchung hin');

        const after = await counts();
        assert.equal(after.events, before.events, 'Freigabe darf keine normale Buchung erzeugen');
        assert.equal(after.receipts, before.receipts, 'Freigabe darf keinen normalen Receipt erzeugen');
        const { rows } = await db.query('SELECT quarantine_status, reviewed_by, review_note, decision_action FROM time_tracking_quarantine_records WHERE id=$1', [byOp.ui.id]);
        assert.equal(rows[0].quarantine_status, 'approved_for_manual_processing');
        assert.equal(rows[0].decision_action, 'approve');
        assert.ok(rows[0].reviewed_by, 'Entscheider wird gespeichert');
        assert.equal(rows[0].review_note, 'Inhalt, Sequenz und Gerätekorrelation geprüft – freigegeben für manuelle Weiterbearbeitung');
      } finally {
        await browser.close();
      }
    });

    await runner.check('Ablehnen mit Begründung; ohne Begründung keine Entscheidung (400 serverseitig)', async () => {
      const before = await counts();
      const { browser, page } = await launch('desktop-full-hd');
      try {
        await login(page, ACCOUNTS.admin);
        await openQuarantine(page);
        await waitForQuarantineRows(page, 9);
        const dialogs = [];
        page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept(); });

        // Ohne Begründung: UI blockiert und sendet keine Entscheidung.
        await openDecisionModal(page, byOp.noReason.operationId, 'Prüfung starten');
        let decisionPosts = 0;
        page.on('request', (req) => {
          if (req.method() === 'POST' && req.url().includes('/decision')) decisionPosts += 1;
        });
        await page.fill('#quarantine-reason', '');
        await page.click('.modal button[data-action="quarantine-submit-decision"]:has-text("Prüfung starten")');
        await page.waitForTimeout(400);
        assert.equal(decisionPosts, 0, 'Ohne Begründung darf kein Decision-Request gesendet werden');
        assert.ok((await page.textContent('#toast-root')).includes('Begründung'), 'Validierungsmeldung für fehlende Begründung');

        // Kurze Begründung (unter 10 Zeichen) wird ebenfalls blockiert.
        await page.fill('#quarantine-reason', 'kurz');
        await page.click('.modal button[data-action="quarantine-submit-decision"]:has-text("Prüfung starten")');
        await page.waitForTimeout(300);
        assert.equal(decisionPosts, 0, 'Kurze Begründung darf keinen Decision-Request auslösen');

        // Serverseitig: leere/kurze Begründung -> 400 reason_required.
        const noReason = await api(page, 'POST', `/api/time-tracking/quarantine/${byOp.noReason.id}/decision`, { action: 'start_review', reason: '' });
        assert.equal(noReason.status, 400);
        assert.equal(noReason.body.code, 'reason_required');
        const shortReason = await api(page, 'POST', `/api/time-tracking/quarantine/${byOp.noReason.id}/decision`, { action: 'start_review', reason: 'kurz' });
        assert.equal(shortReason.status, 400);
        assert.equal(shortReason.body.code, 'reason_required');

        // Erst mit ausreichender Begründung Prüfung starten, dann ablehnen.
        await page.fill('#quarantine-reason', 'Datensatz nicht nachvollziehbar, Gerätesignatur und Herkunft geprüft');
        await page.click('.modal button[data-action="quarantine-submit-decision"]:has-text("Prüfung starten")');
        await page.waitForFunction(() => !document.querySelector('#quarantine-reason'), { timeout: 10000 });
        await waitForStatus(page, byOp.noReason.operationId, 'In Prüfung');
        await openDecisionModal(page, byOp.noReason.operationId, 'Ablehnen');
        await page.fill('#quarantine-reason', 'Ablehnung: Inhalt und Herkunft konnten nicht vollständig geprüft werden');
        await page.click('.modal button[data-action="quarantine-submit-decision"]:has-text("Ablehnen")');
        await page.waitForFunction(() => !document.querySelector('#quarantine-reason'), { timeout: 10000 });
        await waitForStatus(page, byOp.noReason.operationId, 'Abgelehnt');
        assert.ok(dialogs.length > 0, 'Ablehnen fragt nach Bestätigung');
        const after = await counts();
        assert.equal(after.events, before.events, 'Ablehnung darf keine normale Buchung erzeugen');
        assert.equal(after.receipts, before.receipts, 'Ablehnung darf keinen normalen Receipt erzeugen');
      } finally {
        await browser.close();
      }
    });

    await runner.check('Abschließen einer freigegebenen Entscheidung (UI)', async () => {
      const before = await counts();
      const { browser, page } = await launch('desktop-full-hd');
      try {
        await login(page, ACCOUNTS.admin);
        await openQuarantine(page);
        await waitForQuarantineRows(page, 9);
        await openDecisionModal(page, byOp.approved.operationId, 'Abschließen');
        await submitDecision(page, 'Manuelle Weiterbearbeitung erledigt, Originaldaten unverändert', 'Abschließen');
        await waitForStatus(page, byOp.approved.operationId, 'Verarbeitung abgeschlossen');
        const after = await counts();
        assert.equal(after.events, before.events, 'Abschließen darf keine normale Buchung erzeugen');
        assert.equal(after.receipts, before.receipts, 'Abschließen darf keinen normalen Receipt erzeugen');
      } finally {
        await browser.close();
      }
    });

    await runner.check('403 Mitarbeiter: keine Quarantäne-Sicht, keine Entscheidung', async () => {
      const { browser, page } = await launch('desktop-full-hd');
      try {
        await login(page, ACCOUNTS.employee);
        assert.equal(await page.locator('.nav-item[data-view="quarantine"]').isVisible(), false, 'Mitarbeiter sieht die Quarantäne-Ansicht nicht');
        await page.waitForFunction(() => document.querySelector('#crumb')?.textContent?.trim() === 'Mein Dienstplan', { timeout: 10000 });
        assert.equal((await page.textContent('#crumb')).trim(), 'Mein Dienstplan');

        const list = await api(page, 'GET', '/api/time-tracking/quarantine');
        assert.equal(list.status, 403);
        const decision = await api(page, 'POST', `/api/time-tracking/quarantine/${byOp.ui.id}/decision`, { action: 'approve', reason: 'Mitarbeiter versucht freizugeben' });
        assert.equal(decision.status, 403);
        const exportRes = await api(page, 'POST', '/api/time-tracking/quarantine/export', { password: EXPORT_PASSWORD, confirmPassword: EXPORT_PASSWORD });
        assert.equal(exportRes.status, 403);
      } finally {
        await browser.close();
      }
    });

    await runner.check('Site-Lead: nur eigenes Objekt, fremde Entscheidung 403/404', async () => {
      const { browser, page } = await launch('desktop-full-hd');
      try {
        await login(page, ACCOUNTS.siteLead);
        await openQuarantine(page);
        await waitForQuarantineRows(page, 8);
        const text = await page.textContent('#page');
        assert.ok(!text.includes(byOp.s2.operationId), 'Fremdes Objekt wird nicht angezeigt');
        assert.ok(text.includes(byOp.ui.operationId), 'Eigenes Objekt ist sichtbar');
        assert.ok((await page.locator('tr[data-quarantine-id]').count()) >= 8, 'Nur eigene Objekte in der Liste');

        const list = await api(page, 'GET', '/api/time-tracking/quarantine');
        assert.equal(list.status, 200);
        assert.deepEqual(list.body.scope, { full: false, siteIds: ['s1'] });
        assert.ok(list.body.records.every((r) => r.siteId === 's1'), 'Nur eigene Objekte in der Liste');

        const foreignDetail = await api(page, 'GET', `/api/time-tracking/quarantine/${byOp.s2.id}`);
        assert.ok([403, 404].includes(foreignDetail.status));
        const foreignDecision = await api(page, 'POST', `/api/time-tracking/quarantine/${byOp.s2.id}/decision`, { action: 'start_review', reason: 'Versuch der Fremdentscheidung' });
        assert.equal(foreignDecision.status, 403);
        assert.equal(foreignDecision.body.code, 'out_of_scope');
        const ownDecision = await api(page, 'POST', `/api/time-tracking/quarantine/${byOp.uiReject.id}/decision`, { action: 'start_review', reason: 'Eigene Objektentscheidung mit ausreichender Begruendung' });
        assert.equal(ownDecision.status, 200, `Eigene Entscheidung fehlgeschlagen: ${JSON.stringify(ownDecision.body)}`);
      } finally {
        await browser.close();
      }
    });

    await runner.check('Export: verschlüsselt, nur Ciphertext-Download, no-store, kein Klartext', async () => {
      const { browser, page } = await launch('desktop-full-hd');
      const exportResponses = [];
      const downloads = [];
      page.on('response', (res) => {
        if (new URL(res.url()).pathname === '/api/time-tracking/quarantine/export') exportResponses.push(res);
      });
      page.on('download', (d) => downloads.push(d.suggestedFilename()));
      try {
        await login(page, ACCOUNTS.admin);
        await openQuarantine(page);
        await waitForQuarantineRows(page, 9);
        const download = await startExport(page, EXPORT_PASSWORD);
        assert.ok(download, 'Es muss einen Download geben');
        assert.ok(download.suggestedFilename().startsWith('quarantine-export-'), `Dateiname ist verschlüsselt/exportiert: ${download.suggestedFilename()}`);
        const file = `/tmp/p11-quarantine-export-${Date.now()}.json`;
        await download.saveAs(file);
        const raw = fs.readFileSync(file, 'utf8');

        const envelope = JSON.parse(raw);
        assert.equal(envelope.format, 'wwp-quarantine-export-encrypted-v2');
        assert.equal(envelope.version, 2);
        assert.equal(envelope.kdf, 'PBKDF2-SHA256');
        assert.equal(envelope.iterations, 310000);
        assert.equal(envelope.cipher, 'AES-256-GCM');
        assert.ok(envelope.salt && envelope.iv && envelope.tag && envelope.ciphertext, 'Enveloppe enthält alle Felder');
        assert.ok(!raw.includes(MARKER_PREFIX), 'Export darf keinen Klartext-Payload enthalten');
        assert.ok(!raw.includes(EXPORT_PASSWORD), 'Export darf das Passwort nicht enthalten');
        assert.equal(downloads.length, 1, 'Es wird genau eine Datei heruntergeladen');

        // Serverseitige Header: no-store und nosniff.
        assert.ok(exportResponses.length >= 1, 'Export-Request wurde beobachtet');
        const headers = exportResponses[0].headers();
        assert.ok((headers['cache-control'] || '').toLowerCase().includes('no-store'), 'Cache-Control no-store fehlt');
        assert.equal(headers['x-content-type-options'], 'nosniff');

        // Clientseitige Entschlüsselung mit dem Passwort (Integritätsprüfung).
        const records = qlib.decryptQuarantineExport(envelope, EXPORT_PASSWORD);
        assert.equal(records.length, envelope.aad.recordCount);
        assert.ok(records.some((r) => r.operationId === byOp.ui.operationId));
        assert.ok(records.every((r) => r.originalPayload && r.payloadSha256));

        // Falsches Passwort / manipulierter Ciphertext / manipulierte Metadaten.
        assert.throws(() => qlib.decryptQuarantineExport(envelope, 'Falsches-Passwort-2026!'), /Passwort|manipuliert/);
        const tamperedCipher = { ...envelope, ciphertext: (envelope.ciphertext[0] === 'A' ? 'B' : 'A') + envelope.ciphertext.slice(1) };
        assert.throws(() => qlib.decryptQuarantineExport(tamperedCipher, EXPORT_PASSWORD), /manipuliert/);
        const tamperedMeta = { ...envelope, aad: { ...envelope.aad, recordCount: envelope.aad.recordCount + 1 } };
        assert.throws(() => qlib.decryptQuarantineExport(tamperedMeta, EXPORT_PASSWORD), /manipuliert/);
      } finally {
        await browser.close();
      }
    });

    await runner.check('Export: zu kurzes Passwort/Mismatch und manipulierte Antwort blockieren Download', async () => {
      const { browser, page } = await launch('desktop-full-hd');
      try {
        await login(page, ACCOUNTS.admin);
        await openQuarantine(page);
        await waitForQuarantineRows(page, 9);

        // Server: zu kurzes Passwort / Mismatch -> 400.
        const short = await api(page, 'POST', '/api/time-tracking/quarantine/export', { password: 'kurz', confirmPassword: 'kurz' });
        assert.equal(short.status, 400);
        assert.equal(short.body.code, 'export_password_too_short');
        const mismatch = await api(page, 'POST', '/api/time-tracking/quarantine/export', { password: EXPORT_PASSWORD, confirmPassword: 'Anderes-Passwort-2026!' });
        assert.equal(mismatch.status, 400);
        assert.equal(mismatch.body.code, 'export_password_mismatch');

        // UI: kurzes Passwort -> keine Anfrage, kein Download.
        let posts = 0;
        page.on('request', (req) => { if (req.method() === 'POST' && req.url().includes('/quarantine/export')) posts += 1; });
        await page.click('[data-action="quarantine-export"]');
        await page.fill('#quarantine-export-password', 'kurz');
        await page.fill('#quarantine-export-confirm', 'kurz');
        const downloadPromise = page.waitForEvent('download', { timeout: 3000 }).catch(() => null);
        await page.click('[data-action="quarantine-export-run"]');
        // Toast zuerst prüfen, damit er nicht nach dem 3s-Download-Wait abgeblitzt ist.
        await page.waitForFunction(() => document.querySelector('#toast-root')?.textContent?.includes('12 Zeichen'), undefined, { timeout: 10000 });
        assert.ok((await page.textContent('#toast-root')).includes('12 Zeichen'), 'Hinweis auf Passwortlänge');
        const download = await downloadPromise;
        assert.equal(download, null, 'Kurzes Passwort darf nicht exportieren');
        assert.equal(posts, 0, 'Client validiert das Passwort vor dem Request');

        // UI: Passwort/Bestätigung weichen ab -> keine Anfrage.
        await page.fill('#quarantine-export-password', EXPORT_PASSWORD);
        await page.fill('#quarantine-export-confirm', 'Anderes-Passwort-2026!');
        const downloadPromise2 = page.waitForEvent('download', { timeout: 3000 }).catch(() => null);
        await page.click('[data-action="quarantine-export-run"]');
        // Toast zuerst prüfen, damit er nicht nach dem 3s-Download-Wait abgeblitzt ist.
        await page.waitForFunction(() => document.querySelector('#toast-root')?.textContent?.includes('stimmen nicht überein'), undefined, { timeout: 10000 });
        assert.ok((await page.textContent('#toast-root')).includes('stimmen nicht überein'), 'Hinweis auf Passwort-Mismatch');
        const download2 = await downloadPromise2;
        assert.equal(download2, null, 'Mismatch darf nicht exportieren');

        // Manipulierte Serverantwort (Metadaten) -> kein Download, Fehlermeldung.
        await page.locator('#modal-root .modal').locator('[data-action="close-modal"]').first().click().catch(() => {});
        await page.click('[data-action="quarantine-export"]');
        await page.fill('#quarantine-export-password', EXPORT_PASSWORD);
        await page.fill('#quarantine-export-confirm', EXPORT_PASSWORD);
        await page.route('**/api/time-tracking/quarantine/export', async (route) => {
          const response = await route.fetch();
          const data = await response.json();
          data.envelope.aad.recordCount = data.envelope.aad.recordCount + 1;
          await route.fulfill({ response, json: data });
        });
        const tamperedDownloadPromise = page.waitForEvent('download', { timeout: 3000 }).catch(() => null);
        await page.click('[data-action="quarantine-export-run"]');
        // Toast zuerst prüfen, damit er nicht nach dem 3s-Download-Wait abgeblitzt ist.
        await page.waitForFunction(() => document.querySelector('#toast-root')?.textContent?.includes('manipuliert'), undefined, { timeout: 10000 });
        assert.ok((await page.textContent('#toast-root')).includes('manipuliert'), 'Manipulationsfehler wird angezeigt');
        const tamperedDownload = await tamperedDownloadPromise;
        assert.equal(tamperedDownload, null, 'Manipulierter Export darf nicht heruntergeladen werden');
      } finally {
        await browser.close();
      }
    });

    await runner.check('Regression: Navigation/Ansichten nach Quarantäne-Tests intakt', async () => {
      const { browser, page } = await launch('desktop-full-hd');
      try {
        await login(page, ACCOUNTS.admin);
        await openQuarantine(page);
        await waitForQuarantineRows(page, 9);
        await openView(page, 'dashboard');
        assert.equal((await page.textContent('#crumb')).trim(), 'Überblick');
        assert.ok((await page.textContent('#page')).trim().length > 30);
        await openView(page, 'time-tracking');
        assert.equal((await page.textContent('#crumb')).trim(), 'Zeiterfassung');
      } finally {
        await browser.close();
      }
    });
  } finally {
    await db.end();
  }
  return runner.results;
}

module.exports = { run };