// Vollständiges Datenbank-Backup erzeugen und wieder einspielen.
//
// Erzeugen: alle Tabellen des Schemas public werden typgerecht als gzip-JSON
// gesichert (Zeitstempel und date als Text, damit nichts verloren geht - siehe
// scripts/backup-restore-test.js). Die Datei liegt ausserhalb des Web-
// Verzeichnisses (backups/), ist nur fuer den Benutzer lesbar und wird nach
// BACKUP_RETENTION_DAYS Tagen entfernt.
//
// Einspielen: NUR Administrator/Geschaeftsfuehrung, mit Bestaetigung, mit
// automatischem Sicherheitsbackup des aktuellen Stands und in EINER
// Transaktion - scheitert etwas, bleibt die Datenbank unveraendert.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const BACKUP_DIR = process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups');
const RETENTION_DAYS = Number(process.env.BACKUP_RETENTION_DAYS || 7);
const FORMAT = 'wwp-db-backup-v1';

// Tabellen, die beim Einspielen NICHT ueberschrieben werden duerfen: die
// laufende Anmeldung und das Migrationsprotokoll gehoeren zur Installation.
const PRESERVED_TABLES = new Set(['sessions']);

function backupFileName() {
  // Millisekunden mitnehmen: mit Sekundenaufloesung ueberschreiben sich
  // mehrere Backups in derselben Sekunde gegenseitig (z. B. Backup und
  // Sicherheitsbackup in einem Restore).
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `wachtwerk-backup-${stamp}.json.gz`;
}

function cleanupOldBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return;
  const cutoff = Date.now() - RETENTION_DAYS * 24 * 3600 * 1000;
  for (const name of fs.readdirSync(BACKUP_DIR)) {
    if (!/^wachtwerk-backup-.*\.json\.gz$/.test(name)) continue;
    const file = path.join(BACKUP_DIR, name);
    if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
  }
}

