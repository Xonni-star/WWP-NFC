'use strict';

// Quarantäne-Helfer: Validierung, Idempotenz/Integrität, Audit-Hashkette
// und verschlüsselter Export. Bewusst frei von Express- und DB-Abhängigkeiten,
// damit die Logik ohne Server gestützt getestet werden kann.

const crypto = require('crypto');

const QUARANTINE_STATUSES = Object.freeze([
  'received',
  'validated',
  'in_review',
  'approved_for_manual_processing',
  'rejected',
  'integrity_conflict',
  'completed',
  'failed'
]);

const QUARANTINE_ORIGINAL_STATUSES = Object.freeze([
  'pending',
  'conflict',
  'rejected',
  'confirmed',
  'restored_quarantine'
]);

const QUARANTINE_TRUST_STATUSES = Object.freeze([
  'unreviewed',
  'device_blocked',
  'device_revoked',
  'legacy_device'
]);

const QUARANTINE_AUDIT_ACTIONS = Object.freeze([
  'received',
  'validated',
  'integrity_conflict',
  'start_review',
  'approved_for_manual_processing',
  'rejected',
  'completed',
  'failed',
  'export'
]);

const QUARANTINE_AUDIT_RESULTS = Object.freeze([
  'success',
  'duplicate',
  'conflict',
  'rejected',
  'failure'
]);

const GENESIS_HASH = '0'.repeat(64);
const AUDIT_HASH_VERSION = 1;

// Zustandsübergänge: approve/reject sind die eigentlichen Entscheidungen,
// start_review/complete/fail sind die dazugehörigen Lebenszyklus-Übergänge.
// Jede Übergangsanforderung serverseitig prüfbar; der Client kann keine
// Statuswerte setzen, nur eine Aktion mit Begründung anfragen.
const QUARANTINE_TRANSITIONS = Object.freeze({
  received: { start_review: 'in_review' },
  validated: { start_review: 'in_review' },
  in_review: {
    approve: 'approved_for_manual_processing',
    reject: 'rejected'
  },
  integrity_conflict: {
    reject: 'rejected'
  },
  approved_for_manual_processing: {
    complete: 'completed',
    fail: 'failed'
  },
  rejected: Object.freeze({}),
  completed: Object.freeze({}),
  failed: Object.freeze({})
});

const DECISION_AUDIT_ACTION = Object.freeze({
  start_review: 'start_review',
  approve: 'approved_for_manual_processing',
  reject: 'rejected',
  complete: 'completed',
  fail: 'failed'
});

const DECISION_RESULT = Object.freeze({
  approve: 'success',
  reject: 'rejected',
  start_review: 'success',
  complete: 'success',
  fail: 'failure'
});

const EXPORT_FORMAT = 'wwp-quarantine-export-encrypted-v2';
const EXPORT_VERSION = 2;
const PBKDF2_ITERATIONS = 310000;
const EXPORT_CIPHER = 'aes-256-gcm';
const MIN_EXPORT_PASSWORD_LENGTH = 12;

// Manueller Exportweg ohne kryptografischen Geräteschlüssel:
// Es gibt bewusst keinen ungeschützten Server-Upload. Der Datensatz bleibt
// auf dem Gerät, wird dort über die verschlüsselte Exportv2-Funktion
// (Android ConflictExport) gesichert und kann von einer autorisierten
// Person/Verwaltung manuell über einen separat freigegebenen Weg übernommen
// werden. Der Server bietet dafür keinen Ersatz-Upload und keine
// Freischaltung.
function manualExportPath() {
  return 'Manueller Export: Offline-Daten am Gerät über die verschlüsselte Exportv2-Funktion sichern, '
    + 'das verschlüsselte Archiv über einen separat freigegebenen sicheren Weg an die Verwaltung senden '
    'und dort manuell prüfen/übernehmen. Kein unverschlüsselter Upload, kein automatisches Freischalten.';
}

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`).join(',')}}`;
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function quarantineTrustStatus(device) {
  if (!device) return 'device_revoked';
  if (device.security_status === 'revoked' || device.activation_status === 'revoked' || device.status === 'disabled') {
    return 'device_revoked';
  }
  if (device.security_status === 'blocked' || device.activation_status === 'blocked' || device.status === 'suspended') {
    return 'device_blocked';
  }
  if (!device.public_key_pem) return 'legacy_device';
  return 'unreviewed';
}

