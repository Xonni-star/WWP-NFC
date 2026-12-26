'use strict';

// P1-3: Wachbuch-Anhaenge muessen im Docker-Produktionsbetrieb auf dem
// dauerhaften Volume /data liegen (read-only-Root-Dateisystem) und nicht im
// Standardpfad unter $HOME bzw. /tmp. DMS- und Wachbuch-Ablage sind getrennte
// Ordner auf demselben Volume; Storage und Backup muessen denselben Ordner
// verwenden.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const compose = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
const composeProd = fs.readFileSync(path.join(ROOT, 'docker-compose.prod.yml'), 'utf8');
const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');

function envValue(yaml, name) {
  const match = new RegExp(`^\\s*${name}:\\s*(\\S+)\\s*$`, 'm').exec(yaml);
  return match ? match[1] : null;
}

test('Compose setzt einen persistenten Wachbuch-Pfad unter /data', () => {
  assert.equal(envValue(compose, 'WACHBUKH_STORAGE_DIR'), '/data/wachbuch');
  assert.equal(envValue(compose, 'DMS_STORAGE_DIR'), '/data/dms');
  assert.equal(envValue(compose, 'BACKUP_DIR'), '/data/backups');
  // Wachbuch und DMS sind getrennte Ordner, beide unter demselben Volume.
  assert.notEqual(envValue(compose, 'WACHBUKH_STORAGE_DIR'), envValue(compose, 'DMS_STORAGE_DIR'));
  assert.match(compose, /-\s*wwp_data:\/data/);
  // Das Volume wird auch im Produktions-Override gemountet.
  assert.match(composeProd, /-\s*wwp_data:\/data/);
});

test('Produktions-Override haelt das read-only-Dateisystem und die Rechtebeschraenkung', () => {
  assert.match(composeProd, /read_only:\s*true/);
  assert.match(composeProd, /-\s*\/tmp/);
  assert.match(composeProd, /no-new-privileges:true/);
  assert.match(composeProd, /cap_drop:\s*\n\s*-\s*ALL/);
  // Kein pauschales Beschreibbar-Machen des Root-Dateisystems.
  assert.doesNotMatch(composeProd, /read_only:\s*false/);
});

test('Container laeuft als nicht-root-Benutzer node', () => {
  assert.match(dockerfile, /^USER node\s*$/m);
});

test('Storage verwendet WACHBUKH_STORAGE_DIR und der Backup-Pfad passt dazu', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwp-wb-docker-'));
  const previous = process.env.WACHBUKH_STORAGE_DIR;
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.WACHBUKH_STORAGE_DIR = path.join(dir, 'data', 'wachbuch');
  process.env.NODE_ENV = 'production';
  try {
    // Frische Module, damit die Pfadberechnung mit der neuen Umgebung laeuft.
    for (const key of Object.keys(require.cache)) {
      if (key.includes(`${path.sep}server${path.sep}wachbuch${path.sep}storage.js`) || key.endsWith(`${path.sep}server${path.sep}backup.js`)) {
        delete require.cache[key];
      }
    }
    const storage = require('../server/wachbuch/storage');
    const backup = require('../server/backup');
    assert.equal(storage.storageDir(), path.resolve(process.env.WACHBUKH_STORAGE_DIR));
    assert.equal(backup.wachbuchStorageDir(), storage.storageDir());
  } finally {
    if (previous === undefined) delete process.env.WACHBUKH_STORAGE_DIR; else process.env.WACHBUKH_STORAGE_DIR = previous;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousNodeEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Anhang liegt im persistenten Ordner und ist nach Neustart-Aufloesung noch lesbar', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwp-wb-docker-'));
  const previous = process.env.WACHBUKH_STORAGE_DIR;
  process.env.WACHBUKH_STORAGE_DIR = path.join(dir, 'data', 'wachbuch');
  try {
    const storage = require('../server/wachbuch/storage');
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('docker-wachbuch-persistenz-test')
    ]);
    const meta = await storage.storeAttachment({
      buffer: png, originalName: 'uebergabe.png', mimeType: 'image/png',
      entityType: 'entry', entityId: 'entry-1', uploadedBy: 'u1'
    });
    const target = storage.targetPath(meta.storageName);
    assert.ok(target.startsWith(path.join(dir, 'data', 'wachbuch') + path.sep));
    assert.ok(fs.existsSync(target));
    // "Neuer Container": Pfad wird nur aus der Konfiguration neu aufgeloest.
    delete require.cache[require.resolve('../server/wachbuch/storage')];
    const fresh = require('../server/wachbuch/storage');
    assert.equal(fresh.storageDir(), path.resolve(dir, 'data', 'wachbuch'));
    assert.deepEqual(fs.readFileSync(fresh.targetPath(meta.storageName)), png);
  } finally {
    if (previous === undefined) delete process.env.WACHBUKH_STORAGE_DIR; else process.env.WACHBUKH_STORAGE_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
