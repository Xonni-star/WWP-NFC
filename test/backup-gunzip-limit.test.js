'use strict';

// P2-9A: Entpackgrenze gegen gzip-Bomben im Backup-Modul.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

function freshBackupModule(dir) {
  process.env.BACKUP_DIR = dir;
  process.env.BACKUP_MAX_UNCOMPRESSED_MB = '1';
  for (const key of Object.keys(require.cache)) {
    if (key.endsWith(`${path.sep}server${path.sep}backup.js`)) delete require.cache[key];
  }
  return require('../server/backup');
}

test('entpackt zu grosse Backups werden kontrolliert abgewiesen (gzip-Bombe)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwp-backup-limit-'));
  try {
    const backup = freshBackupModule(dir);
    // 2 MB Nullen -> komprimiert nur wenige KB, entpackt ueber der 1-MB-Grenze.
    const bomb = zlib.gzipSync(Buffer.alloc(2 * 1024 * 1024, 0x20));
    assert.ok(bomb.length < 100 * 1024);
    let error = null;
    try { backup.saveUploadedBackup(bomb); } catch (err) { error = err; }
    assert.ok(error, 'zu grosses Backup muss abgelehnt werden');
    assert.equal(error.code, 'backup_too_large');
    assert.match(error.message, /zu groß/);
    // Es darf nichts gespeichert worden sein.
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readBackup liefert bei zu grossem Archiv null statt Speicher zu sprengen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwp-backup-limit-'));
  try {
    const backup = freshBackupModule(dir);
    const name = 'wachtwerk-backup-2026-12-26T10-00-00-000Z.json.gz';
    fs.writeFileSync(path.join(dir, name), zlib.gzipSync(Buffer.alloc(2 * 1024 * 1024, 0x20)));
    assert.equal(backup.readBackup(name), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