// Prüft einen Quarantäne-Datensatz gegen die authentifizierte Geräte-ID.
// Der Payload selbst wird nicht interpretiert (keine Buchung, keine Prüfung
// gegen Schichten/Tags); er wird nur kanonisch gehasht und verschlüsselt gespeichert.
function validateQuarantineRecord(record, authenticatedDeviceId) {
  const operationId = String(record?.operationId ?? '').trim().slice(0, 100);
  const deviceId = String(record?.deviceId ?? '').trim().toLowerCase();
  const sequenceNo = Number(record?.sequenceNo);
  const originalStatus = String(record?.status ?? '').trim().toLowerCase();
  if (!operationId || !deviceId || deviceId !== String(authenticatedDeviceId ?? '').toLowerCase()) return null;
  if (!Number.isSafeInteger(sequenceNo) || sequenceNo < 0) return null;
  if (!QUARANTINE_ORIGINAL_STATUSES.includes(originalStatus)) return null;
  const payload = record?.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (String(payload.operationId ?? '').trim() !== operationId) return null;
  if (String(payload.deviceId ?? '').trim().toLowerCase() !== deviceId) return null;

  const original = {
    operationId,
    deviceId,
    sequenceNo,
    payload,
    status: originalStatus === 'restored_quarantine' ? 'pending' : originalStatus,
    originalStatus,
    createdAt: Number.isFinite(Number(record?.createdAt)) ? Number(record.createdAt) : null,
    lastAttemptAt: Number.isFinite(Number(record?.lastAttemptAt)) ? Number(record.lastAttemptAt) : null,
    serverStatus: record?.serverStatus ?? null,
    errorCode: record?.errorCode ?? null,
    conflictReason: record?.conflictReason ?? null,
    serverResponse: record?.serverResponse ?? null,
    receiptInfo: record?.receiptInfo ?? null,
    verificationNotes: record?.verificationNotes ?? null
  };
  return {
    operationId,
    deviceId,
    sequenceNo,
    originalStatus,
    original,
    payloadHash: sha256(canonicalStringify(original))
  };
}

function quarantinePayloadHash(original) {
  return sha256(canonicalStringify(original));
}

// ---------- Audit-Hashkette ----------

function quarantineAuditCanonical(entry) {
  return [
    `quarantine-audit-v${AUDIT_HASH_VERSION}`,
    String(entry.id),
    entry.quarantine_id ?? '',
    entry.actor_id ?? '',
    entry.actor_role,
    entry.action,
    entry.result,
    entry.detail_sha256,
    entry.prev_hash,
    new Date(entry.created_at).toISOString()
  ].join('\n');
}

function hashQuarantineAuditEntry(entry) {
  return sha256(quarantineAuditCanonical(entry));
}

function buildQuarantineAuditEntry({
  id,
  quarantineId = null,
  actorId = null,
  actorRole = 'system',
  action,
  result,
  detail = {},
  prevHash = GENESIS_HASH,
  createdAt = new Date().toISOString()
}) {
  if (!QUARANTINE_AUDIT_ACTIONS.includes(action)) throw new Error(`Unbekannte Audit-Aktion: ${action}`);
  if (!QUARANTINE_AUDIT_RESULTS.includes(result)) throw new Error(`Unbekanntes Audit-Ergebnis: ${result}`);
  if (!id) throw new Error('Audit-ID ist erforderlich');
  if (quarantineId === null && action !== 'export') throw new Error('Nicht-Export-Audits brauchen einen Datensatz');
  if (quarantineId !== null && action === 'export') throw new Error('Export-Audits dürfen keinen Datensatz referenzieren');
  const detailSha256 = sha256(canonicalStringify(detail || {}));
  const entry = {
    id,
    quarantine_id: quarantineId,
    actor_id: actorId,
    actor_role: actorRole,
    action,
    result,
    detail: detail || {},
    detail_sha256: detailSha256,
    prev_hash: prevHash,
    entry_hash: null,
    hash_algorithm: 'sha256',
    created_at: new Date(createdAt).toISOString()
  };
  entry.entry_hash = hashQuarantineAuditEntry(entry);
  return entry;
}

// rows: aus der DB (seq, created_at als Date/String). Prüft JEDE Kette:
// prev_hash == vorherige entry_hash, entry_hash == SHA-256 über die
// gespeicherten Felder und detail_sha256 == SHA-256 über detail.
function verifyQuarantineAuditChain(rows, { finalHash = null } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('Audit-Kette ist leer');
  let previous = GENESIS_HASH;
  for (const row of rows) {
    if (row.prev_hash !== previous) {
      throw new Error(`Audit-Kette unterbrochen bei ${row.id}: erwartet ${previous}, erhalten ${row.prev_hash}`);
    }
    if (row.detail_sha256 !== sha256(canonicalStringify(row.detail || {}))) {
      throw new Error(`Audit-Detail-Prüfsumme stimmt nicht bei ${row.id}`);
    }
    const computed = hashQuarantineAuditEntry({
      ...row,
      created_at: row.created_at
    });
    if (computed !== row.entry_hash) throw new Error(`Audit-Hash stimmt nicht bei ${row.id}`);
    previous = row.entry_hash;
  }
  if (finalHash && previous !== finalHash) throw new Error('Audit-Kette endet nicht dem gesicherten Anchor');
  return { ok: true, count: rows.length, lastHash: previous };
}