async function tableColumns(client, table) {
  return (await client.query(
    `SELECT column_name, data_type FROM information_schema.columns
     WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [table])).rows;
}

// Erzeugt ein Backup und gibt Metadaten zurueck.
// Dateien der DMS-Ablage (ausserhalb des Webroots) - sie gehoeren zum Backup.
function dmsStorageSnapshot() {
  const dir = process.env.DMS_STORAGE_DIR || path.join(process.env.HOME || '/home/xonni', '.local', 'share', 'wachtwerk', 'dms');
  const files = {};
  if (!fs.existsSync(dir)) return { dir, files };
  for (const sub of fs.readdirSync(dir)) {
    const subDir = path.join(dir, sub);
    if (!fs.statSync(subDir).isDirectory()) continue;
    for (const name of fs.readdirSync(subDir)) {
      const buffer = fs.readFileSync(path.join(subDir, name));
      files[name] = { sha256: crypto.createHash('sha256').update(buffer).digest('hex'), content: buffer.toString('base64') };
    }
  }
  return { dir, files };
}

async function createBackup(pool) {
  const client = await pool.connect();
  try {
    // READ ONLY + wiederholbar: alle Tabellen sehen denselben Stand.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const tables = (await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map((r) => r.tablename);
    const dump = { format: FORMAT, createdAt: new Date().toISOString(), tables: {} };
    for (const table of tables) {
      const columns = await tableColumns(client, table);
      // Zeitstempel/date/json als Text: der JS-Treiber wuerde sonst Mikro-
      // sekunden bzw. den Tag verlieren.
      const asText = (c) => c.data_type.includes('timestamp') || ['date', 'json', 'jsonb'].includes(c.data_type);
      const select = columns.map((c) => (asText(c) ? `"${c.column_name}"::text AS "${c.column_name}"` : `"${c.column_name}"`)).join(',');
      const rows = columns.length ? (await client.query(`SELECT ${select} FROM public."${table}"`)).rows : [];
      dump.tables[table] = {
        columns: Object.fromEntries(columns.map((c) => [c.column_name, c.data_type])),
        rows
      };
    }
    await client.query('COMMIT');
    // Dokumentdateien gehoeren zum Backup (Datenbank allein reicht nicht).
    const storageSnapshot = dmsStorageSnapshot();
    dump.dmsFiles = storageSnapshot.files;
    dump.dmsFileCount = Object.keys(storageSnapshot.files).length;
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    cleanupOldBackups();
    const name = backupFileName();
    const body = zlib.gzipSync(JSON.stringify(dump));
    fs.writeFileSync(path.join(BACKUP_DIR, name), body, { mode: 0o600 });
    return {
      name,
      sizeBytes: body.length,
      tables: Object.keys(dump.tables).length,
      rows: Object.values(dump.tables).reduce((sum, t) => sum + t.rows.length, 0),
      dmsFiles: dump.dmsFileCount,
      createdAt: dump.createdAt,
      sha256: crypto.createHash('sha256').update(body).digest('hex')
    };
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

// Stellt Dokumentdateien wieder her. Jede Datei wird gegen ihre Pruefsumme
// geprueft; fehlende oder beschaedigte Dateien werden gemeldet (nie still).
function restoreDmsFiles(files) {
  const dir = path.resolve(process.env.DMS_STORAGE_DIR || path.join(process.env.HOME || '/home/xonni', '.local', 'share', 'wachtwerk', 'dms'));
  let restored = 0;
  const failed = [];
  for (const [name, entry] of Object.entries(files || {})) {
    try {
      // SICHERHEITSGRENZE: Der Name kommt aus der hochgeladenen Datei und
      // bestimmt den Zielpfad. Erlaubt sind ausschliesslich die Namen, die
      // dms-storage selbst erzeugt (UUID oder UUID.bin, optional .tmp-...).
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9-]+)?$/.test(name)) {
        throw new Error('Ungueltiger Dateiname');
      }
      if (!entry || typeof entry.content !== 'string' || !/^[0-9a-f]{64}$/.test(String(entry.sha256 || ''))) {
        throw new Error('Ungueltiger Dateieintrag');
      }
      const buffer = Buffer.from(entry.content, 'base64');
      const sha = crypto.createHash('sha256').update(buffer).digest('hex');
      if (sha !== entry.sha256) throw new Error('Pruefsumme');
      const target = path.resolve(dir, name.slice(0, 2), name);
      if (!target.startsWith(dir + path.sep)) throw new Error('Zielpfad ausserhalb der Dokumentenablage');
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      const tmp = `${target}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, buffer, { mode: 0o600 });
      fs.renameSync(tmp, target);
      restored += 1;
    } catch (error) { failed.push({ name, reason: error.message }); }
  }
  return { restored, failed };
}

