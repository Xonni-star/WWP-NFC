// Echter Docker-/Compose-Integrationstest für die Wachtwerk-Pro-Webverwaltung.
//
// Der Test startet KEINE Container (erledigt scripts/docker-integration-test.sh):
// er meldet sich mit dem Test-Admin an, lädt ein DMS-Dokument über die
// Anwendung, erstellt ein vollständiges Backup (DB + DMS-Dateien), prüft die
// Prüfsummen/Datenbankzuordnung und stellt den Backup-Wiederherstellung wieder
// her. Die Phasen sind so aufgebaut, dass das Bash-Skript dazwischen den
// Compose-Stack stoppen/neubauen und die Persistenz prüfen kann.
//
// Ablauf je Phase: Chromium über tests/browser/helpers.js, Login (inkl. TOTP-
// Einrichtung/-lesen aus der isolierten Testdatenbank), API-Calls mit CSRF
// über den Browser-Kontext. Keine Produktivdaten, keine Produktionscredentials.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Client } = require('pg');
const assert = require('node:assert/strict');
const { launch, login, ACCOUNTS } = require('../browser/helpers');

const STATE_FILE = process.env.DOCKER_FLOW_STATE || '/tmp/docker-flow-state.json';
const EVIDENCE_FILE = process.env.DOCKER_FLOW_EVIDENCE || '/tmp/docker-flow-last.json';
const DATABASE_URL = process.env.DATABASE_URL || '';
const ADMIN_EMAIL = ACCOUNTS.admin.email;
const ADMIN_PASSWORD = ACCOUNTS.admin.password;

// Kleiner, synthetischer PDF-Inhalt mit fester Prüfsumme. Der Inhalt ist
// ausdrücklich Testdaten und enthält keine personenbezogenen Daten.
const PDF1 = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\nDocker-Integration Bootstrap\n');
const PDF2 = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\nDocker-Integration Nach dem Backup\n');
const PDF3 = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\nDocker-Integration Parallel-Restore\n');

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

function readState() {
  if (!fs.existsSync(STATE_FILE)) throw new Error(`State-Datei fehlt: ${STATE_FILE}`);
  return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
}

function writeState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function writeEvidence(phase, result) {
  const evidence = { phase, at: new Date().toISOString(), ...result };
  fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(evidence, null, 2));
  console.log(`[docker-flow] ${phase}: ${result.ok ? 'BESTANDEN' : 'FEHLGESCHLAGEN'}`);
  if (!result.ok) process.exitCode = 1;
  return evidence;
}

async function dbQuery(sql, params) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(sql, params)).rows;
  } finally {
    await client.end();
  }
}

// Der Browser-Kontext liefert Session/CSRF mit; die API-Calls laufen im Page-
// Kontext, damit Same-Origin/CSRF-Regeln und Cookies wie in den Browser-Tests.
async function api(page, method, url, body, raw) {
  return page.evaluate(async ({ method, url, body, raw }) => {
    const me = await (await fetch('/api/auth/me', { credentials: 'same-origin' })).json();
    const headers = { 'X-CSRF-Token': me.csrfToken };
    if (raw) headers['Content-Type'] = raw.type;
    else if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body: raw ? new Uint8Array(raw.bytes) : (body ? JSON.stringify(body) : undefined)
    });
    const text = await response.text();
    let parsed;
    try { parsed = text ? JSON.parse(text) : null; } catch (_) { parsed = text; }
    return { status: response.status, ok: response.ok, body: parsed };
  }, { method, url, body, raw });
}

async function uploadDocument(page, content, name, title) {
  return api(page, 'POST',
    `/api/dms/documents?name=${encodeURIComponent(name)}&titel=${encodeURIComponent(title)}`,
    null, { type: 'application/pdf', bytes: [...content] });
}

async function downloadDocument(page, documentId) {
  return page.evaluate(async (id) => {
    const r = await fetch(`/api/dms/documents/${encodeURIComponent(id)}/download`, { credentials: 'same-origin' });
    const bytes = new Uint8Array(await r.arrayBuffer());
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const sha = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    return { status: r.status, sha, bytes: Array.from(bytes) };
  }, documentId);
}

async function createBackup(page) {
  return api(page, 'POST', '/api/admin/backup', {});
}

async function listBackups(page) {
  return api(page, 'GET', '/api/admin/backup');
}

async function downloadBackup(page, name) {
  return page.evaluate(async (n) => {
    const r = await fetch(`/api/admin/backup/${encodeURIComponent(n)}`, { credentials: 'same-origin' });
    return { status: r.status, bytes: Array.from(new Uint8Array(await r.arrayBuffer())) };
  }, name);
}

