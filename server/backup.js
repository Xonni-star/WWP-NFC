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
//
// DMS-Dateien: Die Dateien werden VOR dem Datenbank-Restore in einen
// temporaren Bereich kopiert und dort vollstaendig geprueft (Base64,
// SHA-256, Zielpfad). Danach werden sie in die Ablage verschoben und erneut
// geprueft; ERST danach wird die Datenbanktransaktion committet - der Commit
// ist der letzte schreibende Schritt. Schlaegt etwas vor dem Commit fehl,
// werden Transaktion und urspruengliche Dateien zurueckgerollt (alter Stand).
// Nach dem Commit gibt es keine Datei-Operation mehr, die einen Teil-Zustand
// (neue DB, alte Dateien) erzeugen koennte.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const BACKUP_DIR = process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups');
const RETENTION_DAYS = Number(process.env.BACKUP_RETENTION_DAYS || 7);
const FORMAT = 'wwp-db-backup-v1';
const { GENESIS_HASH, verifyQuarantineAuditChain } = require('./time-tracking/quarantine');
// Obergrenze fuer die ENTPACKTE Groesse eines Backups (Schutz vor
// gzip-Bomben: eine kleine komprimierte Datei kann entpackt sehr gross werden).
// Standard 1024 MB, ueber BACKUP_MAX_UNCOMPRESSED_MB anpassbar; 0/ungueltig
// faellt auf den Standard zurueck.
const MAX_UNCOMPRESSED_BYTES = (() => {
  const mb = Number(process.env.BACKUP_MAX_UNCOMPRESSED_MB || 1024);
  return (Number.isFinite(mb) && mb > 0 ? mb : 1024) * 1024 * 1024;
})();

// Entpackt gzip-JSON mit harter Ausgabegrenze. Wirft bei Ueberschreitung einen
// Fehler mit code 'backup_too_large' - der Aufrufer behandelt ihn kontrolliert.
function gunzipBackup(buffer) {
  try {
    return zlib.gunzipSync(buffer, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
  } catch (error) {
    if (error && (error.code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError)) {
      const tooLarge = new Error(`Backup ist entpackt zu groß (max. ${Math.round(MAX_UNCOMPRESSED_BYTES / 1024 / 1024)} MB).`);
      tooLarge.code = 'backup_too_large';
      throw tooLarge;
    }
    throw error;
  }
}

// Tabellen, die beim Einspielen NICHT ueberschrieben werden duerfen: die
// laufende Anmeldung und das Migrationsprotokoll gehoeren zur Installation.
const PRESERVED_TABLES = new Set(['sessions', 'wwp_restore_state']);

// Namen, die dms-storage erzeugt: UUID (optionale Extension). Alles andere
// ist Pfadmanipulation oder eine fremde Struktur.
const STORAGE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9-]+)?$/;
const BACKUP_FILE = /^wachtwerk-backup-[0-9T:-]+Z?\.json\.gz$/;

function backupFileName() {
  // Millisekunden mitnehmen: mit Sekundenaufloesung ueberschreiben sich
  // mehrere Backups in derselben Sekunde gegenseitig (z. B. Backup und
  // Sicherheitsbackup in einem Restore).
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `wachtwerk-backup-${stamp}.json.gz`;
}

function dmsStorageDir() {
  return path.resolve(process.env.DMS_STORAGE_DIR || path.join(process.env.HOME || '/home/xonni', '.local', 'share', 'wachtwerk', 'dms'));
}

function wachbuchStorageDir() {
  return path.resolve(process.env.WACHBUKH_STORAGE_DIR || (process.env.NODE_ENV === 'production'
    ? path.join(process.env.HOME || '/home/xonni', '.local', 'share', 'wachtwerk', 'wachbuch')
    : '/tmp/wachbuch-test-storage'));
}

// Zielpfad einer Wachbuch-Anhangsdatei (gleiche UUID-Struktur, anderer Ordner).
function wachbuchStorageTarget(storageName) {
  const name = String(storageName);
  if (!STORAGE_NAME.test(name)) throw new Error('Ungültiger Dateiname');
  const target = path.resolve(wachbuchStorageDir(), name.slice(0, 2), name);
  if (!target.startsWith(wachbuchStorageDir() + path.sep)) throw new Error('Zielpfad ausserhalb der Wachbuch-Ablage');
  return target;
}

// Liest alle Dateien der Wachbuch-Ablage. Wie bei DMS wird ein Lesefehler
// abgelehnt, damit kein unvollständiges Backup entsteht.
function wachbuchStorageSnapshot() {
  const dir = wachbuchStorageDir();
  const files = {};
  if (!fs.existsSync(dir)) return { dir, files, count: 0 };
  for (const sub of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!sub.isDirectory() || !/^[0-9a-f]{2}$/.test(sub.name)) continue;
    const subDir = path.join(dir, sub.name);
    for (const entry of fs.readdirSync(subDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (entry.name.startsWith('.wwp-restore-tmp-')) continue;
      const buffer = fs.readFileSync(path.join(subDir, entry.name));
      files[entry.name] = { sha256: sha256(buffer), content: buffer.toString('base64') };
    }
  }
  return { dir, files, count: Object.keys(files).length };
}

// Zielpfad einer Datei in der Ablage (gleiche Struktur wie dms-storage.js:
// Unterordner nach den ersten zwei Zeichen).
function storageTarget(storageName) {
  const name = String(storageName);
  if (!STORAGE_NAME.test(name)) throw new Error('Ungültiger Dateiname');
  const target = path.resolve(dmsStorageDir(), name.slice(0, 2), name);
  if (!target.startsWith(dmsStorageDir() + path.sep)) throw new Error('Zielpfad ausserhalb der Dokumentenablage');
  return target;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function cleanupOldBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return;
  const cutoff = Date.now() - RETENTION_DAYS * 24 * 3600 * 1000;
  for (const name of fs.readdirSync(BACKUP_DIR)) {
    if (!BACKUP_FILE.test(name)) continue;
    const file = path.join(BACKUP_DIR, name);
    if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
  }
}

