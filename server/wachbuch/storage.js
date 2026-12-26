// Dateiablage für das Online-Wachbuch.
//
// Dateien liegen außerhalb des Webroots, benannt per UUID (nichtOriginalname),
// mit SHA-256 und MIME-Erkennung am Inhalt. Der Originalname bleibt nur Metadaten.
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const TEST_STORAGE_DIR = '/tmp/wachbuch-test-storage';
const PRODUCTION_STORAGE_DIR = path.join(process.env.HOME || '/home/xonni', '.local', 'share', 'wachtwerk', 'wachbuch');

function storageDir() {
  return path.resolve(process.env.WACHBUKH_STORAGE_DIR || (process.env.NODE_ENV === 'production' ? PRODUCTION_STORAGE_DIR : TEST_STORAGE_DIR));
}

const STORAGE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]{1,8})?$/;

function targetPath(storageName) {
  if (!STORAGE_NAME.test(String(storageName))) throw new Error('Ungültiger Dateiname');
  const target = path.resolve(storageDir(), String(storageName).slice(0, 2), storageName);
  if (!target.startsWith(storageDir() + path.sep)) throw new Error('Zielpfad außerhalb der Wachbuch-Ablage');
  return target;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function detectMime(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  return null;
}

function extensionFor(mimeType) {
  return {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'application/pdf': '.pdf'
  }[mimeType] || '';
}

function safeOriginalName(value) {
  const base = path.basename(String(value || '').replace(/\\/g, '/')).trim();
  return base.slice(0, 240) || 'datei';
}

async function storeAttachment({ buffer, originalName, mimeType, kind = 'file', entityType, entityId, uploadedBy }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Leere Datei');
  if (buffer.length > 20 * 1024 * 1024) throw new Error('Datei zu groß (max. 20 MB)');
  const detected = detectMime(buffer);
  if (!detected) throw new Error('Nicht unterstützter Dateityp (erlaubt: JPG, PNG, WEBP, PDF)');
  const storageName = crypto.randomUUID() + extensionFor(detected);
  const target = targetPath(storageName);
  await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fsp.writeFile(temp, buffer, { mode: 0o600 });
  await fsp.rename(temp, target);
  return {
    storageName,
    originalName: safeOriginalName(originalName),
    mimeType: detected,
    sizeBytes: buffer.length,
    sha256: sha256(buffer),
    kind,
    entityType,
    entityId,
    uploadedBy
  };
}

async function removeAttachment(storageName) {
  try {
    await fsp.unlink(targetPath(storageName));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function sendAttachment(res, row, { inline = null } = {}) {
  const target = targetPath(row.storage_name);
  const stat = await fsp.stat(target);
  // Integritaetspruefung: die Datei muss exakt zur gespeicherten SHA-256-
  // Pruefsumme passen. Beschaedigte/veraenderte Dateien werden nicht
  // ausgeliefert (Fehler mit code attachment_integrity).
  const buffer = await fsp.readFile(target);
  const actualSha = sha256(buffer);
  if (!row.sha256 || actualSha !== row.sha256) {
    const error = new Error('Anhang beschädigt – Prüfsumme stimmt nicht');
    error.code = 'attachment_integrity';
    throw error;
  }
  const inlineImage = row.mime_type?.startsWith('image/');
  const disposition = inline !== null ? inline : inlineImage;
  const asciiName = row.original_name.replace(/[\r\n"\\]/g, '_').slice(0, 200);
  res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
  res.setHeader('Content-Length', stat.size);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `${disposition ? 'inline' : 'attachment'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(row.original_name)}`);
  res.end(buffer);
}

module.exports = { storageDir, storeAttachment, removeAttachment, sendAttachment, detectMime, targetPath };