async function uploadBackup(page, buffer) {
  return api(page, 'POST', '/api/admin/backup/upload', null, {
    type: 'application/gzip',
    bytes: [...buffer]
  });
}

async function restoreBackup(page, name) {
  return api(page, 'POST', `/api/admin/backup/${encodeURIComponent(name)}/restore`, { confirm: 'WIEDERHERSTELLEN' });
}

async function readBackupDump(page, name) {
  const downloaded = await downloadBackup(page, name);
  assert.equal(downloaded.status, 200, `Backup ${name} nicht ladbar: ${downloaded.status}`);
  return JSON.parse(zlib.gunzipSync(Buffer.from(downloaded.bytes)));
}

async function backupContainsDocument(page, backupName, storageName, expectedSha) {
  const downloaded = await downloadBackup(page, backupName);
  assert.equal(downloaded.status, 200, `Backup ${backupName} nicht ladbar: ${downloaded.status}`);
  const buffer = Buffer.from(downloaded.bytes);
  const dump = JSON.parse(zlib.gunzipSync(buffer));
  const entry = dump.dmsFiles?.[storageName];
  assert.ok(entry, `Dokumentdatei ${storageName} nicht im Backup ${backupName}`);
  assert.equal(entry.sha256, expectedSha, 'Prüfsumme der Dokumentdatei im Backup weicht ab');
  return { dump, sha256: sha256(buffer) };
}

async function uploadDocumentAndRecord(page, content, name, title, key, state) {
  const uploaded = await uploadDocument(page, content, name, title);
  assert.equal(uploaded.status, 201, `${name} Upload fehlgeschlagen: ${JSON.stringify(uploaded.body)}`);
  assert.equal(uploaded.body.sha256, sha256(content), `${name} Prüfsumme weicht ab`);
  const rows = await dbQuery(
    'SELECT storage_name, sha256, version_no FROM dms_document_versions WHERE document_id=$1 ORDER BY version_no DESC LIMIT 1',
    [uploaded.body.id]
  );
  assert.equal(rows.length, 1, `${name}: keine DB-Version gefunden`);
  assert.equal(rows[0].sha256, uploaded.body.sha256, `${name}: DB-Prüfsumme weicht ab`);
  state[key] = {
    id: uploaded.body.id,
    version: uploaded.body.version,
    sha256: uploaded.body.sha256,
    storageName: rows[0].storage_name,
    fileName: name,
    title
  };
  writeState(state);
  return state[key];
}

async function verifyDocumentDownload(page, id, expectedSha, label) {
  const downloaded = await downloadDocument(page, id);
  assert.equal(downloaded.status, 200, `${label} Download fehlgeschlagen: ${downloaded.status}`);
  assert.equal(downloaded.sha, expectedSha, `${label} Download-Prüfsumme weicht ab`);
  return downloaded;
}

async function documentExists(page, id) {
  const result = await api(page, 'GET', `/api/dms/documents/${encodeURIComponent(id)}`);
  return result.status === 200;
}

async function listDocuments(page) {
  const result = await api(page, 'GET', '/api/dms/documents');
  assert.equal(result.status, 200, 'Dokumentliste nicht abrufbar');
  return result.body.documents || [];
}

async function restoreAndVerify(page, state, label) {
  const restored = await restoreBackup(page, state.backup);
  assert.equal(restored.status, 200, `${label} Restore fehlgeschlagen: ${JSON.stringify(restored.body)}`);
  assert.equal(restored.body.ok, true, `${label} Restore meldet keinen Erfolg`);
  assert.ok(restored.body.safetyBackup, `${label} Sicherheitsbackup fehlt`);
  // Der Restore ersetzt die Benutzer/Tabellen; Sitzungen sind ungültig.
  // Neu anmelden und danach Datei/DB prüfen.
  await login(page);
  await verifyDocumentDownload(page, state.doc1.id, state.doc1.sha256, `${label} Dokument 1`);
  assert.equal(await documentExists(page, state.doc2?.id), false, `${label} Dokument 2 ist nach dem Restore noch vorhanden`);
  assert.equal(await documentExists(page, state.doc3?.id), false, `${label} Dokument 3 ist nach dem Restore noch vorhanden`);
  const remaining = await listDocuments(page);
  assert.ok(!remaining.some((d) => d.id === state.doc2?.id), `${label} Dokument 2 in der Liste nach Restore`);
  assert.ok(!remaining.some((d) => d.id === state.doc3?.id), `${label} Dokument 3 in der Liste nach Restore`);
  return restored.body;
}