function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR)
    .filter((name) => /^wachtwerk-backup-.*\.json\.gz$/.test(name))
    .map((name) => {
      const stat = fs.statSync(path.join(BACKUP_DIR, name));
      return { name, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function readBackup(name) {
  if (!/^wachtwerk-backup-[0-9T:-]+Z?\.json\.gz$/.test(name)) return null;
  const file = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(file)) return null;
  const buffer = fs.readFileSync(file);
  return { buffer, dump: JSON.parse(zlib.gunzipSync(buffer)) };
}

// Nimmt eine hochgeladene Backup-Datei an. Geprueft wird VOR dem Speichern:
// gueltiges gzip, passendes Format und plausible Tabellen - eine kaputte oder
// fremde Datei darf die Installation nicht erreichen.
function saveUploadedBackup(buffer) {
  if (!buffer || !buffer.length) throw new Error('Leere Datei.');
  if (buffer.length > 200 * 1024 * 1024) throw new Error('Datei ist zu groß (max. 200 MB).');
  let dump;
  try {
    dump = JSON.parse(zlib.gunzipSync(buffer));
  } catch (_) {
    throw new Error('Datei ist kein gültiges gzip-JSON-Backup.');
  }
  if (!dump || dump.format !== FORMAT || typeof dump.tables !== 'object') {
    throw new Error('Unbekanntes Backup-Format (erwartet wird ein Backup aus dieser Anwendung).');
  }
  // Dokumentdateien im Backup: Namen und Pruefsummen muessen gueltig sein,
  // bevor die Datei gespeichert oder spaeter eingespielt wird.
  if (dump.dmsFiles !== undefined) {
    if (!dump.dmsFiles || typeof dump.dmsFiles !== 'object' || Array.isArray(dump.dmsFiles)) {
      throw new Error('Ungültige Dokumentdateien im Backup.');
    }
    for (const [name, entry] of Object.entries(dump.dmsFiles)) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9-]+)?$/.test(name)) {
        throw new Error(`Ungültiger Dateiname im Backup: ${String(name).slice(0, 40)}`);
      }
      if (!entry || typeof entry.content !== 'string' || !/^[0-9a-f]{64}$/.test(String(entry.sha256 || ''))) {
        throw new Error(`Ungültiger Dateieintrag im Backup: ${name.slice(0, 20)}`);
      }
    }
  }
  const tables = Object.keys(dump.tables);
  if (!tables.length || !tables.every((t) => /^[a-z_][a-z0-9_]*$/.test(t))) {
    throw new Error('Backup enthält keine gültigen Tabellen.');
  }
  // Jede Tabelle braucht Spaltentypen und Zeilen - eine halbe Datei wird
  // abgewiesen, statt sie spaeter beim Einspielen zu erkennen.
  const broken = tables.filter((t) => !dump.tables[t] || !dump.tables[t].columns || !Array.isArray(dump.tables[t].rows));
  if (broken.length) throw new Error(`Backup ist unvollständig (${broken.slice(0, 3).join(', ')}).`);
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const name = backupFileName();
  fs.writeFileSync(path.join(BACKUP_DIR, name), buffer, { mode: 0o600 });
  return { name, tables: tables.length, rows: tables.reduce((sum, t) => sum + (dump.tables[t].rows || []).length, 0), createdAt: dump.createdAt };
}

function deleteBackup(name) {
  const file = path.join(BACKUP_DIR, name);
  if (!/^wachtwerk-backup-[0-9T:-]+Z?\.json\.gz$/.test(name) || !fs.existsSync(file)) return false;
  fs.unlinkSync(file);
  return true;
}

