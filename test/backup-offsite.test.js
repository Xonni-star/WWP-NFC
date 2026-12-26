'use strict';

// P1-4: Externe Offsite-Sicherung - Verschluesselung, S3-Upload mit
// Verifikation, Fehlerfaelle, Wiederherstellung aus externer Sicherung,
// Status "nicht konfiguriert" ohne erfundene Erfolge. Tests gegen einen
// lokalen S3-kompatiblen Mock (kein echter Speicher, keine echten Secrets).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const offsite = require('../server/backup-offsite');

const KEY_HEX = crypto.randomBytes(32).toString('hex');
const OTHER_KEY = crypto.randomBytes(32).toString('hex');

function startMockS3({ behavior = 'ok' } = {}) {
  const objects = new Map();
  const seen = [];
  const state = { behavior };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const key = decodeURIComponent(req.url.split('?')[0]);
      seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization || '', payloadHash: req.headers['x-amz-content-sha256'] || '' });
      const mode = state.behavior;
      if (mode === 'abort') { req.socket.destroy(); return; }
      if (!/^AWS4-HMAC-SHA256 Credential=/.test(req.headers.authorization || '')) {
        res.writeHead(403); res.end('access denied'); return;
      }
      if (mode === 'bad-credentials' && req.method === 'PUT') { res.writeHead(403); res.end('InvalidAccessKeyId'); return; }
      if (req.method === 'PUT') {
        if (mode === 'truncate') objects.set(key, body.subarray(0, Math.max(1, body.length - 10)));
        else if (mode === 'corrupt') { const b = Buffer.from(body); b[b.length - 1] ^= 0xff; objects.set(key, b); }
        else objects.set(key, body);
        res.writeHead(200, { etag: '"mock"' }); res.end();
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const found = objects.get(key);
        if (!found) { res.writeHead(404); res.end('NoSuchKey'); return; }
        if (mode === 'drop-on-get') { req.socket.destroy(); return; }
        if (req.method === 'HEAD') { res.writeHead(200, { 'content-length': found.length }); res.end(); return; }
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': found.length });
        res.end(found);
        return;
      }
      res.writeHead(405); res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        objects, seen, state,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

function envFor(mock, extra = {}) {
  return {
    OFFSITE_S3_ENDPOINT: mock.url,
    OFFSITE_S3_REGION: 'eu-central-1',
    OFFSITE_S3_BUCKET: 'wwp-backups',
    OFFSITE_S3_ACCESS_KEY: 'test-access-key',
    OFFSITE_S3_SECRET_KEY: 'test-secret-key',
    OFFSITE_S3_PREFIX: 'wachtwerk',
    OFFSITE_BACKUP_KEY: KEY_HEX,
    ...extra
  };
}

