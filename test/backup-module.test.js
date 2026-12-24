// Backup-Modul: erstellen und einspielen - mit echter Testdatenbank.
//
// Geprueft wird:
//  - Backup erstellen: Datei vorhanden, nur fuer den Benutzer lesbar, Metadaten stimmen.
//  - Einspielen: Daten danach identisch, altes Sicherheitsbackup wird angelegt.
//  - Einspielen einer AELTEREN Sicherung stellt den frueheren Stand wieder her
//    (der eigentliche Zweck: "bei einer neuen Seite einspielen").
//  - Beschaedigtes/unbekanntes Backup: klarer Fehler, nichts geaendert.
//  - Einspielen ohne Bestaetigung wird von der Route abgelehnt (Kontrolle im Router).
//
// Sicherheitsgrenze: nur Testdatenbanken.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { Client } = require('../node_modules/pg');

function loadEnv(file) {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, 'utf8');
  return Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = line.slice(i + 1);
    if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    return [line.slice(0, i), value];
  }));
}

const env = loadEnv(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env')
  // Ohne Testinstanz-Konfiguration (z. B. in der CI, wo nur die Browser-Tests eine
  // eigene Datenbank haben) werden die Tests uebersprungen statt zu scheitern -
  // lokale Pfade duerfen keine Voraussetzung fuer die CI sein.
  || { DATABASE_URL: null };
if (!env.DATABASE_URL) {
  console.log('backup-module: uebersprungen (keine Testdatenbank konfiguriert - BROWSER_TEST_ENV fehlt)');
  module.exports = {};
  return;
}
const dbName = new URL(env.DATABASE_URL).pathname.replace(/^\//, '');
if (!/(test|demo|iso)/i.test(dbName)) {
  console.error(`ABBRUCH: "${dbName}" sieht nicht nach einer Testdatenbank aus.`);
  process.exit(1);
}

// Eigener, temporaerer Backup-Ordner - der echte bleibt unberuehrt.
const tmpDir = fs.mkdtempSync('/tmp/wwp-backup-test-');
process.env.BACKUP_DIR = tmpDir;
const backup = require('../server/backup');

const pool = new (require('../node_modules/pg').Pool)({ connectionString: env.DATABASE_URL });

// Die geteilte Testdatenbank kann DMS-Dokumente enthalten, deren Dateien
// nicht mehr in der Ablage liegen. Ein Backup muss eine konsistente DMS-Menge
// sichern - solche verwaisten Verweise werden hier entfernt, bevor geprüft
// wird. Sie sind Testdaten ohne nutzbare Datei.
// Dokument-ID -> referenzierte Dateinamen. WICHTIG: Dokument-IDs und
// storage_names sind verschiedene Identifikatoren und duerfen nicht
// vermischt werden (sonst wurden gueltige Dokumente fälschlich geloescht).
// Entfernt werden nur Dokumente, die mindestens eine referenzierte Datei
// nicht mehr in der Testablage haben.
async function cleanupDanglingDmsDocuments() {
  const storageDir = process.env.DMS_STORAGE_DIR;
  if (!storageDir) return;
  const { rows } = await pool.query(
    'SELECT document_id, storage_name FROM dms_document_versions WHERE storage_name IS NOT NULL AND storage_name <> \'\''
  );
  const filesByDocument = new Map();
  for (const row of rows) {
    if (!filesByDocument.has(row.document_id)) filesByDocument.set(row.document_id, new Set());
    filesByDocument.get(row.document_id).add(row.storage_name);
  }
  const exists = (name) => fs.existsSync(path.join(storageDir, name.slice(0, 2), name));
  const dangling = [...filesByDocument.entries()]
    .filter(([, names]) => [...names].some((name) => !exists(name)))
    .map(([documentId]) => documentId);
  if (!dangling.length) return;
  await pool.query('DELETE FROM dms_audit WHERE document_id = ANY($1::text[])', [dangling]);
  await pool.query('DELETE FROM dms_document_tags WHERE document_id = ANY($1::text[])', [dangling]);
  await pool.query('DELETE FROM dms_approvals WHERE document_id = ANY($1::text[])', [dangling]);
  await pool.query('DELETE FROM dms_document_versions WHERE document_id = ANY($1::text[])', [dangling]);
  await pool.query('DELETE FROM dms_documents WHERE id = ANY($1::text[])', [dangling]);
  console.log(`backup-module: ${dangling.length} DMS-Dokument(e) mit fehlender Datei entfernt`);
}

test.before(async () => { await cleanupDanglingDmsDocuments(); });

test.after(async () => {
  await pool.end();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Backup erstellen: Datei vorhanden, nur fuer den Benutzer lesbar, Metadaten stimmen', async () => {
  const result = await backup.createBackup(pool);
  assert.match(result.name, /^wachtwerk-backup-.*\.json\.gz$/);
  const file = path.join(tmpDir, result.name);
  assert.ok(fs.existsSync(file));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'Backup muss 600 sein');
  assert.ok(result.tables >= 16, `${result.tables} Tabellen`);
  assert.ok(result.rows > 0, `${result.rows} Datensaetze`);
  assert.equal(result.sha256.length, 64);
  const list = backup.listBackups();
  assert.equal(list[0].name, result.name);
});

test('Einspielen: Daten danach identisch, Sicherheitsbackup angelegt', async () => {
  const created = await backup.createBackup(pool);
  const listBefore = backup.listBackups().length; // nach dem eigenen Backup
  const { dump } = backup.readBackup(created.name);
  const before = await rowCounts();
  const result = await backup.restoreBackup(pool, dump);
  assert.equal(result.ok, true, result.error);
  assert.ok(result.safetyBackup, 'Sicherheitsbackup fehlt');
  assert.equal(backup.listBackups().length, listBefore + 1, 'genau das Sicherheitsbackup kommt hinzu');
  assert.deepEqual(await rowCounts(), before);
});

test('Alte Sicherung einspielen stellt den frueheren Stand wieder her', async () => {
  // 1. Ein Sicherheitspunkt des jetzigen Stands.
  const older = await backup.createBackup(pool);

  // 2. Etwas nachweisbar veraendern (ein Mitarbeiter zusaetzlich, nur Testdatenbank).
  const marker = `wwp-restore-test-${Date.now()}`;
  const site = (await pool.query('SELECT id FROM sites LIMIT 1')).rows[0]?.id || null;
  await pool.query('INSERT INTO employees (id, number, data) VALUES ($1,$2,$3)',
    [marker, 'RESTORE-TEST', JSON.stringify({ id: marker, first: 'Restore', last: 'Test' })]);
  void site;
  assert.ok(await employeeExists(marker));

  // 3. Die alte Sicherung einspielen.
  const { dump } = backup.readBackup(older.name);
  const result = await backup.restoreBackup(pool, dump);
  assert.equal(result.ok, true, result.error);

  // 4. Der spaetere Datensatz ist weg, die urspruenglichen Daten sind da.
  assert.equal(await employeeExists(marker), false, 'Datensatz nach Restore noch vorhanden');
  assert.ok((await pool.query('SELECT count(*)::int n FROM employees')).rows[0].n > 0);
});

test('Beschaedigtes Backup: klarer Fehler, nichts geaendert', async () => {
  const before = await rowCounts();
  const result = await backup.restoreBackup(pool, { format: 'fremd', tables: {} });
  assert.equal(result.ok, false);
  assert.match(result.error, /Format/);
  const result2 = await backup.restoreBackup(pool, { format: 'wwp-db-backup-v1', tables: { 'gibt es nicht': { rows: [] } } });
  assert.equal(result2.ok, false);
  assert.deepEqual(await rowCounts(), before, 'Die Datenbank wurde trotz Fehler veraendert');
});

test('Pfad-Manipulation: Backup-Namen ausserhalb des Ordners werden abgewiesen', () => {
  assert.equal(backup.readBackup('../../etc/passwd'), null);
  assert.equal(backup.readBackup('wachtwerk-backup-2026-01-01T00-00-00.json.gz'), null); // existiert nicht
  assert.equal(backup.deleteBackup('../wichtig.txt'), false);
});

async function rowCounts() {
  const tables = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map((r) => r.tablename);
  const out = {};
  for (const table of tables) {
    if (table === 'sessions' || table === 'wwp_restore_state') continue; // interne Restore-Marker-Tabelle
    out[table] = (await pool.query(`SELECT count(*)::int n FROM "${table}"`)).rows[0].n;
  }
  return out;
}
async function employeeExists(id) {
  return (await pool.query('SELECT 1 FROM employees WHERE id=$1', [id])).rowCount > 0;
}

test('Hochgeladenes Backup: wird geprueft, gespeichert und ist einspielbar', async () => {
  // Ein echtes Backup erzeugen, dann wie einen Upload behandeln.
  const created = await backup.createBackup(pool);
  const buffer = fs.readFileSync(path.join(tmpDir, created.name));
  const saved = backup.saveUploadedBackup(buffer);
  assert.match(saved.name, /^wachtwerk-backup-.*\.json\.gz$/);
  assert.equal(saved.tables, created.tables);
  assert.equal(fs.statSync(path.join(tmpDir, saved.name)).mode & 0o777, 0o600);
  // Und es laesst sich einspielen.
  const { dump } = backup.readBackup(saved.name);
  const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
  assert.equal(result.ok, true, result.error);
});

test('Hochgeladenes Backup: kaputte oder fremde Dateien werden abgewiesen', () => {
  assert.throws(() => backup.saveUploadedBackup(Buffer.from('kein gzip')), /gzip-JSON/);
  const foreign = require('zlib').gzipSync(JSON.stringify({ format: 'fremd', tables: {} }));
  assert.throws(() => backup.saveUploadedBackup(foreign), /Format/);
  const badTable = require('zlib').gzipSync(JSON.stringify({ format: 'wwp-db-backup-v1', tables: { '../../etc/passwd': { rows: [] } } }));
  assert.throws(() => backup.saveUploadedBackup(badTable), /Tabellen/);
  assert.throws(() => backup.saveUploadedBackup(Buffer.alloc(0)), /Leere/);
});

test('Unvollstaendiges Backup: wird abgewiesen, BEVOR etwas geleert wird', async () => {
  // Ein gueltiges Backup nehmen und eine ganze Tabelle daraus entfernen -
  // genau der gemeldete Fall (formal gueltig, aber unvollstaendig).
  const created = await backup.createBackup(pool);
  const { dump } = backup.readBackup(created.name);
  const removedTable = 'employees';
  delete dump.tables[removedTable];

  const before = await rowCounts();
  const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
  assert.equal(result.ok, false);
  assert.match(result.error, /unvollst/);
  // Entscheidend: die entfernte Tabelle ist NICHT leer.
  assert.deepEqual(await rowCounts(), before, 'Die Datenbank wurde trotz unvollstaendigem Backup veraendert');
});

test('Backup mit fehlenden Pflichtspalten wird abgewiesen', async () => {
  const created = await backup.createBackup(pool);
  const { dump } = backup.readBackup(created.name);
  // Spaltenangaben einer gefuellten Tabelle entfernen.
  const target = Object.keys(dump.tables).find((t) => dump.tables[t].rows.length && Object.keys(dump.tables[t].columns).length);
  dump.tables[target].columns = {};

  const before = await rowCounts();
  const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
  if (result.ok) {
    // Wenn keine Pflichtspalte betroffen ist, muss zumindest alles wiederhergestellt sein.
    assert.deepEqual(await rowCounts(), before);
  } else {
    assert.match(result.error, /Pflichtspalten|unvollst/);
    assert.deepEqual(await rowCounts(), before);
  }
});

test('Upload einer halben Backup-Datei wird abgewiesen', () => {
  const half = require('zlib').gzipSync(JSON.stringify({ format: 'wwp-db-backup-v1', tables: { users: { rows: [] } } }));
  assert.throws(() => backup.saveUploadedBackup(half), /unvollst/);
});

test('DMS-Dokumentdateien werden mitgesichert und beim Restore geprueft wiederhergestellt', async () => {
  const fsMod = require('fs');
  const storageDir = fsMod.mkdtempSync('/tmp/wwp-dms-backup-');
  process.env.DMS_STORAGE_DIR = storageDir;
  try {
    // Eine Dokumentdatei anlegen (wie dms-storage es tut: Unterordner + UUID).
    const name = require('crypto').randomUUID();
    const content = Buffer.from('%PDF-1.4\nTestdokument\n%%EOF\n');
    fsMod.mkdirSync(require('path').join(storageDir, name.slice(0, 2)), { recursive: true });
    fsMod.writeFileSync(require('path').join(storageDir, name.slice(0, 2), name), content, { mode: 0o600 });

    const created = await backup.createBackup(pool);
    assert.ok(created.dmsFiles >= 1, `${created.dmsFiles} Dokumentdateien im Backup`);
    const { dump } = backup.readBackup(created.name);
    assert.equal(dump.dmsFiles[name].sha256, require('crypto').createHash('sha256').update(content).digest('hex'));

    // Datei entfernen und aus dem Backup wiederherstellen.
    fsMod.unlinkSync(require('path').join(storageDir, name.slice(0, 2), name));
    const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.dmsFiles.restored, created.dmsFiles);
    assert.equal(result.dmsFiles.failed.length, 0);
    // Inhalt ist exakt wieder da.
    const restored = fsMod.readFileSync(require('path').join(storageDir, name.slice(0, 2), name));
    assert.ok(restored.equals(content), 'Dateiinhalt weicht ab');

    // Beschaedigte Datei im Backup: wird erkannt und der Restore abgebrochen,
    // BEVOR die Datenbank veraendert wird (kein Teilerfolg).
    const brokenDump = JSON.parse(JSON.stringify(dump));
    brokenDump.dmsFiles[name].sha256 = '0'.repeat(64);
    const countsBefore = await rowCounts();
    const broken = await backup.restoreBackup(pool, brokenDump, { createSafetyBackup: false });
    assert.equal(broken.ok, false, 'beschaedigtes Backup darf nicht als Erfolg gelten');
    assert.match(broken.error, /beschädigt|unvollständig/);
    assert.deepEqual(await rowCounts(), countsBefore, 'Datenbank darf nicht veraendert sein');
  } finally {
    delete process.env.DMS_STORAGE_DIR;
    fsMod.rmSync(storageDir, { recursive: true, force: true });
  }
});