// Spielt ein Backup ein. Gibt { ok, error?, restored, safetyBackup } zurueck.
async function restoreBackup(pool, dump, { createSafetyBackup = true } = {}) {
  if (!dump || dump.format !== FORMAT || typeof dump.tables !== 'object') {
    return { ok: false, error: 'Unbekanntes Backup-Format.' };
  }
  for (const [table, entry] of Object.entries(dump.tables)) {
    if (!/^[a-z_][a-z0-9_]*$/.test(table)) return { ok: false, error: `Ungültiger Tabellenname: ${table}` };
    if (!Array.isArray(entry.rows)) return { ok: false, error: `Ungültige Daten in ${table}.` };
    if (PRESERVED_TABLES.has(table)) continue;
  }
  // INTEGRITAETSPRUEFUNG VOR DEM RESTORE: Sind alle Dokumentdateien enthalten
  // und unbeschaedigt? Sonst waere die Datenbank wiederhergestellt, obwohl
  // Dateien fehlen - das darf nie als Erfolg gemeldet werden.
  if (dump.dmsFiles && Object.keys(dump.dmsFiles).length) {
    const broken = [];
    for (const [name, entry] of Object.entries(dump.dmsFiles)) {
      if (!entry || typeof entry.content !== 'string' || !/^[0-9a-f]{64}$/.test(String(entry.sha256 || ''))) {
        broken.push(`${name.slice(0, 16)}… (unvollständiger Eintrag)`);
        continue;
      }
      const buffer = Buffer.from(entry.content, 'base64');
      if (crypto.createHash('sha256').update(buffer).digest('hex') !== entry.sha256) broken.push(`${name.slice(0, 16)}… (Prüfsumme)`);
    }
    if (broken.length) {
      return { ok: false, error: `Backup-Dokumentdateien beschädigt oder unvollständig (${broken.slice(0, 3).join(', ')}${broken.length > 3 ? ' …' : ''}). Es wurde nichts geändert.` };
    }
  }

  // Sicherheitsbackup des aktuellen Stands, damit ein Einspielen rueckgaengig ist.
  const safetyBackup = createSafetyBackup ? (await createBackup(pool)).name : null;

  const client = await pool.connect();
  try {
    // Wie applyStatePatch: die Anwendung verwendet einen anderen Pool als
    // pg_dump-aehnliche Werkzeuge. Sitzungsweite Einstellungen werden explizit
    // gesetzt, damit die Transaktion sicher committet wird.
    await client.query('BEGIN');
    // Diagnose: jede Anweisung mit Savepoint - der erste Fehler wird gemeldet,
    // statt die ganze Transaktion in einen abgebrochenen Zustand zu bringen.
    const guarded = async (label, sql, params) => {
      await client.query('SAVEPOINT step');
      try {
        const r = params ? await client.query(sql, params) : await client.query(sql);
        await client.query('RELEASE SAVEPOINT step');
        return r;
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT step').catch(() => {});
        throw new Error(`Schritt "${label}" fehlgeschlagen: ${error.message}`);
      }
    };
    console.log('[backup] Restore gestartet, Tabellen:', Object.keys(dump.tables).length);
    const existing = (await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows.map((r) => r.tablename);

    // VOLLSTAENDIGKEIT VOR DEM LEEREN: Der Restore leert alle Tabellen -
    // fehlt eine Tabelle im Backup, waeren ihre Daten danach stillschweigend weg.
    // Deshalb wird hier abgebrochen, BEVOR etwas geloescht wird.
    const expected = existing.filter((t) => !PRESERVED_TABLES.has(t));
    const missingTables = expected.filter((t) => !dump.tables[t]);
    if (missingTables.length) {
      await client.query('ROLLBACK');
      return { ok: false, error: `Backup unvollständig: es fehlen Tabellen (${missingTables.slice(0, 5).join(', ')}${missingTables.length > 5 ? ' …' : ''}). Es wurde nichts geändert.`, safetyBackup };
    }
    // Auch die Spalten muessen zur Installation passen: eine NOT-NULL-Spalte ohne
    // Vorgabewert, die im Backup fehlt, wuerde beim Einfuegen scheitern oder
    // Daten stillschweigend auf Vorgabewerte setzen.
    const requiredColumns = (await client.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema='public' AND is_nullable='NO' AND column_default IS NULL AND is_identity='NO'`)).rows;
    const missingColumns = requiredColumns.filter((c) => !PRESERVED_TABLES.has(c.table_name)
      && dump.tables[c.table_name]
      && !(dump.tables[c.table_name].columns || {})[c.column_name]
      && (dump.tables[c.table_name].rows || []).length > 0);
    if (missingColumns.length) {
      await client.query('ROLLBACK');
      return { ok: false, error: `Backup passt nicht zur Installation: Pflichtspalten fehlen (${missingColumns.slice(0, 3).map((c) => `${c.table_name}.${c.column_name}`).join(', ')}). Es wurde nichts geändert.`, safetyBackup };
    }
    let restored = 0;
    // Alle Tabellen in EINER Anweisung leeren: so sind die Fremdschluessel
    // zwischen den Tabellen immer zugleich erfuellt (DELETE je Tabelle einzeln
    // scheiterte an Verweisen anderer Tabellen).
    // RESTART IDENTITY: setzt auch die Sequenzen zurueck - sonst vergibt die
    // Datenbank beim naechsten Datensatz eine bereits belegte ID und der
    // Insert scheitert mit ON CONFLICT (der Restore meldete dann Erfolg,
    // weil der Fehler verschluckt wurde).
    const toClear = existing.filter((t) => !PRESERVED_TABLES.has(t));
    if (toClear.length) {
      await guarded('TRUNCATE', `TRUNCATE ${toClear.map((t) => `public."${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
    }
    // Reihenfolge nach Fremdschluesseln: eine Tabelle erst einfuegen, wenn die
    // Tabellen, auf die sie verweist, schon gefuellt sind.
    const dependencies = (await client.query(
      `SELECT src.relname AS table_name, target.relname AS references_table
       FROM pg_constraint con
       JOIN pg_class src ON src.oid = con.conrelid
       JOIN pg_class target ON target.oid = con.confrelid
       WHERE con.contype = 'f' AND src.relname <> target.relname`)).rows;
    const insertOrder = [];
    const remaining = Object.keys(dump.tables).filter((t) => !PRESERVED_TABLES.has(t) && existing.includes(t));
    while (remaining.length) {
      const ready = remaining.filter((t) => !dependencies.some((d) => d.table_name === t && remaining.includes(d.references_table)));
      if (!ready.length) { insertOrder.push(...remaining); break; } // Zyklus: Rest in beliebiger Reihenfolge
      for (const t of ready) { insertOrder.push(t); remaining.splice(remaining.indexOf(t), 1); }
    }
    for (const table of insertOrder) {
      const entry = dump.tables[table];
      const types = entry.columns || {};
      for (const row of entry.rows) {
        const columns = Object.keys(row);
        if (!columns.length) continue;
        const placeholders = columns.map((c, i) => {
          const type = types[c] || '';
          return ['json', 'jsonb', 'date', 'timestamp with time zone', 'timestamp without time zone'].includes(type)
            ? `$${i + 1}::${type}` : `$${i + 1}`;
        }).join(',');
        await guarded(`${table} (id ${row.id ?? row.operation_id ?? '?'})`,
          `INSERT INTO public."${table}" (${columns.map((c) => `"${c}"`).join(',')}) VALUES (${placeholders})`,
          columns.map((c) => row[c]));
        restored += 1;
      }
    }
    // Sequence-Werte nachziehen, sonst kollidieren neue Datensätze mit alten IDs.
    // WICHTIG: je Tabelle mit Savepoint - eine Tabelle ohne Sequenz wuerde sonst
    // die ganze Transaktion abbrechen (setval auf NULL), und das COMMIT scheitert
    // mit "current transaction is aborted" - der Restore meldete dann trotzdem
    // Fehler, nachdem die Daten schon halb geschrieben waren.
    for (const table of existing) {
      if (PRESERVED_TABLES.has(table)) continue;
      await client.query('SAVEPOINT seq');
      try {
        await client.query(`SELECT setval(pg_get_serial_sequence('public."${table}"', 'id'),
          COALESCE((SELECT MAX(id) FROM public."${table}"), 1))`);
        await client.query('RELEASE SAVEPOINT seq');
      } catch (_) {
        await client.query('ROLLBACK TO SAVEPOINT seq');
      }
    }
    await client.query('COMMIT');
    // Dokumentdateien wiederherstellen und Pruefsummen vergleichen.
    const fileResult = restoreDmsFiles(dump.dmsFiles || {});
    console.log('[backup] Restore abgeschlossen:', restored, 'Zeilen,', fileResult.restored, 'Dokumentdateien');
    // Die Datenbank ist wiederhergestellt. Wenn dabei Dokumentdateien fehlen
    // oder beschädigt waren, ist das Ergebnis TEILWEISE - ehrlich melden.
    if (fileResult.failed.length) {
      return { ok: false, partial: true, restored, safetyBackup, dmsFiles: fileResult,
        error: `Datenbank wiederhergestellt, aber ${fileResult.failed.length} Dokumentdatei(en) fehlen oder sind beschädigt: ${fileResult.failed.slice(0, 3).map((f) => f.name.slice(0, 16) + '…').join(', ')}. Das Sicherheitsbackup des vorherigen Stands liegt vor.` };
    }
    return { ok: true, restored, safetyBackup, dmsFiles: fileResult };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return { ok: false, error: `Einspielen abgebrochen (nichts geändert): ${error.message.slice(0, 150)}`, safetyBackup };
  } finally {
    client.release();
  }
}

module.exports = { createBackup, listBackups, readBackup, deleteBackup, restoreBackup, saveUploadedBackup, BACKUP_DIR, RETENTION_DAYS };