function fakePool() {
  const runs = [];
  let id = 0;
  return {
    runs,
    async query(sql, params = []) {
      if (/INSERT INTO backup_offsite_runs/i.test(sql)) { id += 1; runs.push({ id, fields: {} }); return { rows: [{ id }] }; }
      if (/UPDATE backup_offsite_runs SET/i.test(sql)) {
        const row = runs.find((r) => r.id === params[0]);
        const sets = [...sql.matchAll(/(\w+)=\$(\d+)/g)];
        for (const m of sets) row.fields[m[1]] = params[Number(m[2]) - 1];
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
}

function minimalBackupBuffer(marker = 'original') {
  const dump = {
    format: 'wwp-db-backup-v1',
    createdAt: '2026-12-26T20:00:00.000Z',
    marker,
    tables: { users: { columns: { id: 'text' }, rows: [] } }
  };
  return zlib.gzipSync(Buffer.from(JSON.stringify(dump)));
}

test('nicht konfiguriert: keine Erfolgsmeldung, fehlende Variablen werden genannt (ohne Werte)', async () => {
  const status = offsite.configStatus({});
  assert.equal(status.configured, false);
  assert.deepEqual(status.missing.sort(), ['OFFSITE_BACKUP_KEY', 'OFFSITE_S3_ACCESS_KEY', 'OFFSITE_S3_BUCKET', 'OFFSITE_S3_ENDPOINT', 'OFFSITE_S3_SECRET_KEY'].sort());
  assert.equal(JSON.stringify(status).includes('test-secret'), false);
  const pool = fakePool();
  const result = await offsite.uploadBufferToOffsite(pool, minimalBackupBuffer(), { env: {} });
  assert.equal(result.status, 'not_configured');
  assert.equal(pool.runs.length, 0, 'ohne Konfiguration darf kein Lauf protokolliert/erfolgreich gemeldet werden');
  // Ungueltiger Schluessel (z. B. zu kurz) ist ebenfalls nicht konfiguriert.
  const badKey = offsite.configStatus({ OFFSITE_S3_ENDPOINT: 'https://s3.example.test', OFFSITE_S3_BUCKET: 'b', OFFSITE_S3_ACCESS_KEY: 'a', OFFSITE_S3_SECRET_KEY: 's', OFFSITE_BACKUP_KEY: 'zu-kurz' });
  assert.equal(badKey.configured, false);
  assert.ok(badKey.missing.some((m) => m.includes('OFFSITE_BACKUP_KEY')));
});

test('Verschluesselung: AES-256-GCM Roundtrip; falscher Schluessel und Manipulation werden erkannt', () => {
  const key = Buffer.from(KEY_HEX, 'hex');
  const other = Buffer.from(OTHER_KEY, 'hex');
  const plain = minimalBackupBuffer('geheim');
  const blob = offsite.encryptBackup(plain, key);
  assert.ok(blob.subarray(0, 8).equals(Buffer.from('WWPOFFS1')));
  assert.equal(blob.includes(Buffer.from('geheim')), false, 'Klartext darf nicht im Chiffrat stehen');
  assert.deepEqual(offsite.decryptBackup(blob, key), plain);
  assert.throws(() => offsite.decryptBackup(blob, other), /Entschlüsselung fehlgeschlagen/);
  const tampered = Buffer.from(blob); tampered[tampered.length - 1] ^= 0xff;
  assert.throws(() => offsite.decryptBackup(tampered, key), /Entschlüsselung fehlgeschlagen/);
  assert.throws(() => offsite.decryptBackup(Buffer.from('kein-format'), key), /Unbekanntes Offsite-Format/);
});

test('erfolgreicher Transfer: verschluesselt, verifiziert, protokolliert; Download + Wiederherstellung', async () => {
  const mock = await startMockS3();
  try {
    const pool = fakePool();
    const env = envFor(mock);
    const plain = minimalBackupBuffer('wiederherstellbar');
    const result = await offsite.uploadBufferToOffsite(pool, plain, { name: 'wachtwerk-backup-2026-12-26T20-00-00-000Z.json.gz', env });
    assert.equal(result.status, 'ok', JSON.stringify(result));
    assert.match(result.objectKey, /^wachtwerk\/wachtwerk-backup-2026-12-26T20-00-00-000Z-[0-9a-f]{8}\.wwpenc$/);
    assert.equal(pool.runs.length, 1);
    assert.equal(pool.runs[0].fields.status, 'ok');
    assert.equal(pool.runs[0].fields.object_key, result.objectKey);
    assert.equal(pool.runs[0].fields.sha256, result.sha256);
    // Jede S3-Anfrage traegt eine SigV4-Autorisierung und den Payload-Hash.
    for (const req of mock.seen) {
      assert.match(req.authorization, /^AWS4-HMAC-SHA256 Credential=test-access-key\/\d{8}\/eu-central-1\/s3\/aws4_request/);
      assert.match(req.payloadHash, /^[0-9a-f]{64}$/);
    }
    // Gespeichertes Objekt: Chiffrat (Magic), nicht der Klartext.
    const stored = [...mock.objects.values()][0];
    assert.ok(stored.subarray(0, 8).equals(Buffer.from('WWPOFFS1')));
    assert.equal(stored.includes(Buffer.from('wiederherstellbar')), false);

    // Wiederherstellung aus der externen Sicherung (Modul-Ebene):
    const downloaded = await offsite.downloadFromOffsite(result.objectKey, { env });
    assert.deepEqual(downloaded.buffer, plain);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wwp-offsite-restore-'));
    try {
      process.env.BACKUP_DIR = tmp;
      delete require.cache[require.resolve('../server/backup')];
      const backup = require('../server/backup');
      const saved = backup.saveUploadedBackup(downloaded.buffer);
      assert.equal(saved.tables, 1);
      const read = backup.readBackup(saved.name);
      assert.equal(read.dump.marker, 'wiederherstellbar');
      assert.equal(read.dump.format, 'wwp-db-backup-v1');
    } finally {
      delete process.env.BACKUP_DIR;
      delete require.cache[require.resolve('../server/backup')];
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } finally { await mock.close(); }
});

test('falsche Zugangsdaten: Upload scheitert, Lauf wird als failed protokolliert', async () => {
  const mock = await startMockS3({ behavior: 'bad-credentials' });
  try {
    const pool = fakePool();
    const result = await offsite.uploadBufferToOffsite(pool, minimalBackupBuffer(), { env: envFor(mock) });
    assert.equal(result.status, 'failed');
    assert.match(result.error, /HTTP 403/);
    assert.equal(pool.runs[0].fields.status, 'failed');
    assert.match(pool.runs[0].fields.error, /HTTP 403/);
  } finally { await mock.close(); }
});

test('Verbindungsabbruch: Transfer scheitert und wird als failed gemeldet', async () => {
  const mock = await startMockS3({ behavior: 'abort' });
  try {
    const pool = fakePool();
    const result = await offsite.uploadBufferToOffsite(pool, minimalBackupBuffer(), { env: envFor(mock) });
    assert.equal(result.status, 'failed');
    assert.equal(pool.runs[0].fields.status, 'failed');
  } finally { await mock.close(); }
});

test('beschaedigte Datei / falsche Pruefsumme beim Zuruecklesen: Verifikation scheitert', async () => {
  const mock = await startMockS3({ behavior: 'corrupt' });
  try {
    const pool = fakePool();
    const result = await offsite.uploadBufferToOffsite(pool, minimalBackupBuffer(), { env: envFor(mock) });
    assert.equal(result.status, 'failed');
    assert.match(result.error, /Prüfsumme/);
    assert.equal(pool.runs[0].fields.status, 'failed');
  } finally { await mock.close(); }
});

test('unvollstaendiger Upload wird durch Ruecklese-Verifikation erkannt', async () => {
  const mock = await startMockS3({ behavior: 'truncate' });
  try {
    const pool = fakePool();
    const result = await offsite.uploadBufferToOffsite(pool, minimalBackupBuffer(), { env: envFor(mock) });
    assert.equal(result.status, 'failed');
    assert.equal(pool.runs[0].fields.status, 'failed');
  } finally { await mock.close(); }
});

test('wiederholte Sicherung ueberschreibt keine vorhandenen Objekte', async () => {
  const mock = await startMockS3();
  try {
    const pool = fakePool();
    const env = envFor(mock);
    const name = 'wachtwerk-backup-2026-12-26T20-10-00-000Z.json.gz';
    const a = await offsite.uploadBufferToOffsite(pool, minimalBackupBuffer('eins'), { name, env });
    const b = await offsite.uploadBufferToOffsite(pool, minimalBackupBuffer('zwei'), { name, env });
    assert.equal(a.status, 'ok');
    assert.equal(b.status, 'ok');
    assert.notEqual(a.objectKey, b.objectKey);
    assert.equal(mock.objects.size, 2);
    assert.deepEqual(await offsite.downloadFromOffsite(a.objectKey, { env }).then((r) => r.buffer), minimalBackupBuffer('eins'));
  } finally { await mock.close(); }
});

test('Doku/Status: Offsite ist ohne Konfiguration ausdruecklich "nicht konfiguriert" und nie erfolgreich', () => {
  const docs = fs.readFileSync(path.join(__dirname, '..', 'docs', 'PRODUCTION.md'), 'utf8');
  assert.match(docs, /OFFSITE_S3_ENDPOINT/);
  assert.match(docs, /OFFSITE_BACKUP_KEY/);
  assert.match(docs, /nicht konfiguriert/i);
  const envExample = fs.readFileSync(path.join(__dirname, '..', '.env.production.example'), 'utf8');
  assert.match(envExample, /OFFSITE_S3_ENDPOINT/);
  const index = fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');
  assert.match(index, /\/api\/admin\/backup\/offsite\/status/);
  assert.match(index, /status === 'not_configured'\) return res\.status\(503\)/);
});
