// Externe (Offsite-)Zweitkopie: verschluesselter Upload des vollstaendigen
// App-Backups in einen S3-kompatiblen Objektspeicher.
//
// Grundsaetze:
//  - Konfiguration ausschliesslich ueber Umgebungsvariablen, keine
//    eingebauten Zugangsdaten; ohne vollstaendige Konfiguration ist der Status
//    "nicht konfiguriert" und es wird nichts als Erfolg gemeldet.
//  - Verschlüsselung VOR dem Upload mit AES-256-GCM und eigenem Schluessel
//    (OFFSITE_BACKUP_KEY, 32 Byte als Hex oder Base64) - der Speicher sieht
//    nur Chiffrat (Format: Magic 'WWPOFFS1' + IV(12) + Tag(16) + Chiffrat).
//  - S3-Anbindung ohne SDK: HTTP PUT/GET/HEAD mit AWS-Signatur Version 4.
//  - Nach dem Upload wird das Objekt zurueckgelesen, die Prüfsumme verglichen
//    und die Entschluesselung geprueft; erst dann gilt der Lauf als ok.
//  - Jeder Lauf wird in backup_offsite_runs protokolliert (Migration 016).
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');

const MAGIC = Buffer.from('WWPOFFS1');

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function decodeKey(raw) {
  const text = String(raw || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, 'hex');
  try {
    const buf = Buffer.from(text, 'base64');
    if (buf.length === 32) return buf;
  } catch (_) { /* ungueltig */ }
  throw new Error('OFFSITE_BACKUP_KEY muss 32 Byte als Hex (64 Zeichen) oder Base64 sein.');
}

// Liest die Konfiguration. Enthaelt Secrets - niemals direkt an Clients geben
// (dafuer configStatus()).
function readConfig(env = process.env) {
  const endpoint = String(env.OFFSITE_S3_ENDPOINT || '').trim().replace(/\/+$/, '');
  const region = String(env.OFFSITE_S3_REGION || 'us-east-1').trim() || 'us-east-1';
  const bucket = String(env.OFFSITE_S3_BUCKET || '').trim();
  const accessKey = String(env.OFFSITE_S3_ACCESS_KEY || '').trim();
  const secretKey = String(env.OFFSITE_S3_SECRET_KEY || '').trim();
  const prefix = String(env.OFFSITE_S3_PREFIX || 'wachtwerk-backups').trim().replace(/^\/+|\/+$/g, '');
  const rawKey = String(env.OFFSITE_BACKUP_KEY || '').trim();
  const missing = [];
  if (!endpoint) missing.push('OFFSITE_S3_ENDPOINT');
  if (!bucket) missing.push('OFFSITE_S3_BUCKET');
  if (!accessKey) missing.push('OFFSITE_S3_ACCESS_KEY');
  if (!secretKey) missing.push('OFFSITE_S3_SECRET_KEY');
  if (!rawKey) missing.push('OFFSITE_BACKUP_KEY');
  let url = null;
  let endpointError = null;
  if (endpoint) {
    try {
      url = new URL(endpoint);
      if (!['http:', 'https:'].includes(url.protocol)) endpointError = 'OFFSITE_S3_ENDPOINT muss http(s) sein';
      else if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') endpointError = 'OFFSITE_S3_ENDPOINT muss in Produktion https sein';
    } catch (_) { endpointError = 'OFFSITE_S3_ENDPOINT ist ungueltig'; }
  }
  let keyBuf = null;
  let keyError = null;
  if (rawKey) {
    try { keyBuf = decodeKey(rawKey); } catch (error) { keyError = error.message; }
  }
  const configured = missing.length === 0 && !endpointError && !keyError;
  return { configured, missing, endpoint, url, endpointError, region, bucket, accessKey, secretKey, prefix, backupKey: keyBuf, keyError };
}