// ---------- Verschlüsselter Export (AES-256-GCM, PBKDF2-SHA256) ----------

function assertQuarantineExportPassword(password, confirmation) {
  const value = String(password ?? '');
  if (value.length < MIN_EXPORT_PASSWORD_LENGTH) {
    throw Object.assign(new Error(`Passwort muss mindestens ${MIN_EXPORT_PASSWORD_LENGTH} Zeichen lang sein`), { status: 400, code: 'export_password_too_short' });
  }
  if (String(confirmation ?? '') !== value) {
    throw Object.assign(new Error('Passwort und Bestätigung stimmen nicht überein'), { status: 400, code: 'export_password_mismatch' });
  }
  return value;
}

function quarantineExportAad(metadata) {
  return Buffer.from(canonicalStringify(metadata), 'utf8');
}

// meta enthält version/exportId/recordCount/siteIds/scope/scopeSiteIds/createdAt.
// Die Metadaten sind nicht geheim, werden aber per AAD authentifiziert;
// jede Änderung an Metadaten, Ciphertext oder Tag wird abgelehnt.
function encryptQuarantineExport({ records, password, metadata }) {
  const pass = assertQuarantineExportPassword(password?.password, password?.confirmPassword);
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(pass, salt, PBKDF2_ITERATIONS, 32, 'sha256');
  const cipher = crypto.createCipheriv(EXPORT_CIPHER, key, iv);
  const aad = quarantineExportAad(metadata);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(records), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    cipher: 'AES-256-GCM',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    aad: metadata,
    ciphertext: ciphertext.toString('base64')
  };
}

function decryptQuarantineExport(envelope, password) {
  if (!envelope || envelope.format !== EXPORT_FORMAT || envelope.version !== EXPORT_VERSION) {
    throw Object.assign(new Error('Exportformat ist nicht unterstützt'), { status: 400, code: 'export_format_invalid' });
  }
  if (envelope.kdf !== 'PBKDF2-SHA256' || envelope.iterations !== PBKDF2_ITERATIONS || envelope.cipher !== 'AES-256-GCM') {
    throw Object.assign(new Error('Exportparameter sind nicht unterstützt'), { status: 400, code: 'export_parameters_invalid' });
  }
  if (typeof password !== 'string' || password.length < MIN_EXPORT_PASSWORD_LENGTH) {
    throw Object.assign(new Error('Passwort fehlt oder ist zu kurz'), { status: 400, code: 'export_password_required' });
  }
  let salt, iv, tag, key;
  try {
    salt = Buffer.from(envelope.salt, 'base64');
    iv = Buffer.from(envelope.iv, 'base64');
    tag = Buffer.from(envelope.tag, 'base64');
    key = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256');
    const decipher = crypto.createDecipheriv(EXPORT_CIPHER, key, iv);
    decipher.setAAD(quarantineExportAad(envelope.aad));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()]);
    const records = JSON.parse(plaintext.toString('utf8'));
    if (!Array.isArray(records)) throw new Error('Export-Datensatz ist kein Array');
    if (records.length !== envelope.aad.recordCount) throw new Error('Export-Datensatzanzahl stimmt nicht mit den Metadaten überein');
    return records;
  } catch (error) {
    if (error.status) throw error;
    throw Object.assign(new Error('Export ist manipuliert oder das Passwort ist falsch'), { status: 400, code: 'export_decryption_failed' });
  }
}

module.exports = {
  QUARANTINE_STATUSES,
  QUARANTINE_ORIGINAL_STATUSES,
  QUARANTINE_TRUST_STATUSES,
  QUARANTINE_AUDIT_ACTIONS,
  QUARANTINE_AUDIT_RESULTS,
  QUARANTINE_TRANSITIONS,
  DECISION_AUDIT_ACTION,
  DECISION_RESULT,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  PBKDF2_ITERATIONS,
  MIN_EXPORT_PASSWORD_LENGTH,
  GENESIS_HASH,
  AUDIT_HASH_VERSION,
  manualExportPath,
  canonicalStringify,
  sha256,
  quarantineTrustStatus,
  validateQuarantineRecord,
  quarantinePayloadHash,
  buildQuarantineAuditEntry,
  hashQuarantineAuditEntry,
  verifyQuarantineAuditChain,
  assertQuarantineExportPassword,
  encryptQuarantineExport,
  decryptQuarantineExport
};