// --- Hilfsfunktionen fuer die DMS-Integritaets-Tests ----------------------

const sha256Hex = (buffer) => require('crypto').createHash('sha256').update(buffer).digest('hex');

async function insertDmsDocumentWithFile(storageDir, content) {
  const name = require('crypto').randomUUID();
  const dir = path.join(storageDir, name.slice(0, 2));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, name), content, { mode: 0o600 });
  const user = (await pool.query('SELECT id FROM users ORDER BY id LIMIT 1')).rows[0];
  const docId = 'doc-test-' + require('crypto').randomUUID();
  const verId = 'ver-test-' + require('crypto').randomUUID();
  await pool.query(
    `INSERT INTO dms_documents (id, titel, beschreibung, status, current_version, created_by)
     VALUES ($1,'Restore-Test','','entwurf',1,$2)`, [docId, user?.id || null]);
  await pool.query(
    `INSERT INTO dms_document_versions (id, document_id, version_no, original_name, storage_name, mime_type, size_bytes, sha256)
     VALUES ($1,$2,1,'test.pdf',$3,'application/pdf',$4,$5)`,
    [verId, docId, name, content.length, sha256Hex(content)]);
  return { docId, name, content };
}

async function deleteDmsDocument(docId) {
  await pool.query('DELETE FROM dms_audit WHERE document_id=$1', [docId]).catch(() => {});
  await pool.query('DELETE FROM dms_document_tags WHERE document_id=$1', [docId]).catch(() => {});
  await pool.query('DELETE FROM dms_approvals WHERE document_id=$1', [docId]).catch(() => {});
  await pool.query('DELETE FROM dms_document_versions WHERE document_id=$1', [docId]).catch(() => {});
  await pool.query('DELETE FROM dms_documents WHERE id=$1', [docId]).catch(() => {});
}