async function phaseBootstrap() {
  const { browser, page } = await launch();
  try {
    await login(page);
    const state = { doc1: null, doc2: null, doc3: null, backup: null };
    const doc1 = await uploadDocumentAndRecord(page, PDF1, 'docker-bootstrap.pdf', 'Docker Bootstrap', 'doc1', state);
    const created = await createBackup(page);
    assert.equal(created.status, 201, `Backup-Erstellung fehlgeschlagen: ${JSON.stringify(created.body)}`);
    assert.ok(created.body.name, 'Backupname fehlt');
    assert.ok(Number(created.body.dmsFiles) >= 1, 'Backup enthält keine DMS-Dateien');
    const { dump, sha256: backupSha } = await backupContainsDocument(page, created.body.name, doc1.storageName, doc1.sha256);
    assert.equal(Number(created.body.dmsFiles), Object.keys(dump.dmsFiles).length, 'Backup meldet eine andere Dateianzahl als der Inhalt');
    state.backup = created.body.name;
    state.backupSha = backupSha;
    state.backupDmsFiles = Object.keys(dump.dmsFiles).length;
    writeState(state);
    return { ok: true, checks: ['Dokument 1 hochgeladen', 'DB-Zuordnung/Prüfsumme geprüft', 'Backup enthält Dokument 1', 'Backup-Dateianzahl konsistent'], doc1, backup: state.backup };
  } finally {
    await browser.close();
  }
}

async function phaseVerifyAfterRestart() {
  const { browser, page } = await launch();
  try {
    await login(page);
    const state = readState();
    await verifyDocumentDownload(page, state.doc1.id, state.doc1.sha256, 'Nach Neustart Dokument 1');
    const backups = await listBackups(page);
    assert.equal(backups.status, 200);
    assert.ok(backups.body.backups.some((b) => b.name === state.backup), 'Backup fehlt nach Neustart');
    return { ok: true, checks: ['Dokument 1 nach Neustart identisch', 'Backup nach Neustart vorhanden'] };
  } finally {
    await browser.close();
  }
}

async function phaseCreateDoc2() {
  const { browser, page } = await launch();
  try {
    await login(page);
    const state = readState();
    const doc2 = await uploadDocumentAndRecord(page, PDF2, 'docker-after-backup.pdf', 'Docker Nach Backup', 'doc2', state);
    return { ok: true, checks: ['Dokument 2 nach Backup erstellt'], doc2 };
  } finally {
    await browser.close();
  }
}

async function phaseRestore() {
  const { browser, page } = await launch();
  try {
    await login(page);
    const state = readState();
    const result = await restoreAndVerify(page, state, 'Haupt-Restore');
    return { ok: true, checks: ['Backup wiederhergestellt', 'Sitzung neu angemeldet', 'Dokument 1 identisch', 'Dokument 2 weg'], restored: result };
  } finally {
    await browser.close();
  }
}

async function phaseVerifyFinal() {
  const { browser, page } = await launch();
  try {
    await login(page);
    const state = readState();
    await verifyDocumentDownload(page, state.doc1.id, state.doc1.sha256, 'Final Dokument 1');
    assert.equal(await documentExists(page, state.doc2?.id), false, 'Dokument 2 ist final noch vorhanden');
    const backups = await listBackups(page);
    assert.equal(backups.status, 200);
    assert.ok(backups.body.backups.some((b) => b.name === state.backup), 'Backup fehlt final');
    return { ok: true, checks: ['Dokument 1 final identisch', 'Dokument 2 final weg', 'Backup final vorhanden'] };
  } finally {
    await browser.close();
  }
}

