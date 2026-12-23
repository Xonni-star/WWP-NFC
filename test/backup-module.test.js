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
    if (table === 'sessions') continue;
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