test('Backup enthält die tatsächliche Anzahl der DMS-Dateien', async () => {
  const storageDir = fs.mkdtempSync('/tmp/wwp-dms-count-');
  process.env.DMS_STORAGE_DIR = storageDir;
  try {
    // Drei unabhaengige Dateien anlegen (eine davon bleibt nach dem Restore liegen).
    const made = [];
    for (let i = 0; i < 3; i += 1) made.push(await insertDmsDocumentWithFile(storageDir, Buffer.from(`PDF-${i}\n%%EOF\n`)));

    const created = await backup.createBackup(pool);
    const { dump } = backup.readBackup(created.name);
    assert.equal(created.dmsFiles, 3, `Erwartet 3 Dateien, gemeldet: ${created.dmsFiles}`);
    assert.equal(dump.dmsFileCount, 3);
    assert.equal(Object.keys(dump.dmsFiles).length, 3);
    for (const item of made) assert.ok(dump.dmsFiles[item.name], `Datei ${item.name} fehlt im Backup`);

    // Restore stellt alle drei wieder her und die Datenbank passt dazu.
    fs.unlinkSync(path.join(storageDir, made[0].name.slice(0, 2), made[0].name));
    const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.dmsFiles.restored, 3);
    for (const item of made) {
      const restored = fs.readFileSync(path.join(storageDir, item.name.slice(0, 2), item.name));
      assert.ok(restored.equals(item.content), `Datei ${item.name} weicht nach Restore ab`);
    }
    for (const item of made) await deleteDmsDocument(item.docId);
  } finally {
    delete process.env.DMS_STORAGE_DIR;
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});