// Fehlertest: fehlt eine referenzierte DMS-Datei, darf ein neues Backup nicht
// zum stillschweigenden Restore führen. Der bestehende gute Backup bleibt
// verwendbar; der Aufruf prüft die Ablehnung/Denial, nicht den Erfolg.
async function phaseBackupMissingFileRejected() {
  const { browser, page } = await launch();
  try {
    await login(page);
    const state = readState();
    const before = await listBackups(page);
    const created = await createBackup(page);
    // Die Anwendung lehnt ein unvollständiges Backup bereits beim Erstellen
    // ab (kein Backup-File). Falls sie doch ein Backup erzeugt, muss dessen
    // Restore abgelehnt werden. Beide Verhalten verhindern ein stilles
    // Restore einer fehlenden Datei; entscheidend ist: kein unvollständiges
    // Backup wird erfolgreich wiederhergestellt.
    if (created.status !== 201) {
      assert.ok([400, 409, 422, 500].includes(created.status),
        `Unerwarteter Status bei fehlender Datei: ${created.status} ${JSON.stringify(created.body)}`);
      const after = await listBackups(page);
      assert.equal(after.status, 200);
      assert.equal(after.body.backups.length, before.body.backups.length,
        'Trotz fehlender Datei wurde ein Backup angelegt');
      assert.ok(after.body.backups.some((b) => b.name === state.backup),
        'Guter Backup fehlt nach Ablehnung');
      return {
        ok: true,
        checks: ['Backup bei fehlender Datei abgelehnt', 'Kein unvollständiges Backup angelegt', 'Guter Backup erhalten'],
        rejectedStatus: created.status
      };
    }
    const dump = await readBackupDump(page, created.body.name);
    assert.ok(!dump.dmsFiles?.[state.doc1.storageName],
      'Backup enthält die fehlende Dokumentdatei trotzdem');
    // Der unvollständige Backup darf nicht wiederhergestellt werden.
    const restored = await restoreBackup(page, created.body.name);
    assert.notEqual(restored.status, 200, 'Unvollständiges Backup wurde trotzdem erfolgreich wiederhergestellt');
    assert.match(JSON.stringify(restored.body), /fehlt|unvollständig|Prüfsumme|Datei/i,
      'Fehlermeldung nennt die fehlende Datei nicht');
    return { ok: true, checks: ['Neues Backup ohne fehlende Datei erstellt', 'Restore des unvollständigen Backups abgelehnt'], rejectedStatus: restored.status };
  } finally {
    await browser.close();
  }
}

// Fehlertest: beschädigte Datei (Inhalt verändert, DB-Prüfsumme alt). Der neue
// Backup muss beim Restore über die DMS-Prüfsumme abgelehnt werden.
async function phaseCorruptFileBackupRejected() {
  const { browser, page } = await launch();
  try {
    await login(page);
    const state = readState();
    const before = await listBackups(page);
    const created = await createBackup(page);
    if (created.status !== 201) {
      assert.ok([400, 409, 422, 500].includes(created.status),
        `Unerwarteter Status bei beschädigter Datei: ${created.status} ${JSON.stringify(created.body)}`);
      const after = await listBackups(page);
      assert.equal(after.status, 200);
      assert.equal(after.body.backups.length, before.body.backups.length,
        'Trotz beschädigter Datei wurde ein Backup angelegt');
      assert.ok(after.body.backups.some((b) => b.name === state.backup),
        'Guter Backup fehlt nach Ablehnung');
      return {
        ok: true,
        checks: ['Backup mit beschädigter Datei abgelehnt', 'Guter Backup erhalten'],
        rejectedStatus: created.status
      };
    }
    const dump = await readBackupDump(page, created.body.name);
    const entry = dump.dmsFiles?.[state.doc1.storageName];
    assert.ok(entry, 'Beschädigte Datei nicht im neuen Backup');
    assert.equal(entry.sha256, sha256(Buffer.from(entry.content, 'base64')),
      'Backup-Prüfsumme passt nicht zum eingespeicherten Inhalt');
    assert.notEqual(entry.sha256, state.doc1.sha256, 'Beschädigung wurde nicht in der Datei sichtbar');
    const restored = await restoreBackup(page, created.body.name);
    assert.notEqual(restored.status, 200, 'Beschädigtes Backup wurde trotzdem erfolgreich wiederhergestellt');
    return { ok: true, checks: ['Beschädigte Datei im Backup erkannt', 'Restore abgelehnt'], rejectedStatus: restored.status };
  } finally {
    await browser.close();
  }
}

async function phaseRestoreGoodAndVerify() {
  const { browser, page } = await launch();
  try {
    await login(page);
    const state = readState();
    const result = await restoreAndVerify(page, state, 'Wiederherstellung nach Fehlertest');
    return { ok: true, checks: ['Guter Backup wiederhergestellt', 'Dokument 1 identisch', 'Zusätzliche Dokumente weg'], restored: result };
  } finally {
    await browser.close();
  }
}

async function phaseInvalidBackupRejected() {
  const { browser, page } = await launch();
  try {
    await login(page);
    const invalid = zlib.gzipSync(Buffer.from('kein wwp-backup'));
    const uploaded = await uploadBackup(page, invalid);
    assert.equal(uploaded.status, 400, `Ungültiges Backup wurde nicht abgelehnt: ${uploaded.status} ${JSON.stringify(uploaded.body)}`);
    const missing = await restoreBackup(page, 'docker-it-entscheidend-nicht-vorhanden.json.gz');
    assert.equal(missing.status, 404, `Nicht vorhandenes Backup nicht mit 404 abgelehnt: ${missing.status}`);
    return { ok: true, checks: ['Ungültiges Backup beim Upload abgelehnt', 'Nicht vorhandenes Restore mit 404 abgelehnt'] };
  } finally {
    await browser.close();
  }
}