// Status ohne Secrets: nur ob konfiguriert und welche Variablen fehlen/fehlerhaft sind.
function configStatus(env = process.env) {
  const cfg = readConfig(env);
  const problems = [...cfg.missing];
  if (cfg.endpointError) problems.push('OFFSITE_S3_ENDPOINT (ungültig)');
  if (cfg.keyError) problems.push('OFFSITE_BACKUP_KEY (ungültig)');
  return { configured: cfg.configured, missing: problems };
}

function encryptBackup(buffer, keyBuf) {
  if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== 32) throw new Error('Ungültiger Offsite-Schlüssel');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  const ciphertext = Buffer.concat([cipher.update(buffer), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}

function decryptBackup(blob, keyBuf) {
  if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== 32) throw new Error('Ungültiger Offsite-Schlüssel');
  if (!Buffer.isBuffer(blob) || blob.length < MAGIC.length + 12 + 16 + 1 || !blob.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Unbekanntes Offsite-Format');
  }
  const iv = blob.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = blob.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const ciphertext = blob.subarray(MAGIC.length + 28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (_) {
    throw new Error('Offsite-Entschlüsselung fehlgeschlagen (falscher Schlüssel oder beschädigte Datei)');
  }
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function uriEncode(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function amzDate(now = new Date()) {
  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return { amz: iso, day: iso.slice(0, 8) };
}

// Signiert eine S3-Anfrage (Pfad-Stil: /<bucket>/<key>) und schickt sie.
// Rueckgabe { statusCode, headers, body } (body als Buffer).
function s3Request(cfg, method, objectKey, body, { env = process.env, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!cfg.configured || !cfg.url) return reject(new Error('Offsite-Speicher ist nicht konfiguriert'));
    const url = cfg.url;
    const canonicalUri = `/${uriEncode(cfg.bucket)}/${String(objectKey).split('/').map(uriEncode).join('/')}`;
    const payload = Buffer.isBuffer(body) ? body : Buffer.alloc(0);
    const payloadHash = sha256Hex(payload);
    const { amz, day } = amzDate();
    const hostHeader = url.host;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
    const canonicalHeaders = `host:${hostHeader}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amz}\n`;
    const canonicalRequest = [method.toUpperCase(), canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const scope = `${day}/${cfg.region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amz, scope, sha256Hex(canonicalRequest)].join('\n');
    const kDate = hmac(`AWS4${cfg.secretKey}`, day);
    const kRegion = hmac(kDate, cfg.region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = hmac(kSigning, stringToSign).toString('hex');
    const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      method: method.toUpperCase(),
      path: url.pathname.replace(/\/+$/, '') + canonicalUri,
      headers: {
        host: hostHeader,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amz,
        authorization,
        ...(payload.length ? { 'content-length': payload.length } : {})
      },
      timeout: timeoutMs
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung beim Offsite-Transfer')));
    req.on('error', reject);
    if (payload.length) req.write(payload);
    req.end();
  });
}

async function recordRun(pool, runId, fields) {
  const keys = Object.keys(fields);
  const sets = keys.map((k, i) => `${k}=$${i + 2}`).join(', ');
  await pool.query(`UPDATE backup_offsite_runs SET ${sets}, finished_at=now() WHERE id=$1`, [runId, ...keys.map((k) => fields[k])]);
}

// Laedt ein fertiges Backup (gzip-Buffer) verschluesselt hoch und verifiziert
// den Upload durch Zuruecklesen + Pruefsumme + Entschluesselung.
async function uploadBufferToOffsite(pool, plainBuffer, { name = `wachtwerk-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json.gz`, env = process.env } = {}) {
  const cfg = readConfig(env);
  if (!cfg.configured) return { status: 'not_configured', missing: configStatus(env).missing };
  if (!Buffer.isBuffer(plainBuffer) || !plainBuffer.length) return { status: 'failed', error: 'Kein Backup-Inhalt für den Offsite-Upload.' };
  const started = await pool.query("INSERT INTO backup_offsite_runs (status) VALUES ('running') RETURNING id");
  const runId = started.rows[0].id;
  try {
    const plainSha = sha256Hex(plainBuffer);
    const blob = encryptBackup(plainBuffer, cfg.backupKey);
    const blobSha = sha256Hex(blob);
    const objectKey = `${cfg.prefix}/${name.replace(/(\.json)?\.gz$/, '')}-${crypto.randomBytes(4).toString('hex')}.wwpenc`;
    const put = await s3Request(cfg, 'PUT', objectKey, blob, { env });
    if (put.statusCode < 200 || put.statusCode >= 300) {
      throw new Error(`Offsite-Upload fehlgeschlagen: HTTP ${put.statusCode}`);
    }
    // Nachweis: Objekt zuruecklesen, Pruefsumme vergleichen, entschluesseln.
    const got = await s3Request(cfg, 'GET', objectKey, undefined, { env });
    if (got.statusCode !== 200) throw new Error(`Offsite-Verifikation fehlgeschlagen: HTTP ${got.statusCode}`);
    if (sha256Hex(got.body) !== blobSha) throw new Error('Offsite-Verifikation fehlgeschlagen: Prüfsumme des gespeicherten Objekts weicht ab');
    const roundTrip = decryptBackup(got.body, cfg.backupKey);
    if (sha256Hex(roundTrip) !== plainSha) throw new Error('Offsite-Verifikation fehlgeschlagen: entschlüsseltes Backup weicht ab');
    await recordRun(pool, runId, { status: 'ok', object_key: objectKey, size_bytes: blob.length, sha256: blobSha });
    return { status: 'ok', runId, objectKey, sizeBytes: blob.length, sha256: blobSha, source: name, sourceSha256: plainSha };
  } catch (error) {
    const message = String(error && error.message ? error.message : error).slice(0, 500);
    await recordRun(pool, runId, { status: 'failed', error: message }).catch(() => {});
    return { status: 'failed', runId, error: message };
  }
}

// Erzeugt ein vollstaendiges App-Backup (DB + DMS + Wachbuch-Dateien) und
// laedt es verschluesselt in den Offsite-Speicher.
async function createAndUploadOffsiteBackup(pool, { env = process.env } = {}) {
  const cfg = readConfig(env);
  if (!cfg.configured) return { status: 'not_configured', missing: configStatus(env).missing };
  const backupModule = require('./backup');
  const created = await backupModule.createBackup(pool);
  const file = path.join(backupModule.BACKUP_DIR, created.name);
  const plain = fs.readFileSync(file);
  return uploadBufferToOffsite(pool, plain, { name: created.name, env });
}

// Laedt ein Objekt herunter und entschluesselt es (fuer Wiederherstellung).
async function downloadFromOffsite(objectKey, { env = process.env } = {}) {
  const cfg = readConfig(env);
  if (!cfg.configured) throw new Error('Offsite-Speicher ist nicht konfiguriert');
  const got = await s3Request(cfg, 'GET', objectKey, undefined, { env });
  if (got.statusCode !== 200) throw new Error(`Offsite-Download fehlgeschlagen: HTTP ${got.statusCode}`);
  const buffer = decryptBackup(got.body, cfg.backupKey);
  return { buffer, encryptedSha256: sha256Hex(got.body), plainSha256: sha256Hex(buffer) };
}

async function recentRuns(pool, limit = 20) {
  const table = await pool.query("SELECT to_regclass('public.backup_offsite_runs') AS t");
  if (!table.rows[0]?.t) return [];
  const { rows } = await pool.query(
    'SELECT id, started_at::text, finished_at::text, status, object_key, size_bytes, sha256, error FROM backup_offsite_runs ORDER BY id DESC LIMIT $1',
    [Math.min(Math.max(Number(limit) || 20, 1), 100)]
  );
  return rows;
}

module.exports = {
  MAGIC, sha256Hex, decodeKey, readConfig, configStatus, encryptBackup, decryptBackup,
  s3Request, uploadBufferToOffsite, createAndUploadOffsiteBackup, downloadFromOffsite, recentRuns
};