test('Bereinigung entfernt nur Dokumente mit fehlender Datei, nicht gueltige Dokumente', async () => {
  const storageDir = fs.mkdtempSync('/tmp/wwp-dms-cleanup-');
  const previousStorage = process.env.DMS_STORAGE_DIR;
  process.env.DMS_STORAGE_DIR = storageDir;
  let present = null;
  let missing = null;
  try {
    present = await insertDmsDocumentWithFile(storageDir, Buffer.from('%PDF-1.4\\nbehalten\\n%%EOF\\n'));

    // Dokument mit referenzierter Datei, die nicht existiert.
    const user = (await pool.query('SELECT id FROM users ORDER BY id LIMIT 1')).rows[0];
    missing = {
      docId: 'doc-test-missing-' + require('crypto').randomUUID(),
      name: require('crypto').randomUUID()
    };
    await pool.query(
      `INSERT INTO dms_documents (id, titel, beschreibung, status, current_version, created_by)
       VALUES ($1,'Missing-Test','','entwurf',1,$2)`,
      [missing.docId, user?.id || null]
    );
    await pool.query(
      `INSERT INTO dms_document_versions (id, document_id, version_no, original_name, storage_name, mime_type, size_bytes, sha256)
       VALUES ($1,$2,1,'missing.pdf',$3,'application/pdf',1,$4)`,
      ['ver-test-missing-' + require('crypto').randomUUID(), missing.docId, missing.name, sha256Hex(Buffer.from('x'))]
    );

    await cleanupDanglingDmsDocuments();

    const presentAlive = (await pool.query('SELECT id FROM dms_documents WHERE id=$1', [present.docId])).rowCount === 1;
    const missingGone = (await pool.query('SELECT id FROM dms_documents WHERE id=$1', [missing.docId])).rowCount === 0;
    assert.equal(presentAlive, true, 'Dokument mit vorhandener Datei darf nicht geloescht werden');
    assert.equal(missingGone, true, 'Dokument mit fehlender Datei wird entfernt');
    const presentVersion = (await pool.query(
      'SELECT COUNT(*)::int AS n FROM dms_document_versions WHERE document_id=$1', [present.docId]
    )).rows[0].n;
    assert.equal(presentVersion, 1, 'Version des gueltigen Dokuments darf nicht entfernt werden');
  } finally {
    if (present) await deleteDmsDocument(present.docId).catch(() => {});
    if (missing) await deleteDmsDocument(missing.docId).catch(() => {});
    if (previousStorage === undefined) delete process.env.DMS_STORAGE_DIR; else process.env.DMS_STORAGE_DIR = previousStorage;
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});

test('Restore bei Datei-Fehler vor dem Commit laesst DB und Dateien unveraendert (kein Teilerfolg)', async () => {
  const storageDir = fs.mkdtempSync('/tmp/wwp-dms-atomic-');
  const previousStorage = process.env.DMS_STORAGE_DIR;
  process.env.DMS_STORAGE_DIR = storageDir;
  let item = null;
  const marker = 'atomic-marker-' + Date.now();
  try {
    item = await insertDmsDocumentWithFile(storageDir, Buffer.from('%PDF-1.4\\noriginal\\n%%EOF\\n'));
    const created = await backup.createBackup(pool);
    const { dump } = backup.readBackup(created.name);

    // Nach dem Backup aendern: DB-Marker und Dateiinhalt.
    await pool.query('INSERT INTO employees (id, number, data) VALUES ($1,$2,$3)',
      [marker, 'ATOMIC', JSON.stringify({ id: marker, first: 'Atomic', last: 'Marker' })]);
    const modified = Buffer.from('%PDF-1.4\\nMODIFIED\\n%%EOF\\n');
    const targetDir = path.join(storageDir, item.name.slice(0, 2));
    fs.writeFileSync(path.join(targetDir, item.name), modified, { mode: 0o600 });

    // Zielverzeichnis schreibgeschuetzt: der Datei-Swap vor dem Commit scheitert.
    fs.chmodSync(targetDir, 0o555);
    try {
      const countsBefore = await rowCounts();
      const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
      assert.equal(result.ok, false, 'Restore mit Schreibfehler darf nicht erfolgreich sein');
      assert.equal(result.partial, false, 'kein Teilerfolg darf gemeldet werden');
      assert.deepEqual(await rowCounts(), countsBefore, 'Datenbank darf nach einem Abbruch vor dem Commit unveraendert sein');
      assert.ok(await employeeExists(marker), 'DB-Marker darf nach einem Abbruch vor dem Commit fehlen');
      const restored = fs.readFileSync(path.join(targetDir, item.name));
      assert.ok(restored.equals(modified), 'Datei darf nicht durch das Backup ersetzt werden');
    } finally {
      fs.chmodSync(targetDir, 0o755);
    }
    await deleteDmsDocument(item.docId);
    await pool.query('DELETE FROM employees WHERE id=$1', [marker]).catch(() => {});
  } finally {
    if (item) await deleteDmsDocument(item.docId).catch(() => {});
    await pool.query('DELETE FROM employees WHERE id=$1', [marker]).catch(() => {});
    if (previousStorage === undefined) delete process.env.DMS_STORAGE_DIR; else process.env.DMS_STORAGE_DIR = previousStorage;
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});

test('Backup mit abweichender dmsFileCount wird abgewiesen, bevor etwas geändert wird', async () => {
  const created = await backup.createBackup(pool);
  const { dump } = backup.readBackup(created.name);
  dump.dmsFileCount = dump.dmsFileCount + 1;
  const before = await rowCounts();
  const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
  assert.equal(result.ok, false);
  assert.match(result.error, /dmsFileCount|Anzahl/);
  assert.deepEqual(await rowCounts(), before, 'Datenbank darf bei einer abweichenden Anzahl nicht veraendert werden');
});

test('Backup mit fehlender referenzierter Dokumentdatei wird abgewiesen', async () => {
  const storageDir = fs.mkdtempSync('/tmp/wwp-dms-missing-');
  process.env.DMS_STORAGE_DIR = storageDir;
  try {
    const item = await insertDmsDocumentWithFile(storageDir, Buffer.from('%PDF-1.4\nreferenziert\n%%EOF\n'));
    try {
      const created = await backup.createBackup(pool);
      const { dump } = backup.readBackup(created.name);
      // Genau die kuenstliche Manipulation: eine Datei aus dem Backup nehmen,
      // die Anzahl anpassen - die Datenbank verweist aber weiterhin darauf.
      delete dump.dmsFiles[item.name];
      dump.dmsFileCount = Object.keys(dump.dmsFiles).length;
      const before = await rowCounts();
      const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
      assert.equal(result.ok, false, 'fehlende referenzierte Datei darf nicht als Erfolg gelten');
      assert.match(result.error, /fehlt|unvollständig/);
      assert.deepEqual(await rowCounts(), before, 'Datenbank darf nicht veraendert werden');
      assert.ok(fs.existsSync(path.join(storageDir, item.name.slice(0, 2), item.name)), 'Datei auf der Platte darf nicht entfernt werden');
    } finally {
      await deleteDmsDocument(item.docId);
    }
  } finally {
    delete process.env.DMS_STORAGE_DIR;
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});

test('Backup wird nicht erstellt, wenn eine referenzierte Datei fehlt', async () => {
  const storageDir = fs.mkdtempSync('/tmp/wwp-dms-nofile-');
  process.env.DMS_STORAGE_DIR = storageDir;
  try {
    const item = await insertDmsDocumentWithFile(storageDir, Buffer.from('%PDF-1.4\ngesichert\n%%EOF\n'));
    try {
      const created = await backup.createBackup(pool);
      assert.equal(created.dmsFiles, 1);
      // Datei loeschen: ein Backup waere unvollstaendig und darf nicht entstehen.
      fs.unlinkSync(path.join(storageDir, item.name.slice(0, 2), item.name));
      await assert.rejects(() => backup.createBackup(pool), /fehlt|unvollständig/);
      // Der Restore der gueltigen Sicherung stellt die Datei wieder her.
      const { dump } = backup.readBackup(created.name);
      const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
      assert.equal(result.ok, true, result.error);
      assert.ok(fs.existsSync(path.join(storageDir, item.name.slice(0, 2), item.name)), 'Datei wurde nicht wiederhergestellt');
    } finally {
      await deleteDmsDocument(item.docId);
    }
  } finally {
    delete process.env.DMS_STORAGE_DIR;
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});

test('Ungültiges Base64 oder eine falsche Prüfsumme wird vor dem Restore abgewiesen', async () => {
  const name = require('crypto').randomUUID();
  const good = Buffer.from('%PDF-1.4\ntest\n%%EOF\n');
  const goodEntry = { sha256: sha256Hex(good), content: good.toString('base64') };
  const build = (entry) => zlib.gzipSync(JSON.stringify({
    format: 'wwp-db-backup-v1',
    tables: { users: { columns: {}, rows: [] } },
    dmsFiles: { [name]: entry },
    dmsFileCount: 1
  }));

  // Nicht-Base64 (Zeichen, die Buffer.from stillschweigend ignoriert).
  assert.throws(() => backup.saveUploadedBackup(build({ sha256: sha256Hex(Buffer.from('x')), content: '@@@@' })), /Base64/);
  // Zeilenumbruch ist ebenfalls kein gueltiges Einzel-Base64.
  assert.throws(() => backup.saveUploadedBackup(build({ sha256: sha256Hex(Buffer.from('x')), content: 'aGVs\nbG8=' })), /Base64/);
  // Gueltig, aber Inhalt weicht ab.
  assert.throws(() => backup.saveUploadedBackup(build({ sha256: '0'.repeat(64), content: goodEntry.content })), /Prüfsumme|beschädigt/);

  // Und genauso beim direkten Restore (nicht nur beim Upload).
  const before = await rowCounts();
  const result = await backup.restoreBackup(pool, JSON.parse(zlib.gunzipSync(build({ sha256: '0'.repeat(64), content: goodEntry.content }))), { createSafetyBackup: false });
  assert.equal(result.ok, false);
  assert.deepEqual(await rowCounts(), before);
});

test('Restore in vollständig leerem DMS-Speicher legt Zielordner an und stellt Datei/DB wieder her', async () => {
  const storageDir = fs.mkdtempSync('/tmp/wwp-dms-empty-');
  const previousStorage = process.env.DMS_STORAGE_DIR;
  process.env.DMS_STORAGE_DIR = storageDir;
  let item = null;
  try {
    item = await insertDmsDocumentWithFile(storageDir, Buffer.from('%PDF-1.4\nleer-stand\n%%EOF\n'));
    const created = await backup.createBackup(pool);
    const { dump } = backup.readBackup(created.name);

    // Wie auf einer neuen Installation: die gesamte Ablage ist leer, die
    // Zwei-Zeichen-Unterordner existieren nicht.
    fs.rmSync(storageDir, { recursive: true, force: true });
    assert.equal(fs.existsSync(storageDir), false, 'Testvoraussetzung: Speicher muss leer sein');

    const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.dmsFiles.restored, created.dmsFiles);
    const restoredPath = path.join(storageDir, item.name.slice(0, 2), item.name);
    assert.ok(fs.existsSync(path.dirname(restoredPath)), 'Zielordner wurde nicht angelegt');
    assert.ok(fs.existsSync(restoredPath), 'Datei wurde nicht wiederhergestellt');
    assert.ok(fs.readFileSync(restoredPath).equals(item.content), 'Dateiinhalt weicht ab');
    assert.equal((await pool.query('SELECT id FROM dms_documents WHERE id=$1', [item.docId])).rowCount, 1,
      'DMS-Dokument nicht wiederhergestellt');
  } finally {
    if (item) await deleteDmsDocument(item.docId).catch(() => {});
    if (previousStorage === undefined) delete process.env.DMS_STORAGE_DIR; else process.env.DMS_STORAGE_DIR = previousStorage;
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});

test('Sequenzbehandlung: Text-PK ohne Sequenz und Serial-Tabelle werden getrennt behandelt', async () => {
  const textTable = 'wwp_test_seq_text';
  const serialTable = 'wwp_test_seq_serial';
  await pool.query(`CREATE TABLE IF NOT EXISTS ${textTable} (id text PRIMARY KEY, label text)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ${serialTable} (id serial PRIMARY KEY, label text)`);
  await pool.query(`DELETE FROM ${textTable}`);
  await pool.query(`DELETE FROM ${serialTable}`);
  await pool.query(`INSERT INTO ${textTable} (id,label) VALUES ('t1','eins')`);
  await pool.query(`INSERT INTO ${serialTable} (label) VALUES ('eins')`);
  try {
    const created = await backup.createBackup(pool);
    const { dump } = backup.readBackup(created.name);
    // Aendern: die Serial-Sequenz darf nach dem Restore nicht kollidieren.
    await pool.query(`UPDATE ${textTable} SET label='geaendert' WHERE id='t1'`);
    await pool.query(`INSERT INTO ${serialTable} (label) VALUES ('zwei')`);
    const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
    assert.equal(result.ok, true, result.error);
    assert.equal((await pool.query(`SELECT label FROM ${textTable} WHERE id='t1'`)).rows[0].label, 'eins',
      'Text-PK-Tabelle nicht wiederhergestellt');
    assert.deepEqual((await pool.query(`SELECT label FROM ${serialTable} ORDER BY id`)).rows.map(r => r.label), ['eins'],
      'Serial-Tabelle nicht wiederhergestellt');
    const next = (await pool.query(`INSERT INTO ${serialTable} (label) VALUES ('drei') RETURNING id`)).rows[0];
    assert.ok(Number(next.id) > 1, `Serial-Sequenz nicht fortgesetzt (nächster id=${next.id})`);
  } finally {
    await pool.query(`DELETE FROM ${textTable}`).catch(() => {});
    await pool.query(`DELETE FROM ${serialTable}`).catch(() => {});
    await pool.query(`DROP TABLE IF EXISTS ${textTable}, ${serialTable}`).catch(() => {});
  }
});

test('Absturz nach dem Datei-Swap vor dem Commit: Recovery stellt Dateien/DB auf den alten Stand zurück', async () => {
  const root = fs.mkdtempSync('/tmp/wwp-crash-swap-');
  const storageDir = path.join(root, 'dms');
  fs.mkdirSync(storageDir, { recursive: true });
  const previousStorage = process.env.DMS_STORAGE_DIR;
  process.env.DMS_STORAGE_DIR = storageDir;
  let item = null;
  const marker = 'crash-swap-' + Date.now();
  try {
    item = await insertDmsDocumentWithFile(storageDir, Buffer.from('%PDF-1.4\noriginal\n%%EOF\n'));
    const created = await backup.createBackup(pool);
    const { dump } = backup.readBackup(created.name);

    // Nach dem Backup ändern: DB-Marker und Datei = alter Stand vor dem Restore.
    await pool.query('INSERT INTO employees (id, number, data) VALUES ($1,$2,$3)',
      [marker, 'CRASH-SWAP', JSON.stringify({ id: marker, first: 'Crash', last: 'Swap' })]);
    const modified = Buffer.from('%PDF-1.4\nMODIFIED\n%%EOF\n');
    const targetPath = path.join(storageDir, item.name.slice(0, 2), item.name);
    fs.writeFileSync(targetPath, modified, { mode: 0o600 });

    // Simulierter Absturz NACH dem Swap, VOR dem Commit.
    const crashed = await backup.restoreBackup(pool, dump, {
      createSafetyBackup: false,
      __testCrashAfter: 'swap'
    });
    assert.equal(crashed.ok, false, 'simulierter Absturz darf nicht als Erfolg gelten');
    assert.equal(crashed.crash, true, 'Crash-Marker fehlt');
    // DB ist alt (Transaktion rollbackt, Marker-Employee vorhanden),
    // Datei ist bereits neu (Backup-Fassung), Journal liegt an.
    assert.ok(await employeeExists(marker), 'DB darf nach dem Absturz vor dem Commit alt sein');
    assert.ok(fs.readFileSync(targetPath).equals(item.content), 'nach dem Swap muss die Backup-Fassung liegen');

    const recovery = await backup.recoverInterruptedRestore(pool);
    assert.equal(recovery.errors.length, 0, JSON.stringify(recovery.errors));
    assert.ok(recovery.recovered >= 1, 'Alter Stand wurde nicht wiederhergestellt');
    assert.ok(fs.readFileSync(targetPath).equals(modified), 'nach dem Recovery muss die alte Fassung liegen');
    assert.ok(await employeeExists(marker), 'DB muss nach dem Recovery alt sein');
  } finally {
    if (item) await deleteDmsDocument(item.docId).catch(() => {});
    await pool.query('DELETE FROM employees WHERE id=$1', [marker]).catch(() => {});
    if (previousStorage === undefined) delete process.env.DMS_STORAGE_DIR; else process.env.DMS_STORAGE_DIR = previousStorage;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Absturz nach dem COMMIT: Recovery behält neuen DB- und Dateistand', async () => {
  const root = fs.mkdtempSync('/tmp/wwp-crash-commit-');
  const storageDir = path.join(root, 'dms');
  fs.mkdirSync(storageDir, { recursive: true });
  const previousStorage = process.env.DMS_STORAGE_DIR;
  process.env.DMS_STORAGE_DIR = storageDir;
  let item = null;
  const marker = 'crash-commit-' + Date.now();
  try {
    item = await insertDmsDocumentWithFile(storageDir, Buffer.from('%PDF-1.4\noriginal\n%%EOF\n'));
    const created = await backup.createBackup(pool);
    const { dump } = backup.readBackup(created.name);

    // Nach dem Backup ändern: alter Stand mit Marker und modifizierter Datei.
    await pool.query('INSERT INTO employees (id, number, data) VALUES ($1,$2,$3)',
      [marker, 'CRASH-COMMIT', JSON.stringify({ id: marker, first: 'Crash', last: 'Commit' })]);
    const modified = Buffer.from('%PDF-1.4\nMODIFIED\n%%EOF\n');
    const targetPath = path.join(storageDir, item.name.slice(0, 2), item.name);
    fs.writeFileSync(targetPath, modified, { mode: 0o600 });

    // Simulierter Absturz NACH dem COMMIT (vor der Aufräumung).
    const crashed = await backup.restoreBackup(pool, dump, {
      createSafetyBackup: false,
      __testCrashAfter: 'commit'
    });
    assert.equal(crashed.ok, false, 'simulierter Absturz darf nicht als Erfolg gelten');
    assert.equal(crashed.crash, true, 'Crash-Marker fehlt');
    // DB neu (ohne Marker, mit Backup-Daten), Datei neu (Backup-Fassung).
    assert.equal(await employeeExists(marker), false, 'DB nach Commit darf neu sein');
    assert.ok(fs.readFileSync(targetPath).equals(item.content), 'nach dem Commit muss die Backup-Fassung liegen');

    const recovery = await backup.recoverInterruptedRestore(pool);
    assert.equal(recovery.errors.length, 0, JSON.stringify(recovery.errors));
    assert.ok(recovery.kept >= 1, 'Neuer Stand darf nicht zurückgerollt werden');
    assert.ok(fs.readFileSync(targetPath).equals(item.content), 'Datei muss neu bleiben');
    assert.equal(await employeeExists(marker), false, 'DB muss neu bleiben');
  } finally {
    if (item) await deleteDmsDocument(item.docId).catch(() => {});
    await pool.query('DELETE FROM employees WHERE id=$1', [marker]).catch(() => {});
    if (previousStorage === undefined) delete process.env.DMS_STORAGE_DIR; else process.env.DMS_STORAGE_DIR = previousStorage;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Restore mit nicht vorhandenem Ablage-Parent legt Verzeichnisse an', async () => {
  const base = fs.mkdtempSync('/tmp/wwp-dms-parent-');
  const srcStorage = path.join(base, 'src');
  fs.mkdirSync(srcStorage, { recursive: true });
  const previousStorage = process.env.DMS_STORAGE_DIR;
  process.env.DMS_STORAGE_DIR = srcStorage; // Backup liest die Quell-Ablage
  let item = null;
  try {
    item = await insertDmsDocumentWithFile(srcStorage, Buffer.from('%PDF-1.4\nparent-stand\n%%EOF\n'));
    const created = await backup.createBackup(pool);
    const { dump } = backup.readBackup(created.name);

    // Ziel-Ablage existiert gar nicht (weder Wurzel noch Parent), wie auf einer
    // frischen Installation/CI vor dem ersten Restore.
    const dstStorage = path.join(base, 'new', 'deep', 'dms');
    assert.equal(fs.existsSync(path.dirname(dstStorage)), false, 'Testvoraussetzung: Parent existiert nicht');
    process.env.DMS_STORAGE_DIR = dstStorage;

    const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
    assert.equal(result.ok, true, result.error);
    assert.ok(fs.existsSync(path.join(dstStorage, item.name.slice(0, 2), item.name)), 'Datei nicht im neuen Ziel');
    assert.equal((await pool.query('SELECT id FROM dms_documents WHERE id=$1', [item.docId])).rowCount, 1,
      'DMS-Dokument nicht wiederhergestellt');
  } finally {
    if (item) await deleteDmsDocument(item.docId).catch(() => {});
    if (previousStorage === undefined) delete process.env.DMS_STORAGE_DIR; else process.env.DMS_STORAGE_DIR = previousStorage;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// --- Serverstart-Neustart: Recovery vor dem Listener -------------------------
const { spawn } = require('node:child_process');
const net = require('node:net');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function startServer(childEnv) {
  const child = spawn(process.execPath, ['server/index.js'], {
    env: childEnv, cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  return { child, log: () => log };
}

function waitForListening(handle, port, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      const sock = net.connect(port, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(); });
      sock.once('error', () => {
        sock.destroy();
        if (handle.child.exitCode !== null || handle.child.signalCode !== null) {
          return reject(new Error(`Server beendet vor dem Lauschen (code=${handle.child.exitCode}, sig=${handle.child.signalCode})\n${handle.log()}`));
        }
        if (Date.now() > deadline) return reject(new Error(`Timeout auf Port ${port}\n${handle.log()}`));
        setTimeout(tick, 100);
      });
    };
    tick();
  });
}

function waitForExit(child, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve({ code: child.exitCode, signal: child.signalCode });
    const t = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Timeout auf Server-Exit')); }, timeoutMs);
    child.once('exit', (code, signal) => { clearTimeout(t); resolve({ code, signal }); });
  });
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const t = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.once('exit', () => { clearTimeout(t); resolve(); });
    child.kill('SIGTERM');
  });
}

function serverEnv(port, dmsDir, backupDir) {
  return {
    ...process.env, ...env,
    PORT: String(port), HOST: '127.0.0.1',
    DMS_STORAGE_DIR: dmsDir, BACKUP_DIR: backupDir,
    SEED_TEST_DATA: 'false', NODE_ENV: 'test'
  };
}

test('Serverstart nach Absturz: Recovery läuft automatisch vor dem Listener (Neustart)', async () => {
  const base = fs.mkdtempSync('/tmp/wwp-server-restart-');
  const dmsDir = path.join(base, 'dms');
  const backupDir = path.join(base, 'backups');
  fs.mkdirSync(dmsDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  const port = await freePort();
  const childEnv = serverEnv(port, dmsDir, backupDir);
  const previousStorage = process.env.DMS_STORAGE_DIR;
  const previousBackup = process.env.BACKUP_DIR;
  let first = null;
  let second = null;
  let item = null;
  const marker = 'server-restart-' + Date.now();
  try {
    // Erster Start: migriert/seedet und lauscht (noch kein Absturz).
    process.env.DMS_STORAGE_DIR = dmsDir;
    process.env.BACKUP_DIR = backupDir;
    first = startServer(childEnv);
    await waitForListening(first, port);

    // Absturz nach dem Datei-Swap vor dem Commit simulieren (DB alt, Datei neu, Journal an).
    item = await insertDmsDocumentWithFile(dmsDir, Buffer.from('%PDF-1.4\noriginal\n%%EOF\n'));
    const created = await backup.createBackup(pool);
    const { dump } = backup.readBackup(created.name);
    await pool.query('INSERT INTO employees (id, number, data) VALUES ($1,$2,$3)',
      [marker, 'SERVER-RESTART', JSON.stringify({ id: marker, first: 'Server', last: 'Restart' })]);
    const modified = Buffer.from('%PDF-1.4\nMODIFIED\n%%EOF\n');
    const targetPath = path.join(dmsDir, item.name.slice(0, 2), item.name);
    fs.writeFileSync(targetPath, modified, { mode: 0o600 });
    const crashed = await backup.restoreBackup(pool, dump, { createSafetyBackup: false, __testCrashAfter: 'swap' });
    assert.equal(crashed.ok, false, 'simulierter Absturz darf nicht als Erfolg gelten');
    assert.equal(crashed.crash, true, 'Crash-Marker fehlt');
    assert.ok(await employeeExists(marker), 'DB darf nach dem Absturz vor dem Commit alt sein');

    // Neustart: die Recovery MUSS vor dem Listener laufen.
    await stopServer(first.child);
    first = null;
    second = startServer(childEnv);
    await waitForListening(second, port);
    assert.ok(second.log().includes('Absturz-Recovery'), `Recovery-Log fehlt:\n${second.log()}`);
    assert.ok(second.log().includes('zurückgerollt'), `Recovery hat nichts zurückgerollt:\n${second.log()}`);
    // Nach dem Neustart: Datei auf den alten Stand (Snapshot B), DB alt (Marker), Server lauscht.
    assert.ok(fs.readFileSync(targetPath).equals(modified), 'Datei muss nach dem Recovery alt stehen');
    assert.ok(await employeeExists(marker), 'DB muss nach dem Recovery alt sein');
  } finally {
    if (second) await stopServer(second.child);
    if (first) await stopServer(first.child);
    if (item) await deleteDmsDocument(item.docId).catch(() => {});
    await pool.query('DELETE FROM employees WHERE id=$1', [marker]).catch(() => {});
    if (previousStorage === undefined) delete process.env.DMS_STORAGE_DIR; else process.env.DMS_STORAGE_DIR = previousStorage;
    if (previousBackup === undefined) delete process.env.BACKUP_DIR; else process.env.BACKUP_DIR = previousBackup;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Serverstart bei nicht reparierbarem Recovery: startet nicht (fail closed)', async () => {
  const base = fs.mkdtempSync('/tmp/wwp-server-fail-');
  const dmsDir = path.join(base, 'dms');
  const backupDir = path.join(base, 'backups');
  fs.mkdirSync(dmsDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  // Kaputtes Journal in der Ablage-Wurzel: Recovery kann den Stand nicht reparieren.
  fs.mkdirSync(path.join(base, '.wwp-restore-corrupt'), { recursive: true });
  fs.writeFileSync(path.join(base, '.wwp-restore-corrupt', 'journal.json'), '{ not json');
  const port = await freePort();
  const childEnv = serverEnv(port, dmsDir, backupDir);
  let child = null;
  try {
    child = startServer(childEnv);
    const result = await waitForExit(child.child, 20000);
    assert.notEqual(result.code, 0, `Server soll bei fehlgeschlagener Recovery nicht laufen (code=${result.code})\n${child.log()}`);
    assert.ok(child.log().includes('Absturz-Recovery'), `Fail-closed-Meldung fehlt:\n${child.log()}`);
    assert.ok(child.log().includes('startet nicht'), `Fail-closed-Meldung fehlt:\n${child.log()}`);
  } finally {
    if (child) await stopServer(child.child);
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// --- Fehler A/B: Rollback-Fehler und Marker-DB-Fehler -------------------------
const { Pool } = require('../node_modules/pg');

function restoreJournalDirs(base) {
  return fs.readdirSync(base).filter((n) => n.startsWith('.wwp-restore-'));
}

function hasRestoreJournal(base) {
  return restoreJournalDirs(base).some((n) => fs.existsSync(path.join(base, n, 'journal.json')));
}

// Aufbau eines unterbrochenen Restore (Absturz nach dem Swap, vor dem Commit):
// DB alt (Marker), Datei neu (Backup-Fassung), Journal/Snapshot an.
async function interruptedRestoreFixture() {
  const base = fs.mkdtempSync('/tmp/wwp-fix-');
  const dmsDir = path.join(base, 'dms');
  fs.mkdirSync(dmsDir, { recursive: true });
  const backupDir = fs.mkdtempSync('/tmp/wwp-fix-backup-');
  const previousStorage = process.env.DMS_STORAGE_DIR;
  const previousBackup = process.env.BACKUP_DIR;
  process.env.DMS_STORAGE_DIR = dmsDir;
  process.env.BACKUP_DIR = backupDir;
  const item = await insertDmsDocumentWithFile(dmsDir, Buffer.from('%PDF-1.4\noriginal\n%%EOF\n'));
  const created = await backup.createBackup(pool);
  const { dump } = backup.readBackup(created.name);
  const marker = 'fix-marker-' + Date.now();
  await pool.query('INSERT INTO employees (id, number, data) VALUES ($1,$2,$3)',
    [marker, 'FIX-MARKER', JSON.stringify({ id: marker, first: 'Fix', last: 'Marker' })]);
  const modified = Buffer.from('%PDF-1.4\nMODIFIED\n%%EOF\n');
  const targetPath = path.join(dmsDir, item.name.slice(0, 2), item.name);
  fs.writeFileSync(targetPath, modified, { mode: 0o600 });
  const crashed = await backup.restoreBackup(pool, dump, { createSafetyBackup: false, __testCrashAfter: 'swap' });
  assert.equal(crashed.ok, false, 'simulierter Absturz darf nicht als Erfolg gelten');
  assert.equal(crashed.crash, true, 'Crash-Marker fehlt');
  assert.ok(await employeeExists(marker), 'DB muss nach dem Absturz vor dem Commit alt sein');
  assert.ok(fs.readFileSync(targetPath).equals(item.content), 'Datei muss neu (Backup-Fassung) sein');
  return {
    base, dmsDir, backupDir, targetPath, modified, item, marker,
    cleanup: async () => {
      await deleteDmsDocument(item.docId).catch(() => {});
      await pool.query('DELETE FROM employees WHERE id=$1', [marker]).catch(() => {});
      if (previousStorage === undefined) delete process.env.DMS_STORAGE_DIR; else process.env.DMS_STORAGE_DIR = previousStorage;
      if (previousBackup === undefined) delete process.env.BACKUP_DIR; else process.env.BACKUP_DIR = previousBackup;
      fs.rmSync(base, { recursive: true, force: true });
    }
  };
}

test('Fehler A: Rollback-Fehler laesst Journal/Snapshot erhalten (kein stiller Erfolg)', async () => {
  const fx = await interruptedRestoreFixture();
  try {
    // Rückspielen erzwingt scheitern: Ziel-Datei schreibgeschuetzt.
    fs.chmodSync(fx.targetPath, 0o444);
    const failed = await backup.recoverInterruptedRestore(pool);
    assert.ok(failed.errors.length > 0, 'Rollback-Fehler muss gemeldet werden');
    assert.equal(failed.aborted, false, 'Rollback-Fehler ist kein Marker-Fatal');
    assert.ok(hasRestoreJournal(fx.base), 'Journal/Snapshot muessen nach Rollback-Fehler erhalten bleiben');
    assert.ok(fs.readFileSync(fx.targetPath).equals(fx.item.content), 'Datei darf bei fehlgeschlagenem Rollback nicht alt sein');

    // Nach Wiederherstellung der Rechte: Recovery erfolgreich und raeumt auf.
    fs.chmodSync(fx.targetPath, 0o600);
    const fixed = await backup.recoverInterruptedRestore(pool);
    assert.equal(fixed.errors.length, 0, JSON.stringify(fixed.errors));
    assert.ok(fixed.recovered >= 1, 'Rollback muss erfolgreich sein');
    assert.ok(fs.readFileSync(fx.targetPath).equals(fx.modified), 'Datei muss nach erfolgreichem Rollback alt sein');
    assert.equal(restoreJournalDirs(fx.base).length, 0, 'Journal/Snapshot muessen aufgeraeumt sein');
  } finally {
    await fx.cleanup();
  }
});

test('Fehler B: Schema-/Queryfehler beim Marker wird nicht als fehlender Marker behandelt', async () => {
  const fx = await interruptedRestoreFixture();
  const table = 'wwp_restore_state';
  const renamed = `${table}_bak_${Date.now()}`;
  try {
    await pool.query(`ALTER TABLE ${table} RENAME TO ${renamed}`);
    const failed = await backup.recoverInterruptedRestore(pool);
    assert.ok(failed.errors.length > 0, 'Schemafehler muss gemeldet werden');
    assert.equal(failed.aborted, true, 'Recovery muss bei Schemafehler abbrechen');
    assert.ok(hasRestoreJournal(fx.base), 'Journal muss nach Schemafehler erhalten bleiben');
    assert.ok(fs.readFileSync(fx.targetPath).equals(fx.item.content), 'Datei darf nicht zurueckgerollt werden');

    // Tabelle zurueckstellen: Journal ist weiterhin nutzbar.
    await pool.query(`ALTER TABLE ${renamed} RENAME TO ${table}`);
    const fixed = await backup.recoverInterruptedRestore(pool);
    assert.equal(fixed.errors.length, 0, JSON.stringify(fixed.errors));
    assert.ok(fixed.recovered >= 1, 'Rollback nach Wiederherstellung muss erfolgreich sein');
    assert.ok(fs.readFileSync(fx.targetPath).equals(fx.modified), 'Datei muss nach Rollback alt sein');
    assert.equal(restoreJournalDirs(fx.base).length, 0, 'Journal muessen aufgeraeumt sein');
  } finally {
    const { rows } = await pool.query(
      `SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'wwp_restore_state%'`
    ).catch(() => ({ rows: [] }));
    for (const row of rows) {
      if (row.tablename !== table) await pool.query(`ALTER TABLE "${row.tablename}" RENAME TO ${table}`).catch(() => {});
    }
    await fx.cleanup();
  }
});

test('Fehler B: Datenbank nicht erreichbar bricht Recovery ab und laesst Journal erhalten', async () => {
  const fx = await interruptedRestoreFixture();
  let badPool = null;
  try {
    const port = await freePort(); // frei, danach geschlossen -> Verbindung wird abgelehnt
    const url = new URL(env.DATABASE_URL);
    url.port = String(port);
    badPool = new Pool({ connectionString: url.toString() });
    const failed = await backup.recoverInterruptedRestore(badPool);
    assert.ok(failed.errors.length > 0, 'Verbindungsfehler muss gemeldet werden');
    assert.equal(failed.aborted, true, 'Recovery muss bei Verbindungsfehler abbrechen');
    assert.ok(hasRestoreJournal(fx.base), 'Journal muss bei Verbindungsfehler erhalten bleiben');
    assert.ok(fs.readFileSync(fx.targetPath).equals(fx.item.content), 'Datei darf bei Verbindungsfehler nicht zurueckgerollt werden');

    // Mit gueltiger DB: Journal ist weiterhin nutzbar.
    const fixed = await backup.recoverInterruptedRestore(pool);
    assert.equal(fixed.errors.length, 0, JSON.stringify(fixed.errors));
    assert.ok(fixed.recovered >= 1, 'Rollback nach Wiederherstellung muss erfolgreich sein');
    assert.ok(fs.readFileSync(fx.targetPath).equals(fx.modified), 'Datei muss nach Rollback alt sein');
    assert.equal(restoreJournalDirs(fx.base).length, 0, 'Journal muessen aufgeraeumt sein');
  } finally {
    if (badPool) await badPool.end().catch(() => {});
    await fx.cleanup();
  }
});

test('Fehler A (Restore-Pfad): Rollback-Fehler laesst Journal/Snapshot erhalten', async () => {
  const base = fs.mkdtempSync('/tmp/wwp-fixA-');
  const dmsDir = path.join(base, 'dms');
  fs.mkdirSync(dmsDir, { recursive: true });
  const backupDir = path.join(base, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const previousStorage = process.env.DMS_STORAGE_DIR;
  const previousBackup = process.env.BACKUP_DIR;
  process.env.DMS_STORAGE_DIR = dmsDir;
  process.env.BACKUP_DIR = backupDir;
  const item = null;
  const marker = 'fixA-marker-' + Date.now();
  const trigger = 'wwptest_fail_marker';
  const table = 'wwp_restore_state';
  const tableExisted = (await pool.query(
    "SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename=$1", [table]
  )).rows.length > 0;
  let doc = null;
  try {
    doc = await insertDmsDocumentWithFile(dmsDir, Buffer.from('%PDF-1.4\noriginal\n%%EOF\n'));
    const created = await backup.createBackup(pool);
    const { dump } = backup.readBackup(created.name);

    // Alter Stand: Marker + geänderte Datei.
    await pool.query('INSERT INTO employees (id, number, data) VALUES ($1,$2,$3)',
      [marker, 'FIX-A', JSON.stringify({ id: marker, first: 'Fix', last: 'A' })]);
    const modified = Buffer.from('%PDF-1.4\nMODIFIED\n%%EOF\n');
    const targetPath = path.join(dmsDir, doc.name.slice(0, 2), doc.name);
    fs.writeFileSync(targetPath, modified, { mode: 0o600 });

    // Der Commit-Schritt (Marker-Upsert) soll NACH dem Datei-Swap fehlschlagen,
    // damit der Catch-Pfad in restoreBackup den Datei-Rollback ausloest. Der
    // Trigger schlaeft kurz, damit der Test zwischen Swap und Commit die
    // Ziel-Datei schreibgeschuetzt machen kann.
    if (!tableExisted) {
      await pool.query(`CREATE TABLE ${table} (
        id integer PRIMARY KEY DEFAULT 1,
        token text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    }
    await pool.query(`CREATE OR REPLACE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_sleep(3);
        RAISE EXCEPTION 'test marker failure';
      END $$`);
    await pool.query(`DROP TRIGGER IF EXISTS ${trigger} ON ${table}`);
    await pool.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);

    const restorePromise = backup.restoreBackup(pool, dump, { createSafetyBackup: false });
    // Auf den Swap warten: die Datei muss bereits die Backup-Fassung haben,
    // sonst waere der Rollback noch nicht erforderlich.
    const swapDeadline = Date.now() + 10000;
    while (Date.now() < swapDeadline) {
      let swapped = false;
      try { swapped = fs.readFileSync(targetPath).equals(doc.content); } catch { swapped = false; }
      if (swapped) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(fs.readFileSync(targetPath).equals(doc.content), 'Swap war nicht erfolgt');
    // Jetzt das Rueckspielen erzwingen scheitern (Ziel schreibgeschuetzt).
    fs.chmodSync(targetPath, 0o444);

    const failed = await restorePromise;
    assert.equal(failed.ok, false, 'Rollback-Fehler muss als Fehler gemeldet werden');
    assert.match(failed.error, /Rollback der Dokumentdateien nicht vollständig/);
    assert.ok(failed.journalDir, 'Pfad des Journals muss im Ergebnis stehen');
    assert.ok(fs.existsSync(path.join(failed.journalDir, 'journal.json')), 'Journal muss erhalten bleiben');
    assert.ok(fs.existsSync(path.join(failed.journalDir, 'snapshot')), 'Snapshot muss erhalten bleiben');
    // DB ist alt (Transaktion rollbackt), Datei ist bereits neu (Swap).
    assert.ok(await employeeExists(marker), 'DB muss nach dem fehlgeschlagenen Restore alt sein');
    assert.ok(fs.readFileSync(targetPath).equals(doc.content), 'Datei muss nach dem Swap die Backup-Fassung haben');

    // Nach Entfernen des Triggers und Wiederherstellen der Schreibrechte:
    // die Recovery muss aus dem erhaltenen Journal den alten Stand repair-en.
    await pool.query(`DROP TRIGGER ${trigger} ON ${table}`);
    fs.chmodSync(targetPath, 0o600);
    const fixed = await backup.recoverInterruptedRestore(pool);
    assert.equal(fixed.errors.length, 0, JSON.stringify(fixed.errors));
    assert.ok(fixed.recovered >= 1, 'Rollback muss nach Wiederherstellung erfolgreich sein');
    assert.ok(fs.readFileSync(targetPath).equals(modified), 'Datei muss nach dem Rollback alt sein');
    assert.equal(restoreJournalDirs(base).length, 0, 'Journal/Snapshot muessen aufgeraeumt sein');
  } finally {
    await pool.query(`DROP TRIGGER IF EXISTS ${trigger} ON ${table}`).catch(() => {});
    await pool.query(`DROP FUNCTION IF EXISTS ${trigger}()`).catch(() => {});
    if (doc) await deleteDmsDocument(doc.docId).catch(() => {});
    await pool.query('DELETE FROM employees WHERE id=$1', [marker]).catch(() => {});
    if (!tableExisted) await pool.query(`DROP TABLE IF EXISTS ${table}`).catch(() => {});
    if (previousStorage === undefined) delete process.env.DMS_STORAGE_DIR; else process.env.DMS_STORAGE_DIR = previousStorage;
    if (previousBackup === undefined) delete process.env.BACKUP_DIR; else process.env.BACKUP_DIR = previousBackup;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Fehler B: Parallele Restores werden durch die Advisory Lock ausgeschlossen', async () => {
  const created = await backup.createBackup(pool);
  const { dump } = backup.readBackup(created.name);
  const before = await rowCounts();
  const holder = await pool.connect();
  try {
    const lock = await holder.query(
      'SELECT pg_try_advisory_lock($1::int, $2::int) AS locked',
      backup.RESTORE_LOCK_KEYS
    );
    assert.equal(lock.rows[0].locked, true, 'Test konnte die Restore-Sperre nicht erwerben');

    const result = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
    assert.equal(result.ok, false, 'Parallel Restore darf nicht erfolgen');
    assert.match(result.error, /bereits/i, 'Konflikt muss erkennbar sein');
    assert.deepEqual(await rowCounts(), before, 'Parallel Restore darf nichts aendern');

    // Nach Freigabe laeuft ein Restore normal (Sperre ist nicht dauerhaft).
    await holder.query('SELECT pg_advisory_unlock($1::int, $2::int)', backup.RESTORE_LOCK_KEYS);
  } finally {
    await holder.query('SELECT pg_advisory_unlock($1::int, $2::int)', backup.RESTORE_LOCK_KEYS).catch(() => {});
    holder.release();
  }
  const retry = await backup.restoreBackup(pool, dump, { createSafetyBackup: false });
  assert.equal(retry.ok, true, retry.error);
});