async function tableColumns(client, table) {
  return (await client.query(
    `SELECT column_name, data_type FROM information_schema.columns
     WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [table])).rows;
}

// Liest ALLE Dateien der DMS-Ablage. Jede Datei wird gelesen und gehasht;
// ein Lesefehler beendet das Backup, statt eine unvollstaendige Menge zu
// speichern (das waere spaeter ein stiller Datenverlust beim Restore).
// Rueckgabe: { files: { [storageName]: {sha256, content(base64)} }, count }.
function dmsStorageSnapshot() {
  const dir = dmsStorageDir();
  const files = {};
  if (!fs.existsSync(dir)) return { dir, files, count: 0 };
  for (const sub of fs.readdirSync(dir, { withFileTypes: true })) {
    // Nur die von dms-storage erzeugten Zweizeichen-Unterordner. Tempo-/Restore-
    // Verzeichnisse und fremde Eintraege werden ignoriert, nicht als Datei
    // gelesen (sonst wuerde ein temporaer Restore-Backup kaputtgehen).
    if (!sub.isDirectory() || !/^[0-9a-f]{2}$/.test(sub.name)) continue;
    const subDir = path.join(dir, sub.name);
    for (const entry of fs.readdirSync(subDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (entry.name.startsWith('.wwp-restore-tmp-')) continue; // laufender Restore
      const buffer = fs.readFileSync(path.join(subDir, entry.name));
      files[entry.name] = { sha256: sha256(buffer), content: buffer.toString('base64') };
    }
  }
  return { dir, files, count: Object.keys(files).length };
}

// Prueft die DMS-Dateien des Backups auf gueltigen Base64-Inhalt und die
// korrekte SHA-256-Pruefsumme, BEVOR irgendetwas geschrieben oder
// restauriert wird. Wirft bei dem ersten fehlerhaften Eintrag.
function parseDmsEntry(name, entry) {
  if (!STORAGE_NAME.test(name)) throw new Error(`Ungültiger Dateiname (${String(name).slice(0, 40)})`);
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`Ungültiger Dateieintrag (${name.slice(0, 20)})`);
  }
  if (typeof entry.content !== 'string') throw new Error(`Ungültiger Base64-Inhalt (${name.slice(0, 20)})`);
  if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
    throw new Error(`Ungültige Prüfsumme (${name.slice(0, 20)})`);
  }
  if (entry.content.length === 0) throw new Error(`Leerer Dateiinhalt (${name.slice(0, 20)})`);
  // Striktes Base64: nur Standardalphabet, korrekte Laenge/Padding. Die
  // Lenkpruefung von Buffer.from akzeptiert z. B. "@@@@" oder Zeilenumbrueche
  // stillschweigend - genau das soll hier nicht passieren.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(entry.content) || entry.content.length % 4 !== 0) {
    throw new Error(`Ungültiges Base64-Format (${name.slice(0, 20)})`);
  }
  const buffer = Buffer.from(entry.content, 'base64');
  if (buffer.toString('base64') !== entry.content) {
    throw new Error(`Ungültiges Base64-Format (Roundtrip, ${name.slice(0, 20)})`);
  }
  if (buffer.length === 0) throw new Error(`Leere Datei (${name.slice(0, 20)})`);
  const digest = sha256(buffer);
  if (digest !== entry.sha256) {
    throw new Error(`Prüfsumme stimmt nicht (${name.slice(0, 20)}…) – Datei beschädigt oder manipuliert`);
  }
  return { name, buffer, sha256: entry.sha256, kind: 'dms' };
  }

  function parseWachbuchEntry(name, entry) {
    const parsed = parseDmsEntry(name, entry);
    return { ...parsed, kind: 'wachbuch' };
  }

  // Vorpruefung des kompletten Backups, BEVOR der Sicherheitsbackup oder die
  // Datenbanktransaktion angefasst wird. Prueft Format, Tabellen, DMS- und
  // Wachbuch-Dateien (Base64/SHA-256), die deklarierten Anzahlen und - entscheidend
  // - dass ALLE in der Datenbank referenzierten Dateien im Backup liegen.
  function preflightRestore(dump) {
    if (!dump || dump.format !== FORMAT || typeof dump.tables !== 'object') {
      return { ok: false, error: 'Unbekanntes Backup-Format.' };
    }
    for (const [table, entry] of Object.entries(dump.tables)) {
      if (!/^[a-z_][a-z0-9_]*$/.test(table)) return { ok: false, error: `Ungültiger Tabellenname: ${table}` };
      if (!Array.isArray(entry.rows)) return { ok: false, error: `Ungültige Daten in ${table}.` };
    }

    const dmsFiles = dump.dmsFiles;
    const wachbuchFiles = dump.wachbuchFiles;
    if (dmsFiles !== undefined && (!dmsFiles || typeof dmsFiles !== 'object' || Array.isArray(dmsFiles))) {
      return { ok: false, error: 'Ungültige Dokumentdateien im Backup.' };
    }
    if (wachbuchFiles !== undefined && (!wachbuchFiles || typeof wachbuchFiles !== 'object' || Array.isArray(wachbuchFiles))) {
      return { ok: false, error: 'Ungültige Wachbuch-Anhänge im Backup.' };
    }

    let dmsEntries = [];
    let wachbuchEntries = [];
    try {
      dmsEntries = dmsFiles ? Object.entries(dmsFiles).map(([name, entry]) => parseDmsEntry(name, entry)) : [];
      wachbuchEntries = wachbuchFiles ? Object.entries(wachbuchFiles).map(([name, entry]) => parseWachbuchEntry(name, entry)) : [];
    } catch (error) {
      return { ok: false, error: `Backup-Dateien unvollständig oder beschädigt: ${error.message}. Es wurde nichts geändert.` };
    }
    dmsEntries.forEach((entry) => { entry.target = storageTarget(entry.name); });
    wachbuchEntries.forEach((entry) => { entry.target = wachbuchStorageTarget(entry.name); });

    if (dump.dmsFileCount !== undefined) {
      if (!Number.isInteger(dump.dmsFileCount) || dump.dmsFileCount < 0) {
        return { ok: false, error: 'Backup-Dokumentdateianzahl (dmsFileCount) ist ungültig. Es wurde nichts geändert.' };
      }
      if (dump.dmsFileCount !== dmsEntries.length) {
        return { ok: false, error: `Backup-Dokumentdateianzahl (dmsFileCount=${dump.dmsFileCount}) stimmt nicht mit den ${dmsEntries.length} vorhandenen Dateien überein. Backup ist unvollständig. Es wurde nichts geändert.` };
      }
    }
    if (dump.wachbuchFileCount !== undefined) {
      if (!Number.isInteger(dump.wachbuchFileCount) || dump.wachbuchFileCount < 0) {
        return { ok: false, error: 'Backup-Anhängezahl (wachbuchFileCount) ist ungültig. Es wurde nichts geändert.' };
      }
      if (dump.wachbuchFileCount !== wachbuchEntries.length) {
        return { ok: false, error: `Backup-Anhängezahl (wachbuchFileCount=${dump.wachbuchFileCount}) stimmt nicht mit den ${wachbuchEntries.length} vorhandenen Dateien überein. Backup ist unvollständig. Es wurde nichts geändert.` };
      }
    }

    const dmsVersions = dump.tables.dms_document_versions && Array.isArray(dump.tables.dms_document_versions.rows)
      ? dump.tables.dms_document_versions.rows : [];
    const dmsReferenced = [...new Set(dmsVersions.map((row) => row.storage_name).filter(Boolean))];
    const dmsShaByStorage = new Map(dmsVersions.map((row) => [row.storage_name, row.sha256]).filter(([name]) => name));
    const wachbuchAttachments = dump.tables.wachbuch_attachments && Array.isArray(dump.tables.wachbuch_attachments.rows)
      ? dump.tables.wachbuch_attachments.rows : [];
    const wachbuchReferenced = [...new Set(wachbuchAttachments.map((row) => row.storage_name).filter(Boolean))];
    const wachbuchShaByStorage = new Map(wachbuchAttachments.map((row) => [row.storage_name, row.sha256]).filter(([name]) => name));

    if (dmsFiles === undefined && dmsReferenced.length > 0) {
      return { ok: false, error: `Backup enthält ${dmsReferenced.length} Dokumente mit Dateien, aber keine Dokumentdateien (dmsFiles fehlt). Es wurde nichts geändert.` };
    }
    if (wachbuchFiles === undefined && wachbuchReferenced.length > 0) {
      return { ok: false, error: `Backup enthält ${wachbuchReferenced.length} Wachbuch-Anhänge, aber keine Dateien (wachbuchFiles fehlt). Es wurde nichts geändert.` };
    }

    const checkStorage = (entries, referenced, shaByStorage, label) => {
      const present = new Set(entries.map((entry) => entry.name));
      const missing = referenced.filter((name) => !present.has(name));
      if (missing.length) {
        return { ok: false, error: `Backup unvollständig: ${missing.length} in der Datenbank referenzierte ${label} fehlen (z. B. ${missing.slice(0, 3).join(', ')}). Es wurde nichts geändert.` };
      }
      const mismatched = entries.filter((entry) => {
        const expected = shaByStorage.get(entry.name);
        return expected && expected !== entry.sha256;
      });
      if (mismatched.length) {
        return { ok: false, error: `Backup beschädigt: ${mismatched.length} ${label} haben eine andere Prüfsumme als in der Datenbank (z. B. ${mismatched.slice(0, 3).map((entry) => entry.name).join(', ')}). Es wurde nichts geändert.` };
      }
      return { ok: true };
    };

    const dmsCheck = checkStorage(dmsEntries, dmsReferenced, dmsShaByStorage, 'Dokumentdatei');
    if (!dmsCheck.ok) return dmsCheck;
    const wachbuchCheck = checkStorage(wachbuchEntries, wachbuchReferenced, wachbuchShaByStorage, 'Wachbuch-Anhang');
    if (!wachbuchCheck.ok) return wachbuchCheck;

    return { ok: true, entries: [...dmsEntries, ...wachbuchEntries] };
  }

// Erzeugt ein Backup und gibt Metadaten zurueck.
// Dateien der DMS-Ablage (ausserhalb des Webroots) - sie gehoeren zum Backup.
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

    // Dokumentdateien gehoeren zum Backup (Datenbank allein reicht nicht).
    // Wird VOR dem Schreiben der Backup-Datei geprueft: eine unvollstaendige
    // DMS-Ablage darf kein "vollstaendiges" Backup erzeugen.
    const storage = dmsStorageSnapshot();
    let referenced = [];
    try {
      referenced = (await client.query('SELECT storage_name FROM dms_document_versions WHERE storage_name IS NOT NULL')).rows
        .map((row) => row.storage_name);
    } catch (_) {
      // Tabelle existiert nicht (Datenbank ohne DMS) - dann gibt es keine Dokumentdateien.
    }
    const missing = [...new Set(referenced)].filter((name) => !(name in storage.files));
    if (missing.length) {
      throw new Error(`Backup unvollständig: ${missing.length} in der Datenbank referenzierte Dokumentdatei(en) fehlen in der Ablage (z. B. ${missing.slice(0, 3).join(', ')}). Es wurde kein Backup erstellt.`);
    }
    dump.dmsFiles = storage.files;
    dump.dmsFileCount = storage.count; // Anzahl der tatsaechlich gespeicherten Dateien

    // Wachbuch-Anhänge liegen in einer separaten Ablage und muessen mit
    // backup werden; sonst waeren nach einem Restore Anhänge unlesbar.
    const wachbuchStorage = wachbuchStorageSnapshot();
    let wachbuchReferenced = [];
    try {
      wachbuchReferenced = (await client.query(
        'SELECT storage_name, sha256 FROM wachbuch_attachments WHERE storage_name IS NOT NULL'
      )).rows;
    } catch (_) {
      // Tabelle existiert nicht (Datenbank ohne Wachbuch) - keine Anhänge.
    }
    const wachbuchMissing = [...new Set(wachbuchReferenced.map((row) => row.storage_name))]
      .filter((name) => !(name in wachbuchStorage.files));
    if (wachbuchMissing.length) {
      throw new Error(`Backup unvollständig: ${wachbuchMissing.length} in der Datenbank referenzierter Wachbuch-Anhang/anhang-fehlt in der Ablage (z. B. ${wachbuchMissing.slice(0, 3).join(', ')}). Es wurde kein Backup erstellt.`);
    }
    const wachbuchShaMismatch = wachbuchReferenced.filter((row) => row.storage_name && wachbuchStorage.files[row.storage_name]
      && wachbuchStorage.files[row.storage_name].sha256 !== row.sha256);
    if (wachbuchShaMismatch.length) {
      throw new Error(`Backup beschädigt: ${wachbuchShaMismatch.length} Wachbuch-Anhänge haben eine andere Prüfsumme als in der Datenbank. Es wurde kein Backup erstellt.`);
    }
    dump.wachbuchFiles = wachbuchStorage.files;
    dump.wachbuchFileCount = wachbuchStorage.count;

    await client.query('COMMIT');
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
      wachbuchFiles: dump.wachbuchFileCount,
      createdAt: dump.createdAt,
      sha256: crypto.createHash('sha256').update(body).digest('hex')
    };
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR)
    .filter((name) => BACKUP_FILE.test(name))
    .map((name) => {
      const stat = fs.statSync(path.join(BACKUP_DIR, name));
      return { name, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function readBackup(name) {
  if (!BACKUP_FILE.test(name)) return null;
  const file = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(file)) return null;
  const buffer = fs.readFileSync(file);
  try {
    return { buffer, dump: JSON.parse(gunzipBackup(buffer)) };
  } catch (error) {
    if (error && error.code === 'backup_too_large') console.error('Backup gelesen:', error.message);
    return null; // kaputte/uebergrosse Backup-Datei wird nicht als Backup interpretiert
  }
}

// Nimmt eine hochgeladene Backup-Datei an. Geprueft wird VOR dem Speichern:
// gueltiges gzip, passendes Format, plausible Tabellen und - neuer - jede
// Dokumentdatei (Base64, SHA-256, Anzahl) sowie die Vollstaendigkeit gegen
// die Datenbank des Backups. Eine kaputte oder manipulierte Datei erreicht
// die Installation nie.
function saveUploadedBackup(buffer) {
  if (!buffer || !buffer.length) throw new Error('Leere Datei.');
  if (buffer.length > 200 * 1024 * 1024) throw new Error('Datei ist zu groß (max. 200 MB).');
  let dump;
  try {
    dump = JSON.parse(gunzipBackup(buffer));
  } catch (error) {
    if (error && error.code === 'backup_too_large') throw error;
    throw new Error('Datei ist kein gültiges gzip-JSON-Backup.');
  }
  if (!dump || dump.format !== FORMAT || typeof dump.tables !== 'object') {
    throw new Error('Unbekanntes Backup-Format (erwartet wird ein Backup aus dieser Anwendung).');
  }
  const preflight = preflightRestore(dump);
  if (!preflight.ok) throw new Error(preflight.error);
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
  if (!BACKUP_FILE.test(name) || !fs.existsSync(file)) return false;
  fs.unlinkSync(file);
  return true;
}

// Kopiert die aktuellen Zieldateien, die ueberschrieben werden, in einen
// Snapshot - damit ein Fehler WAHREN dessens Restore alte Inhalte zurueckholen
// kann, statt sie mit dem Backup zu ueberschreiben und dann zu verlieren.
function snapshotTargets(targets, snapshotDir) {
  const snapshot = [];
  targets.forEach((entry, index) => {
    if (fs.existsSync(entry.target)) {
      const backup = path.join(snapshotDir, String(index));
      fs.copyFileSync(entry.target, backup);
      snapshot.push({ index, target: entry.target, backup, existed: true });
    } else {
      snapshot.push({ index, target: entry.target, backup: null, existed: false });
    }
  });
  return snapshot;
}

function rollbackTargets(snapshot, stagedDir, entries) {
  const failures = [];
  for (const item of [...snapshot].reverse()) {
    try {
      if (item.existed) {
        if (!item.backup || !fs.existsSync(item.backup)) {
          throw new Error(`Snapshot der alten Datei fehlt (${item.target.slice(0, 40)})`);
        }
        fs.copyFileSync(item.backup, item.target);
        // Nach dem Rückspielen verifizieren: nur bei exakt der alten Fassung
        // darf das Journal/Snapshot gelöscht werden.
        if (sha256(fs.readFileSync(item.target)) !== sha256(fs.readFileSync(item.backup))) {
          throw new Error(`Rückkopie verifiziert nicht (${item.target.slice(0, 40)})`);
        }
      } else if (fs.existsSync(item.target)) {
        fs.unlinkSync(item.target); // war vorher nicht da -> nicht liegen lassen
      }
    } catch (error) {
      failures.push(`${item.target}: ${error.message}`);
    }
  }
  if (failures.length > 0) {
    // Kein stiller Erfolg: Journal/Snapshot bleiben für einen erneuten Versuch
    // bzw. die manuelle Wiederherstellung erhalten.
    throw new Error(`Rollback nicht vollständig (${failures.length} Datei(en)): ${failures.join('; ')}`);
  }
  // Reste der Verschiebung erst nach vollständigem erfolgreichem Rollback aufräumen.
  for (const entry of entries) {
    const staged = path.join(stagedDir, String(entry.index));
    if (fs.existsSync(staged)) fs.unlinkSync(staged);
  }
}

// Verschiebt die geprueften Dateien aus dem Temp-Bereich ins Ziel und
// prueft danach jede Datei noch einmal. Wirft bei einem Fehler.
function swapFiles(stagedDir, entries) {
  const swapped = [];
  for (const entry of entries) {
    const source = path.join(stagedDir, String(entry.index));
    let target;
    try {
      target = entry.target;
    } catch (error) {
      throw new Error(`Zielpfad für ${entry.name.slice(0, 20)} ungültig: ${error.message}`);
    }
    // Zielordner explizit anlegen: auf einer neuen Installation kann die
    // DMS-Struktur (z. B. "ab/") noch nicht existieren. Ein Rename in einen
    // nicht vorhandenen Unterordner scheitert sonst mit ENOENT, obwohl die
    // Datei und die Datenbank korrekt wären.
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try {
      fs.renameSync(source, target);
    } catch (error) {
      if (error.code !== 'EXDEV') throw error;
      // Unterschiedliches Dateisystem (z. B. Ablage auf eigenem Mount):
      // Kopieren in eine Temp-Datei im Ziel und atomar umbenennen.
      const tmp = `${target}.wwp-restore-tmp-${process.pid}-${entry.index}`;
      fs.copyFileSync(source, tmp);
      fs.chmodSync(tmp, 0o600);
      if (sha256(fs.readFileSync(tmp)) !== entry.sha256) throw new Error(`Prüfsumme nach Kopie (${entry.name.slice(0, 20)})`);
      fs.renameSync(tmp, target);
    }
    swapped.push({ index: entry.index, target });
  }
  return swapped;
}

function verifyStaged(stagedDir, entries) {
  for (const entry of entries) {
    const staged = path.join(stagedDir, String(entry.index));
    if (!fs.existsSync(staged)) throw new Error(`Datei fehlt in der Vorbereitung (${entry.name.slice(0, 20)})`);
    if (sha256(fs.readFileSync(staged)) !== entry.sha256) {
      throw new Error(`Prüfsumme in der Vorbereitung stimmt nicht (${entry.name.slice(0, 20)})`);
    }
  }
}

function verifyTargets(entries) {
  for (const entry of entries) {
    const target = entry.target;
    if (!fs.existsSync(target)) throw new Error(`Datei fehlt nach dem Restore (${entry.name.slice(0, 20)})`);
    if (sha256(fs.readFileSync(target)) !== entry.sha256) {
      throw new Error(`Datei nach dem Restore beschädigt (${entry.name.slice(0, 20)})`);
    }
  }
}

// --- Absturz-Recovery fuer Restore -------------------------------------
// Zwischen Datei-Swap und COMMIT kann der Prozess hart sterben (SIGKILL,
// Reboot). Dann ist die Datenbank alt (Transaktion rollbackt) und die
// bereits ausgetauschten Dateien neu - der normale Catch/ Rollback laeuft
// nicht mehr. Deshalb:
//   * vor dem Swap wird ein Journal (Snapshot + Token) in dem Temp-Verzeichnis
//     geschrieben,
//   * wird vor dem COMMIT ein Marker mit demselben Token in der DB gesetzt,
//   * ruft die Recovery (vor dem naechsten Restore) Marker/Journal ab:
//     kein/alter Marker -> Commit nicht erfolgt -> Dateien aus dem Snapshot
//     auf den alten Stand zurückspielen, Reste entfernen;
//     passender Marker -> Commit erfolgt -> neuen DB-/Dateistand behalten und
//     Reste entfernen.
// So ist ein Absturz in beiden Fenstern wiederherstellbar, nicht nur ein
// Programmfehler im normalen Pfad.
const RESTORE_STATE_TABLE = 'wwp_restore_state';

// Verbindliche Sperre gegen parallele Restore-Vorgänge. Mehrere Prozesse
// muessen sich austauschen koennen, deshalb ein PostgreSQL Advisory Lock
// (session-behaftet: wird beim Verbindungsabbruch automatisch freigegeben).
// Der Namespace ist fest; der Marker wwp_restore_state (id=1) ist fuer alle
// Restores dieselbe Ressource.
const RESTORE_LOCK_KEYS = [0x7770, 0x5252]; // Namespace "wwp-restore"

// Append-only-Bereich des Wachbuchs. Ein Restore ersetzt den kompletten
// Datenbankstand; dafür müssen die UPDATE/DELETE/TRUNCATE-Trigger temporär
// aussehen. Die Änderung erfolgt in der Restore-Transaktion: bei Abbruch
// rollen sie automatisch zurück, bei Erfolg werden sie vor dem Commit
// wieder aktiviert.
const APPEND_ONLY_TABLES = [
  'wachbuch_audit',
  'wachbuch_entry_revisions',
  'wachbuch_attachments',
  'wachbuch_assignment_changes',
  // Migration 019: die Quarantaene-Audit-Kette ist ebenfalls append-only.
  // Ein Restore/Recovery duerft sie nicht blockieren, normale Anwendungspfade
  // bleiben aber von UPDATE/DELETE/TRUNCATE ausgeschlossen (Trigger waehrend
  // der Restore-Transaktion ausgesetzt, danach wieder aktiviert + Kette geprueft).
  'time_tracking_quarantine_audit'
];

async function setAppendOnlyTriggersEnabled(client, enabled) {
  for (const table of APPEND_ONLY_TABLES) {
    const exists = await client.query('SELECT to_regclass($1) AS oid', [`public.${table}`]);
    if (!exists.rows[0]?.oid) continue;
    await client.query(
      `ALTER TABLE public.${table} ${enabled ? 'ENABLE' : 'DISABLE'} TRIGGER USER`
    );
  }
}

// Nach dem Restore, bevor committet wird: die Quarantaene-Audit-Kette muss
// vollstaendig und zum gesicherten Anchor passen. Ein beschaegtes Backup
// (fehlende/veroffentlichte Zeile, abgegangene Kette, anderer Anchor) wird
// abgelehnt - die Transaktion rollt zurueck, nichts wurde geaendert.
async function verifyRestoredQuarantineAudit(client) {
  const auditTable = await client.query("SELECT to_regclass('public.time_tracking_quarantine_audit') AS oid");
  if (!auditTable.rows[0]?.oid) return; // Installation ohne Quarantaene
  const chainTable = await client.query("SELECT to_regclass('public.time_tracking_quarantine_audit_chain') AS oid");
  const rows = (await client.query(
    'SELECT id, quarantine_id, actor_id, actor_role, action, result, detail, detail_sha256, prev_hash, entry_hash, hash_algorithm, created_at FROM time_tracking_quarantine_audit ORDER BY seq'
  )).rows;
  if (rows.length === 0) {
    if (!chainTable.rows[0]?.oid) return;
    const chain = (await client.query('SELECT last_hash FROM time_tracking_quarantine_audit_chain WHERE id = true')).rows[0];
    if (chain?.last_hash !== GENESIS_HASH) throw new Error('Quarantaene-Audit: Kette ist leer, der Anchor weicht vom Genesis-Hash ab');
    return;
  }
  if (!chainTable.rows[0]?.oid) throw new Error('Quarantaene-Audit: Kettentabelle fehlt');
  const chain = (await client.query('SELECT last_hash FROM time_tracking_quarantine_audit_chain WHERE id = true')).rows[0];
  verifyQuarantineAuditChain(rows, { finalHash: chain?.last_hash || null });
}

async function acquireRestoreLock(client) {
  const result = await client.query(
    'SELECT pg_try_advisory_lock($1::int, $2::int) AS locked',
    RESTORE_LOCK_KEYS
  );
  return result.rows[0]?.locked === true;
}

function writeRestoreJournal(stagedDir, journal) {
  const target = path.join(stagedDir, 'journal.json');
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(journal, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target); // atomar: kein halbes Journal
}

async function upsertRestoreMarker(client, token) {
  await client.query(`CREATE TABLE IF NOT EXISTS ${RESTORE_STATE_TABLE} (
    id integer PRIMARY KEY DEFAULT 1,
    token text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await client.query(
    `INSERT INTO ${RESTORE_STATE_TABLE} (id, token, updated_at) VALUES (1, $1, now())
     ON CONFLICT (id) DO UPDATE SET token = EXCLUDED.token, updated_at = now()`,
    [token]
  );
}

function markerReadError(error) {
  const message = error?.message || String(error);
  const code = error?.code;
  const connectionCodes = new Set([
    'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'EAI_AGAIN',
    'EADDRNOTAVAIL', 'EHOSTUNREACH', 'ENETUNREACH', 'EREMOTEHOST', 'ENETDOWN'
  ]);
  if (connectionCodes.has(code) || /connect (ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ECONNRESET)|Unable to connect|Connection (refused|terminated)|not reachable|server closed the connection/i.test(message)) {
    return new Error(`Datenbank für den Recovery-Marker nicht erreichbar (${message}); Journal bleibt erhalten`);
  }
  if ((typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) || error?.severity || error?.routine) {
    return new Error(`Recovery-Marker-Abfrage fehlerhaft (Schema/Query${code ? `, SQLSTATE ${code}` : ''}: ${message}); Journal bleibt erhalten`);
  }
  return new Error(`Recovery-Marker-Abfrage fehlgeschlagen (${message}); Journal bleibt erhalten`);
}

async function readRestoreMarker(pool) {
  let result;
  try {
    result = await pool.query(`SELECT token FROM ${RESTORE_STATE_TABLE} WHERE id=1`);
  } catch (error) {
    // Nur „0 Zeilen“ (Marker existiert wirklich nicht) ist kein Fehler.
    // Verbindungs-, Schema- oder Queryfehler dürfen NICHT als fehlender
    // Marker gelten - sonst würde ein evtl. bereits committeter neuer DB-Stand
    // fälschlich zurückgerollt. Diese Fehler brechen die Recovery ab und
    // lassen das Journal erhalten.
    throw markerReadError(error);
  }
  return result.rows[0]?.token || null;
}

async function recoverInterruptedRestore(pool) {
  const parents = [...new Set([path.dirname(dmsStorageDir()), path.dirname(wachbuchStorageDir())])];
  const allDirs = [];
  for (const parent of parents) {
    if (!fs.existsSync(parent)) continue;
    for (const d of fs.readdirSync(parent, { withFileTypes: true })) {
      if (d.isDirectory() && d.name.startsWith('.wwp-restore-')) allDirs.push({ parent, name: d.name });
    }
  }
  let recovered = 0;
  let kept = 0;
  let aborted = false;
  const errors = [];
  for (const { parent, name } of allDirs) {
    const stagedDir = path.join(parent, name);
    const journalPath = path.join(stagedDir, 'journal.json');
    if (!fs.existsSync(journalPath)) {
      // Kein Journal: der Swap hatte noch nicht begonnen -> Reste safe entfernen.
      fs.rmSync(stagedDir, { recursive: true, force: true });
      continue;
    }
    let journal;
    try {
      journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
    } catch (error) {
      errors.push(`${name}: Journal nicht lesbar (${error.message})`);
      continue; // nicht löschen: Beweis/Notfall bleibt erhalten
    }
    let marker;
    try {
      marker = await readRestoreMarker(pool);
    } catch (error) {
      // Fatal (DB nicht erreichbar / Abfrage oder Schema fehlerhaft): abbrechen
      // und alle Journals behalten - kein stiller Rollback auf einen bereits
      // committeten neuen DB-Stand.
      errors.push(`${name}: ${error.message}`);
      aborted = true;
      break;
    }
    if (marker && marker === journal.token) {
      // Commit erfolgte (DB neu, Dateien neu): neuen Stand behalten.
      fs.rmSync(stagedDir, { recursive: true, force: true });
      kept += 1;
    } else {
      // Commit nicht erfolgt (DB alt): Dateien aus dem Snapshot zurückspielen.
      try {
        rollbackTargets(journal.snapshot || [], stagedDir, journal.entries || []);
        fs.rmSync(stagedDir, { recursive: true, force: true });
        recovered += 1;
      } catch (error) {
        // rollbackTargets wirft bei einem unvollständigen Rollback (inkl.
        // Prüfsummen-Verifikation); Journal/Snapshot bleiben erhalten.
        errors.push(`${name}: Rollback fehlgeschlagen (${error.message})`);
      }
    }
  }
  return { recovered, kept, errors, aborted };
}

// Nimmt eine hochgeladene Backup-Datei an. Geprueft wird VOR dem Speichern:
// gueltiges gzip, passendes Format und plausible Tabellen - eine kaputte oder
// fremde Datei darf die Installation nicht erreichen.
//
// ACHTUNG: Diese Funktion prueft das Backup, aber sie schreibt es nur in den
// Backup-Ordner. Das eigentliche Wiederherstellen erfolgt ausschliesslich in
// restoreBackup() mit Vorpruefung, temporaerer Ablage und Transaktion.
async function restoreBackup(pool, dump, { createSafetyBackup = true, __testCrashAfter = null } = {}) {
  const preflight = preflightRestore(dump);
  if (!preflight.ok) return preflight;

  // Dateien vollstaendig in einen Temp-Bereich (gleiches Dateisystem wie die
  // Ablage, aber ausserhalb davon) kopieren und dort pruefen. Erst wenn ALLE
  // Dateien geprueft sind, wird die Datenbanktransaktion geoeffnet.
  const storageParent = path.dirname(dmsStorageDir());
  fs.mkdirSync(storageParent, { recursive: true }); // CI/frische Installation: Parent kann fehlen
  let stagedDir = null;
  let snapshotDir = null;
  let entries = [];
  let client = null;
  let locked = false;
  let snapshot = [];
  let rollbackFailed = false;
  let transactionStarted = false;
  let lockRejected = false;
  let safetyBackup = null;
  let committed = false;
  let crash = null; // nur für Tests: simulierter Absturz (siehe __testCrashAfter)
  try {
    // Verbindliche Sperre gegen parallele Restores (auch ueber mehrere
    // Prozesse): beide nutzen denselben Marker wwp_restore_state (id=1).
    client = await pool.connect();
    locked = await acquireRestoreLock(client);
    if (!locked) {
      lockRejected = true;
      throw new Error('Eine andere Wiederherstellung läuft bereits (Restore-Sperre). Bitte kurz warten und erneut versuchen.');
    }

    // Reste eines vorherigen harten Absturzs vorher klären: sonst würden
    // Sicherheitsbackup/neuer Restore auf einem inkonsistenten Stand arbeiten.
    const recovery = await recoverInterruptedRestore(pool);
    if (recovery.errors.length > 0) {
      return { ok: false, error: `Absturz-Recovery unvollständig, nichts geändert: ${recovery.errors.join('; ')}` };
    }

    // Sicherheitsbackup des aktuellen Stands, damit ein Einspielen rueckgaengig ist.
    safetyBackup = createSafetyBackup ? (await createBackup(pool)).name : null;

    // Staging-Verzeichnis erst NACH der Recovery: ein frisches, noch leeres
    // Verzeichnis wuerde von der Recovery als "Restore ohne Journal" fuer
    // gelten und wuerde gleich wieder geloescht.
    stagedDir = fs.mkdtempSync(path.join(storageParent, '.wwp-restore-'));
    snapshotDir = path.join(stagedDir, 'snapshot');
    fs.mkdirSync(snapshotDir, { recursive: true, mode: 0o700 });
    entries = preflight.entries.map((entry, index) => ({ ...entry, index }));
    const dmsFileCount = entries.filter((entry) => entry.kind === 'dms').length;
    const wachbuchFileCount = entries.length - dmsFileCount;

    for (const entry of entries) {
      const staged = path.join(stagedDir, String(entry.index));
      fs.writeFileSync(staged, entry.buffer, { mode: 0o600 });
    }
    verifyStaged(stagedDir, entries);
    snapshot = snapshotTargets(entries, snapshotDir);

    try {
      // Wie applyStatePatch: die Anwendung verwendet einen anderen Pool als
      // pg_dump-aehnliche Werkzeuge. Sitzungsweite Einstellungen werden explizit
      // gesetzt, damit die Transaktion sicher committet wird.
      await client.query('BEGIN');
      transactionStarted = true;
      // Append-only-Trigger nur für die Dauer dieser Transaktion aussetzen;
      // bei Abbruch rollen sie zurück, bei Erfolg werden sie nach dem TRUNCATE
      // wieder aktiviert.
      await setAppendOnlyTriggersEnabled(client, false);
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
        throw new Error(`Backup unvollständig: es fehlen Tabellen (${missingTables.slice(0, 5).join(', ')}${missingTables.length > 5 ? ' …' : ''}). Es wurde nichts geändert.`);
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
        throw new Error(`Backup passt nicht zur Installation: Pflichtspalten fehlen (${missingColumns.slice(0, 3).map((c) => `${c.table_name}.${c.column_name}`).join(', ')}). Es wurde nichts geändert.`);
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
      // Ab hier sind alle Insert-Daten gesetzt. Die Append-only-Trigger
      // bleiben bis zum Ende der Transaktion ausgesetzt (die Kette wird im
      // selben Durchlauf wiederhergestellt), danach werden sie aktiviert und
      // die Kette geprueft - erst dann darf committet werden.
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
      // Identitaetsspalten (GENERATED ALWAYS AS IDENTITY) im Backup explizit
      // ueberschreiben: sonst schlaegt der Insert mit
      // "cannot insert a non-DEFAULT value into column seq" fehl (z. B.
      // time_tracking_quarantine_audit.seq), obwohl die Werte im Dump
      // stichhaltig sind und die Kette deren Reihenfolge braucht.
      const identityTables = new Set((await client.query(
        "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND is_identity='YES'"
      )).rows.map((r) => r.table_name));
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
            `INSERT INTO public."${table}" (${columns.map((c) => `"${c}"`).join(',')})${identityTables.has(table) ? ' OVERRIDING SYSTEM VALUE' : ''} VALUES (${placeholders})`,
            columns.map((c) => row[c]));
          restored += 1;
        }
      }
      // Append-only-Trigger wieder aktivieren (Verhindern von späterem
      // UPDATE/DELETE/TRUNCATE) und die Quarantaene-Audit-Kette pruefen.
      await setAppendOnlyTriggersEnabled(client, true);
      await verifyRestoredQuarantineAudit(client);
      // Sequence-Werte nachziehen, sonst kollidieren neue Datensaetze mit alten IDs.
      // Zielgerichtet: nur tatsaechliche Serial-/Identity-Spalten mit passender
      // Sequenz UND numerischem Typ werden gesetzt. Tabellen ohne id/Sequenz
      // (z. B. Text-PK, Verweis-Tabelle) werden uebersprungen, statt die
      // Transaktion per setval(NULL) abzubrechen. Frueher lief hier z. B.
      // "COALESCE types text and integer cannot be matched" (Text-id) oder
      // "column \"id\" does not exist" (Tabelle ohne id) - nur per Savepoint
      // versteckt, das COMMIT war dann gefaehrdet.
      const serialColumns = (await client.query(
        `SELECT table_name, column_name, data_type
         FROM information_schema.columns
         WHERE table_schema='public'
           AND table_name = ANY($1::text[])
           AND data_type IN ('integer','bigint')
           AND (is_identity = 'YES' OR column_default ~* 'nextval')`,
        [toClear]
      )).rows;
      for (const { table_name, column_name } of serialColumns) {
        await client.query('SAVEPOINT seq');
        try {
          const sequence = (await client.query(
            `SELECT pg_get_serial_sequence($1, $2) AS seq`,
            [`public."${table_name}"`, column_name]
          )).rows[0]?.seq;
          if (!sequence) {
            await client.query('RELEASE SAVEPOINT seq');
            continue;
          }
          const quotedColumn = `"${String(column_name).replace(/"/g, '""')}"`;
          await client.query(
            `SELECT setval($1::regclass, GREATEST(COALESCE((SELECT MAX(${quotedColumn}) FROM public."${table_name}"), 1), 1))`,
            [sequence]
          );
          await client.query('RELEASE SAVEPOINT seq');
        } catch (_) {
          await client.query('ROLLBACK TO SAVEPOINT seq');
        }
      }

      // Ab hier: Dateien dauerhaft einspielen (nach der Vorpruefung, vor dem
      // Commit). ZUERST das Journal (Snapshot + Token) schreiben, damit ein
      // harter Absturz nach dem Swap durch die Recovery rekonstruierbar ist.
      const restoreToken = crypto.randomUUID();
      writeRestoreJournal(stagedDir, {
        version: 1,
        token: restoreToken,
        entries: entries.map((e) => ({ index: e.index, name: e.name, sha256: e.sha256 })),
        snapshot
      });
      swapFiles(stagedDir, entries);
      verifyTargets(entries);

      if (__testCrashAfter === 'swap') {
        crash = 'swap';
        throw new Error('__TEST_CRASH_AFTER_SWAP');
      }

      // Commit-Marker im selben Commit wie die Daten: der Marker ist der
      // Beweis, dass der neue Stand aktiv ist. Nach dem Commit gibt es keine
      // Datei-Operation mehr, die einen Teil-Zustand (neue DB, alte Dateien)
      // erzeugen koennte.
      await upsertRestoreMarker(client, restoreToken);
      await client.query('COMMIT');
      committed = true;

      if (__testCrashAfter === 'commit') {
        crash = 'commit';
        throw new Error('__TEST_CRASH_AFTER_COMMIT');
      }
      console.log('[backup] Restore abgeschlossen:', restored, 'Zeilen,', entries.length, 'Dokumentdateien');
      return { ok: true, restored, safetyBackup, dmsFiles: { restored: dmsFileCount, failed: [] }, wachbuchFiles: { restored: wachbuchFileCount, failed: [] } };
    } catch (error) {
      // Nur VOR dem Commit zurueckspielen: Nach einem erfolgreichen Commit
      // waere ein Datei-Rollback den neuen DB-Stand mit alten Dateien
      // kombinieren. Ein simulierter Absturz nach dem Swap laesst die Dateien
      // bewusst neu (die Recovery uebernimmt abhaengig vom Marker).
      if (transactionStarted && !committed) {
        await client.query('ROLLBACK').catch(() => {});
        // Nach einem simulierten Absturz vor dem Swap werden die Dateien
        // bewusst nicht zurueckgerollt (uebernimmt die Recovery); die
        // Datenbanktransaktion trotzdem immer beenden, sonst leakt der
        // Pool-Client eine offene Transaktion.
        if (crash !== 'swap') {
          try {
            rollbackTargets(snapshot, stagedDir, entries);
          } catch (rollbackError) {
            // Der Rollback ist unvollstaendig: Journal/Snapshot MUESSEN erhalten
            // bleiben, sonst waesse der fehlgeschlagene Zustand unwiederbringlich
            // sein (die Dateien waren bereits teilweise ausgewechselt).
            rollbackFailed = true;
            throw new Error(`${error.message} | Rollback der Dokumentdateien nicht vollständig: ${rollbackError.message}`);
          }
        }
      }
      throw error;
    }
  } catch (error) {
    if (lockRejected) {
      return { ok: false, error: error.message };
    }
    if (crash) {
      return {
        ok: false, crash: true, partial: false, restored: 0, safetyBackup,
        error: `Test: simulierter Absturz nach "${crash}" (DB/Dateien wie nach diesem Schritt; Recovery mit recoverInterruptedRestore aufrufen)`
      };
    }
    if (rollbackFailed) {
      // Der Fehler ist der fehlgeschlagene Rollback: Journal/Snapshot bleiben
      // bewusst im Staging-Verzeichnis (nicht loeschen!) und werden im Fehler
      // genannt, damit die erneute Recovery sie findet.
      return {
        ok: false, partial: false, restored: 0, safetyBackup, journalDir: stagedDir,
        error: `Wiederherstellung abgebrochen: Rollback der Dokumentdateien nicht vollständig. Die ursprünglichen Dateien wurden nicht vollständig wiederhergestellt; Journal und Snapshot bleiben unter ${stagedDir} erhalten (Recovery kann erneut versuchen). ${error.message}`
      };
    }
    const message = String(error.message || error).slice(0, 300);
    console.error('[backup] Restore-Fehler:', error.stack || error);
    const isFileProblem = /Dokumentdatei|Datei|Prüfsumme|Base64|Zielpfad/.test(message);
    return {
      ok: false,
      crash: false,
      partial: false,
      restored: 0,
      safetyBackup,
      error: committed
        ? `Die Datenbank wurde committet und die Dateien sind bereits eingespielt; der Fehler trat erst nach dem Commit auf: ${message}`
        : isFileProblem
          ? `Wiederherstellung abgebrochen (vor dem Commit): die ursprünglichen Dokumentdateien wurden wiederhergestellt, die Datenbank wurde nicht geändert: ${message}`
          : `Einspielen abgebrochen (vor dem Commit, nichts geändert): ${message}`
    };
  } finally {
    // Verbindung immer freigeben (auch bei einer abgelehnten Sperre vor dem
    // inneren Block) und die Restore-Sperre auf dieser Verbindung lösen.
    if (client) {
      if (locked) await client.query('SELECT pg_advisory_unlock($1::int, $2::int)', RESTORE_LOCK_KEYS).catch(() => {});
      client.release();
    }
    // Bei fehlgeschlagenem Rollback bleibt das Staging-Verzeichnis (Journal
    // + Snapshot) erhalten - es ist der einzige Weg zur erneuten Wiederherstellung.
    if (stagedDir && !crash && !rollbackFailed) fs.rmSync(stagedDir, { recursive: true, force: true });
  }
}

module.exports = { createBackup, listBackups, readBackup, deleteBackup, restoreBackup, saveUploadedBackup, storageTarget, wachbuchStorageDir, BACKUP_DIR, RETENTION_DAYS, recoverInterruptedRestore, RESTORE_LOCK_KEYS };
