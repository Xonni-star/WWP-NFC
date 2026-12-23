// Sichere Dokumentenablage fuer das DMS.
//
// Grundsaetze (siehe docs/DMS-ARCHITECTURE.md):
//  - Ablage AUSSERHALB des Webroots - es gibt keinen statischen Pfad zu den Dateien.
//  - Der Dateiname ist ein nicht erratbarer interner Bezeichner (UUID), der
//    Originalname steht nur in der Datenbank.
//  - Dateityp wird am INHALT erkannt (Magic Bytes), nicht an der Endung.
//  - SHA-256 wird beim Schreiben und bei jedem Lesen geprueft.
//  - Keine Dateiinhalte in Logs - nur Metadaten.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const STORAGE_DIR = process.env.DMS_STORAGE_DIR || path.join(process.env.HOME || '/home/xonni', '.local', 'share', 'wachtwerk', 'dms');

// Erlaubte Typen: Endung -> Inhaltssignatur. Ausfuehrbare Dateien sind nie erlaubt.
const ALLOWED = {
  pdf: { mime: 'application/pdf', magic: (b) => b.subarray(0, 5).toString() === '%PDF-' },
  png: { mime: 'image/png', magic: (b) => b[0] === 0x89 && b.subarray(1, 4).toString() === 'PNG' },
  jpg: { mime: 'image/jpeg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  jpeg: { mime: 'image/jpeg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  // Textformate haben keine Signatur - sie werden als UTF-8 ohne Steuerzeichen erkannt.
  txt: { mime: 'text/plain', magic: isPlainText },
  csv: { mime: 'text/csv', magic: isPlainText },
  // ZIP-basierte Office-Formate beginnen mit PK\x03\x04.
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: (b) => b[0] === 0x50 && b[1] === 0x4b },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: (b) => b[0] === 0x50 && b[1] === 0x4b },
  odt: { mime: 'application/vnd.oasis.opendocument.text', magic: (b) => b[0] === 0x50 && b[1] === 0x4b }
};

function isPlainText(buffer) {
  const sample = buffer.subarray(0, 4096);
  // Kein NUL-Byte, gueltiges UTF-8, keine Steuerzeichen ausser Tab/Zeilenumbruch.
  if (sample.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(sample); } catch { return false; }
  return !/[\x01-\x08\x0b\x0c\x0e-\x1f]/.test(sample.toString('latin1'));
}

// Prueft den Dateityp am Inhalt und liefert { ext, mime } oder null.
function detectType(originalName, buffer) {
  const ext = path.extname(String(originalName || '')).toLowerCase().replace('.', '');
  const entry = ALLOWED[ext];
  if (!entry) return null;                       // Endung nicht erlaubt
  if (!buffer || buffer.length < 4) return null;
  if (!entry.magic(buffer)) return null;         // Inhalt passt nicht zur Endung
  return { ext, mime: entry.mime };
}

// Bereinigt den Originalnamen: kein Pfad, keine Steuerzeichen, begrenzte Laenge.
function safeOriginalName(name) {
  return String(name || 'dokument')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '_')
    .replace(/\.\.+/g, '.')
    .trim()
    .slice(0, 200) || 'dokument';
}

function storagePath(storageName) {
  // Unterordner nach den ersten zwei Zeichen - nicht Tausende Dateien in einem Ordner.
  const sub = String(storageName).slice(0, 2);
  return path.join(STORAGE_DIR, sub, storageName);
}

// Legt eine Datei atomar ab (erst temporaer, dann umbenennen).
function saveFile(buffer, storageName) {
  const target = storagePath(storageName);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, buffer, { mode: 0o600 });
  fs.renameSync(tmp, target);
  fs.chmodSync(target, 0o600);
  return target;
}

function readFile(storageName, expectedSha) {
  const target = storagePath(storageName);
  if (!fs.existsSync(target)) return null;
  const buffer = fs.readFileSync(target);
  // Integritaetspruefung bei JEDEM Lesen.
  if (expectedSha && sha256(buffer) !== expectedSha) {
    const error = new Error('Datei beschaedigt (Pruefsumme stimmt nicht)');
    error.code = 'DMS_CHECKSUM';
    throw error;
  }
  return buffer;
}

function deleteFile(storageName) {
  const target = storagePath(storageName);
  if (fs.existsSync(target)) fs.unlinkSync(target);
}

function sha256(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex'); }
function newStorageName() { return crypto.randomUUID(); }

// Alle Dateien der Ablage (fuer das Backup).
function listFiles() {
  const out = [];
  if (!fs.existsSync(STORAGE_DIR)) return out;
  for (const sub of fs.readdirSync(STORAGE_DIR)) {
    const dir = path.join(STORAGE_DIR, sub);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const name of fs.readdirSync(dir)) out.push({ storageName: name, file: path.join(dir, name) });
  }
  return out;
}

module.exports = { STORAGE_DIR, ALLOWED, detectType, safeOriginalName, saveFile, readFile, deleteFile,
  sha256, newStorageName, storagePath, listFiles };