async function phaseWrongChecksumRejected() {
  const { browser, page } = await launch();
  try {
    await login(page);
    const state = readState();
    const dump = await readBackupDump(page, state.backup);
    assert.ok(dump.dmsFiles?.[state.doc1.storageName], 'Referenzdatei nicht im guten Backup');
    dump.dmsFiles[state.doc1.storageName].sha256 = '0'.repeat(64);
    const before = await listBackups(page);
    const uploaded = await uploadBackup(page, zlib.gzipSync(Buffer.from(JSON.stringify(dump))));
    assert.equal(uploaded.status, 400, `Manipulierte Prüfsumme wurde nicht abgelehnt: ${uploaded.status} ${JSON.stringify(uploaded.body)}`);
    const after = await listBackups(page);
    assert.equal(after.body.backups.length, before.body.backups.length, 'Manipuliertes Backup wurde trotzdem gespeichert');
    return { ok: true, checks: ['Manipulierte DMS-Prüfsumme beim Upload abgelehnt', 'Backup-Liste unverändert'] };
  } finally {
    await browser.close();
  }
}

// Zwei unabhängige Sitzungen/restores parallel: die Restore-Sperre muss
// serialisieren/ablehnen, ohne dass ein Teilzustand oder eine doppelte
// Wiederherstellung entsteht.
async function phaseParallelRestores() {
  const first = await launch();
  const second = await launch();
  try {
    await login(first.page);
    await login(second.page);
    const state = readState();
    const doc3 = await uploadDocumentAndRecord(first.page, PDF3, 'docker-parallel.pdf', 'Docker Parallel', 'doc3', state);
    assert.ok(doc3.id, 'Dokument 3 für den Parallel-Restore fehlt');
    const results = await Promise.all([
      restoreBackup(first.page, state.backup),
      restoreBackup(second.page, state.backup)
    ]);
    const statuses = results.map((r) => r.status);
    assert.ok(statuses.includes(200), `Kein Restore erfolgreich: ${statuses.join(', ')}`);
    assert.ok(statuses.some((s) => s !== 200), `Beide Restores parallel ohne Sperr-Reaktion: ${statuses.join(', ')}`);
    // Nach den parallelen Versuchen eindeutig anmelden und den Endzustand prüfen.
    await login(first.page);
    await verifyDocumentDownload(first.page, state.doc1.id, state.doc1.sha256, 'Parallel-Restore Dokument 1');
    assert.equal(await documentExists(first.page, state.doc2?.id), false, 'Dokument 2 nach Parallel-Restore vorhanden');
    assert.equal(await documentExists(first.page, doc3.id), false, 'Dokument 3 nach Parallel-Restore vorhanden');
    const remaining = await listDocuments(first.page);
    assert.ok(!remaining.some((d) => d.id === doc3.id), 'Dokument 3 in der Liste nach Parallel-Restore');
    return { ok: true, checks: ['Zwei parallele Restores gesendet', 'Mindestens einer abgelehnt/serialisiert', 'Endzustand ist der Backup-Zustand'], statuses };
  } finally {
    await first.browser.close();
    await second.browser.close();
  }
}

const PHASES = {
  bootstrap: phaseBootstrap,
  'verify-after-restart': phaseVerifyAfterRestart,
  'create-doc2': phaseCreateDoc2,
  restore: phaseRestore,
  'verify-final': phaseVerifyFinal,
  'backup-missing-file-rejected': phaseBackupMissingFileRejected,
  'corrupt-file-backup-rejected': phaseCorruptFileBackupRejected,
  'restore-good-and-verify': phaseRestoreGoodAndVerify,
  'invalid-backup-rejected': phaseInvalidBackupRejected,
  'wrong-checksum-rejected': phaseWrongChecksumRejected,
  'parallel-restores': phaseParallelRestores
};

async function main() {
  const phase = process.argv[2];
  if (!PHASES[phase]) {
    console.error(`Unbekannte Phase: ${phase || '(leer)'}. Verfügbar: ${Object.keys(PHASES).join(', ')}`);
    process.exit(2);
  }
  if (!DATABASE_URL) {
    console.error('DATABASE_URL fehlt (isolierte Testdatenbank required).');
    process.exit(2);
  }
  try {
    const result = await PHASES[phase]();
    return writeEvidence(phase, result);
  } catch (error) {
    return writeEvidence(phase, {
      ok: false,
      checks: [],
      error: error.message,
      stack: error.stack
    });
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});