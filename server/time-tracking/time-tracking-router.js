'use strict';

const crypto = require('crypto');
const express = require('express');
const PDFDocument = require('pdfkit');
const { readState, scopeFor } = require('../state');
const rateLimit = require('express-rate-limit');
const {
  parseDevicePublicKey,
  verifyDeviceSignature,
  normalizeDeviceMetadata,
  enrollmentProofMessage,
  secureTagProofMessage,
  authChallengeMessage,
  canTransitionDeviceStatus
} = require('./device-security');
const { verifyAttestation } = require('./attestation');
const {
  parseEcQuarantinePublicKey,
  verifyQuarantineDeviceSignature
} = require('./device-security');
const {
  manualExportPath,
  validateQuarantineRecord,
  quarantineTrustStatus,
  quarantinePayloadHash,
  buildQuarantineAuditEntry,
  verifyQuarantineAuditChain,
  encryptQuarantineExport,
  decryptQuarantineExport,
  QUARANTINE_TRANSITIONS,
  DECISION_AUDIT_ACTION,
  DECISION_RESULT,
  GENESIS_HASH,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  PBKDF2_ITERATIONS
} = require('./quarantine');
const { getServerSettings } = require('../settings');
const { verifyPin, hashPin, isValidPinFormat, isLocked, nextFailureState } = require('./admin-access');
const { breakReminder, shouldAutoCheckOut } = require('./break-reminder');
const { checkAndroidVersion } = require('./production-config');
const { CHECK_IN_LEAD_MINUTES, minutesBeforeShiftStart, isEarlyCheckInAllowed, shiftStartIso } = require('./shift-window');

const ACCEPTED_EVENTS = new Set(['check_in', 'break_start', 'break_end', 'check_out']);
const MAX_EARLY_CHECKOUT_MINUTES = 30;
// Two scans of the same badge within this window count as one tap: Android
// reader mode can deliver the same tag several times and a held badge must
// not book twice.
const DUPLICATE_SCAN_SECONDS = 10;
const STATE_BY_EVENT = {
  check_in: 'checked_in',
  break_start: 'on_break',
  break_end: 'checked_in',
  check_out: 'checked_out'
};

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`).join(',')}}`;
}

function fingerprint(payload) {
  const stable = {
    operationId: payload.operationId,
    sequenceNo: payload.sequenceNo,
    deviceId: payload.deviceId,
    tagId: payload.tagId,
    eventType: payload.eventType,
    clientTime: payload.clientTime,
    shiftId: payload.shiftId || null,
    challengeId: payload.challengeId || null,
    secureProof: payload.secureProof || null
  };
  return crypto.createHash('sha256').update(canonicalStringify(stable)).digest('hex');
}

// Prüft, ob ein Kommen zeitlich erlaubt ist: ab 30 Minuten vor Schichtbeginn.
// Liefert null, wenn alles passt, sonst die Ablehnung für das Terminal.
function earlyCheckInRejection(shift, referenceIso) {
  const startIso = shiftStartIso(shiftDayKey(shift.date), shift.start_time ?? shift.start);
  if (!startIso) return null;
  const minutesBefore = minutesBeforeShiftStart(startIso, referenceIso);
  if (isEarlyCheckInAllowed(minutesBefore)) return null;
  return {
    httpStatus: 409,
    code: 'check_in_too_early',
    error: `Kommen ist erst ab ${CHECK_IN_LEAD_MINUTES} Minuten vor Schichtbeginn möglich (noch ${minutesBefore} Minuten).`,
    minutesUntilShiftStart: minutesBefore
  };
}

function isValidTransition(currentState, eventType, context = {}) {
  if (!currentState) return eventType === 'check_in';
  if (currentState === 'checked_in') return eventType === 'break_start' || eventType === 'check_out';
  if (currentState === 'on_break') return eventType === 'break_end' || eventType === 'check_out';
  // checked_out: kein neues Einbuchen am selben Dienst (Schutz vor
  // versehentlichem Doppel-Einbuchen), aber ein neuer Schichttag beginnt
  // wieder mit Kommen.
  if (currentState === 'checked_out' && eventType === 'check_in' && context.newShiftDay === true) return true;
  return false;
}

// True, wenn der neue Zeitpunkt in der Firmenzeitzone auf einen anderen Tag
// faellt als der letzte Dienstabschluss.
function startsNewShiftDay(previousIso, referenceIso, timeZone = TIMEZONE) {
  const previous = zonedParts(previousIso, timeZone);
  const reference = zonedParts(referenceIso, timeZone);
  if (!previous || !reference) return false;
  return previous.date !== reference.date;
}

function determineTerminalNextAction(currentState, requestedAction = null) {
  const base = () => {
    if (!currentState) {
      return {
        nextAction: 'check_in',
        allowedActions: ['check_in'],
        state: 'checked_out'
      };
    }
    if (currentState === 'checked_in') {
      return {
        nextAction: 'break_start',
        allowedActions: ['break_start', 'check_out'],
        state: currentState
      };
    }
    if (currentState === 'on_break') {
      return {
        nextAction: 'break_end',
        allowedActions: ['break_end', 'check_out'],
        state: currentState
      };
    }
    return {
      nextAction: 'check_in',
      allowedActions: ['check_in'],
      state: currentState
    };
  };
  const action = base();
  if (!requestedAction) return action;
  // "break" ist die alte Sammelaktion (ein Knopf): Der Serverzustand entscheidet,
  // ob die Pause beginnt oder endet. "break_start"/"break_end" kommen von den
  // getrennten Knöpfen und werden direkt geprüft.
  const requested = requestedAction === 'break'
    ? (action.allowedActions.includes('break_start') ? 'break_start'
      : action.allowedActions.includes('break_end') ? 'break_end' : null)
    : (['check_in', 'check_out', 'break_start', 'break_end'].includes(requestedAction) ? requestedAction : null);
  if (requested && action.allowedActions.includes(requested)) {
    return { ...action, nextAction: requested, requestedAction: requested };
  }
  return { ...action, requestedAction: null, requestedRejected: true };
}

const TERMINAL_REQUESTED_ACTIONS = new Set(['check_in', 'check_out', 'break', 'break_start', 'break_end']);

/**
 * Prüft die ausdrücklich gewählte Buchungsaktion. Fehlt sie oder ist sie
 * unbekannt, wird kein Vorgang verarbeitet: Der Server darf nicht aus dem
 * aktuellen Zustand eine andere Aktion ableiten und still buchen.
 * "break" bleibt als kompatibles Sammeltoken erhalten und wird unten
 * über determineTerminalNextAction auf break_start/break_end normalisiert.
 */
function validateRequestedAction(body) {
  const requestedAction = body?.requestedAction ? safeText(body.requestedAction, 20) : null;
  if (!requestedAction) {
    return { ok: false, code: 'requested_action_required', error: 'Eine ausdrückliche Buchungsaktion ist erforderlich.' };
  }
  if (!TERMINAL_REQUESTED_ACTIONS.has(requestedAction)) {
    return { ok: false, code: 'invalid_requested_action', error: 'Unbekannte Aktion. Erlaubt sind Kommen, Gehen oder Pause.' };
  }
  return { ok: true, requestedAction };
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function encryptSecret(secret, settingsSecret) {
  const key = crypto.createHash('sha256').update(String(settingsSecret || '')).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = typeof secret === 'string' ? secret : JSON.stringify(secret);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), encrypted.toString('base64')].join('.');
}

function decryptSecret(payload, settingsSecret) {
  if (!payload) return null;
  const parts = String(payload).split('.');
  if (parts.length !== 3) return null;
  try {
    const key = crypto.createHash('sha256').update(String(settingsSecret || '')).digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[0], 'base64'));
    decipher.setAuthTag(Buffer.from(parts[1], 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64')), decipher.final()]).toString('utf8');
  } catch (_) {
    return null;
  }
}

function safeText(value, max = 2000) {
  return String(value || '').trim().slice(0, max);
}

function userContext(session) {
  return {
    id: session.user_id,
    role: session.role,
    employeeId: session.employee_id,
    siteIds: session.site_ids || []
  };
}

function scopedSiteAndEmployeeIds(fullState, session) {
  if (['management', 'admin', 'dispatcher'].includes(session.role)) {
    return { full: true, siteIds: null, employeeIds: null };
  }
  if (session.role === 'employee') {
    return {
      full: false,
      siteIds: [],
      employeeIds: session.employee_id ? [session.employee_id] : []
    };
  }
  return {
    full: false,
    ...scopeFor(fullState, userContext(session))
  };
}

const TIMEZONE = process.env.TIMEZONE || 'Europe/Berlin';

function formatTime(iso) {
  if (!iso) return '–';
  const parts = zonedParts(iso, TIMEZONE);
  if (!parts) return '–';
  return `${String(Math.floor(parts.minute / 60)).padStart(2, '0')}:${String(parts.minute % 60).padStart(2, '0')}`;
}

function zonedParts(value, timeZone = TIMEZONE) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const get = (type) => Number(parts.find((part) => part.type === type)?.value);
  let hour = get('hour');
  if (hour === 24) hour = 0; // some ICU builds emit 24 for midnight
  const day = `${get('year')}-${String(get('month')).padStart(2, '0')}-${String(get('day')).padStart(2, '0')}`;
  return {
    date: day,
    day,
    minute: hour * 60 + get('minute'),
    seconds: get('second'),
    iso: date.toISOString()
  };
}

function zonedTimeParts(value, timeZone = TIMEZONE) {
  return zonedParts(value, timeZone);
}


// Offset (ms) der Zeitzone zum UTC-Zeitpunkt utcMs (positiv oestlich von UTC).
function zoneOffsetMs(utcMs, timeZone = TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(utcMs));
  const get = (type) => Number(parts.find((part) => part.type === type)?.value);
  let hour = get('hour');
  if (hour === 24) hour = 0;
  return Date.UTC(get('year'), get('month') - 1, get('day'), hour, get('minute'), get('second')) - utcMs;
}

// Parst eine Zeitangabe zu einem UTC-Zeitpunkt, unabhaengig von der
// Systemzeitzone des Servers:
//  - Mit explizitem Offset/Z ('2026-12-26T08:00:00Z', '+01:00') direkt.
//  - Lokale Angabe ohne Zone ('YYYY-MM-DDTHH:MM[:SS]', z. B. datetime-local)
//    gilt in der Firmenzeitzone (Europe/Berlin).
// Rueckgabe { iso } oder { error: 'format' | 'nonexistent' | 'ambiguous' }.
// Bei der Zeitumstellung: nicht existierende Uhrzeiten (Sommerzeitbeginn) und
// mehrdeutige Uhrzeiten (Winterzeitbeginn, kommen zweimal vor) werden NICHT
// stillschweigend falsch gespeichert, sondern abgelehnt.
function parseLocalDateTimeToUtc(value, timeZone = TIMEZONE) {
  const text = String(value ?? '').trim();
  if (!text) return { error: 'format' };
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const direct = new Date(text);
    if (!Number.isFinite(direct.getTime())) return { error: 'format' };
    return { iso: direct.toISOString() };
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (!match) return { error: 'format' };
  const [, ys, mos, ds, hs, mis, ss] = match;
  const year = Number(ys), month = Number(mos), day = Number(ds);
  const hour = Number(hs), minute = Number(mis), second = Number(ss || 0);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return { error: 'format' };
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  // Pruefen, ob das Datum ueberhaupt existiert (z. B. 31.02. wird abgelehnt).
  const check = new Date(guess);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return { error: 'format' };
  const offsets = [...new Set([
    zoneOffsetMs(guess - 86400000, timeZone),
    zoneOffsetMs(guess, timeZone),
    zoneOffsetMs(guess + 86400000, timeZone)
  ])];
  const candidates = [...new Set(offsets
    .map((offset) => guess - offset)
    .filter((utcMs) => zoneOffsetMs(utcMs, timeZone) === guess - utcMs))];
  if (candidates.length === 0) return { error: 'nonexistent' };
  if (candidates.length > 1) return { error: 'ambiguous' };
  return { iso: new Date(candidates[0]).toISOString() };
}

function publicDevice(row) {
  if (!row) return row;
  const { registration_secret_enc, public_key_pem, attestation_json, ...device } = row;
  if (device.connection_status !== undefined) {
    const lastSeen = device.last_seen_at ? new Date(device.last_seen_at).getTime() : NaN;
    device.connection_status = Number.isFinite(lastSeen) && Date.now() - lastSeen <= 5 * 60 * 1000
      ? 'online'
      : 'offline';
  }
  return device;
}

function timeToMinute(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(String(value || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

// Minutes between a reference time and the end of the shift it belongs to.
// Returns 0 at or after the end, and a negative value when the shift cannot
// be determined. Used to block an early "Gehen" more than 30 minutes early.
function earlyCheckoutMinutes(shift, referenceIso, timeZone = TIMEZONE) {
  if (!shift) return null;
  const reference = zonedParts(referenceIso, timeZone);
  if (!reference) return null;
  const start = timeToMinute(shift.start_time ?? shift.start);
  const end = timeToMinute(shift.end_time ?? shift.end);
  if (start === null || end === null) return null;
  const shiftDay = shiftDayKey(shift.date);
  if (!shiftDay) return null;
  const dayOffset = Math.round(
    (new Date(`${reference.day}T00:00:00Z`) - new Date(`${shiftDay}T00:00:00Z`)) / 86400000
  );
  if (dayOffset < 0) return null;
  // Absolute minutes since the shift's start day; overnight shifts end on the next day.
  const referenceAbs = dayOffset * 1440 + reference.minute;
  const endAbs = (end <= start ? 1440 : 0) + end;
  return Math.max(0, endAbs - referenceAbs);
}

// True when the same badge event type arrives again within the debounce
// window of the previous accepted event.
function isDuplicateTap(previousEvent, eventType, referenceIso, windowSeconds = DUPLICATE_SCAN_SECONDS) {
  if (!previousEvent || !previousEvent.effective_time) return false;
  if (previousEvent.event_type !== eventType) return false;
  const previous = new Date(previousEvent.effective_time).getTime();
  const reference = new Date(referenceIso || Date.now()).getTime();
  if (!Number.isFinite(previous) || !Number.isFinite(reference)) return false;
  return Math.abs(reference - previous) <= windowSeconds * 1000;
}

function shiftContainsTime(shift, client) {
  const shiftStart = timeToMinute(shift.start_time ?? shift.start);
  const shiftEnd = timeToMinute(shift.end_time ?? shift.end);
  if (shiftStart === null || shiftEnd === null) return false;
  const shiftDay = shiftDayKey(shift.date);
  if (!shiftDay) return false;
  if (shiftDay === client.day) {
    if (shiftEnd > shiftStart) return client.minute >= shiftStart && client.minute <= shiftEnd;
    if (shiftEnd < shiftStart) return client.minute >= shiftStart;
  }
  if (shiftEnd < shiftStart) {
    const next = new Date(`${shiftDay}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    if (next.toISOString().slice(0, 10) === client.day) return client.minute <= shiftEnd;
  }
  return false;
}

// Liest das Kalenderdatum einer Schicht. Die Datenbankspalte `date` ist ein
// DATE, wird vom Treiber aber als Zeitstempel geliefert (Mitternacht in der
// Firmenzeitzone, z. B. 2026-12-19T23:00Z für den 20.12.). Eine Umrechnung über
// UTC würde daraus fälschlich den Vortag machen – deshalb wird das Datum in der
// Firmenzeitzone formatiert. Reine Textwerte (YYYY-MM-DD) bleiben unverändert.
function shiftDayKey(value) {
  if (value instanceof Date) {
    const parts = zonedParts(value, TIMEZONE);
    return parts ? parts.date : null;
  }
  const text = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function shiftDateForEvent(event, shifts, timeZone) {
  const local = zonedParts(event.effective_time || event.server_time, timeZone);
  if (!local) return null;
  const match = (shifts || []).find((shift) =>
    shift.employeeId === event.employee_id &&
    shiftContainsTime(
      {
        date: shift.date,
        start_time: shift.start_time ?? shift.start,
        end_time: shift.end_time ?? shift.end
      },
      local
    )
  );
  return match ? match.date : local.date;
}

// Resolve the shift that contains a corrected event time. Returns the shift id,
// null when the time is outside every shift (the report then falls back to the
// event's local date), or 'ambiguous' when more than one shift overlaps.
function resolveShiftForTime(shifts, employeeId, siteId, referenceIso, timeZone = TIMEZONE) {
  const local = zonedParts(referenceIso, timeZone);
  if (!local) return 'ambiguous';
  const matches = (shifts || []).filter((shift) =>
    String(shift.employee_id ?? shift.employeeId) === String(employeeId) &&
    String(shift.site_id ?? shift.siteId) === String(siteId) &&
    shiftContainsTime(shift, local)
  );
  if (matches.length === 1) return matches[0].id;
  return matches.length === 0 ? null : 'ambiguous';
}

function summarizeEvents(events, shifts = [], timeZone = TIMEZONE) {
  const normalizedShifts = (shifts || []).map((shift) => ({
    ...shift,
    start_time: shift.start_time ?? shift.start,
    end_time: shift.end_time ?? shift.end
  }));
  const groups = new Map();
  for (const event of events) {
    const time = event.effective_time || event.server_time;
    const local = zonedParts(time, timeZone);
    if (!local) continue;
    // Night shifts belong to the shift's start date, not to the UTC/local date
    // of every individual event (a 22:00–06:00 shift spans two calendar dates).
    const date = shiftDateForEvent(event, normalizedShifts, timeZone) || local.date;
    const key = `${event.employee_id}|${date}`;
    if (!groups.has(key)) groups.set(key, { employeeId: event.employee_id, date, events: [] });
    groups.get(key).events.push(event);
  }
  const summaries = [];
  for (const group of groups.values()) {
    const ordered = group.events
      .slice()
      .sort((a, b) => new Date(a.effective_time || a.server_time) - new Date(b.effective_time || b.server_time));
    const checkIn = ordered.find(event => event.event_type === 'check_in');
    const checkOut = ordered.slice().reverse().find(event => event.event_type === 'check_out');
    let breakStart = null;
    let breakMinutes = 0;
    for (const event of ordered) {
      const time = new Date(event.effective_time || event.server_time).getTime();
      if (event.event_type === 'break_start') breakStart = time;
      if (event.event_type === 'break_end' && breakStart !== null) {
        breakMinutes += Math.max(0, Math.round((time - breakStart) / 60000));
        breakStart = null;
      }
    }
    if (breakStart !== null && checkOut) {
      breakMinutes += Math.max(0, Math.round((new Date(checkOut.effective_time || checkOut.server_time).getTime() - breakStart) / 60000));
    }
    const workedMinutes = checkIn && checkOut
      ? Math.max(0, Math.round((new Date(checkOut.effective_time || checkOut.server_time).getTime() - new Date(checkIn.effective_time || checkIn.server_time).getTime()) / 60000) - breakMinutes)
      : 0;
    const plannedMinutes = normalizedShifts
      .filter(shift => shift.employeeId === group.employeeId && shift.date === group.date)
      .reduce((sum, shift) => sum + timeRangeMinutes(shift.start ?? shift.start_time, shift.end ?? shift.end_time), 0);
    summaries.push({
      employeeId: group.employeeId,
      date: group.date,
      siteIds: [...new Set(ordered.map(event => event.site_id).filter(Boolean))],
      checkIn: checkIn ? new Date(checkIn.effective_time || checkIn.server_time).toISOString() : null,
      checkOut: checkOut ? new Date(checkOut.effective_time || checkOut.server_time).toISOString() : null,
      breakMinutes,
      workedMinutes,
      plannedMinutes,
      balanceMinutes: workedMinutes - plannedMinutes,
      status: checkOut ? 'closed' : (checkIn ? 'open' : 'pending')
    });
  }
  return summaries.sort((a, b) => a.date.localeCompare(b.date) || a.employeeId.localeCompare(b.employeeId));
}

function timeRangeMinutes(start, end) {
  const startParts = /^([01]\d|2[0-3]):([0-5]\d)/.exec(String(start || ''));
  const endParts = /^([01]\d|2[0-3]):([0-5]\d)/.exec(String(end || ''));
  if (!startParts || !endParts) return 0;
  let startMinutes = Number(startParts[1]) * 60 + Number(startParts[2]);
  let endMinutes = Number(endParts[1]) * 60 + Number(endParts[2]);
  if (endMinutes <= startMinutes) endMinutes += 1440;
  return endMinutes - startMinutes;
}

async function recordRejectedReceipt(client, body, result) {
  const operationId = safeText(body?.operationId, 100);
  if (!operationId) return;
  let payloadHash;
  try {
    payloadHash = fingerprint(body);
  } catch (_) {
    payloadHash = crypto.createHash('sha256').update(canonicalStringify(body || {})).digest('hex');
  }
  const status = result?.result?.code === 'operation_conflict' ? 'conflict' : 'rejected';
  await client.query(
    `INSERT INTO time_tracking_sync_receipts
       (operation_id,payload_hash,status,error_code,error_detail,received_at)
     VALUES ($1,$2,$3,$4,$5,now())
     ON CONFLICT (operation_id) DO NOTHING`,
    [operationId, payloadHash, status,
     result?.result?.code || 'request_rejected',
     safeText(result?.result?.error || '', 500)]
  );
}

async function latestEvent(client, employeeId) {
  const { rows } = await client.query(
    `SELECT id, event_type, state_after, site_id, shift_id, COALESCE(effective_time, server_time) AS effective_time
       FROM time_tracking_events
      WHERE employee_id=$1 AND status='accepted'
      ORDER BY COALESCE(effective_time, server_time) DESC, server_time DESC
      LIMIT 1`,
    [employeeId]
  );
  return rows[0] || null;
}

async function lockEmployee(client, employeeId) {
  await client.query('SELECT id FROM employees WHERE id=$1 FOR UPDATE', [employeeId]);
}

async function verifyDeviceToken(client, deviceId, deviceToken, settingsSecret) {
  if (!deviceToken) return false;
  const { rows } = await client.query(
    'SELECT id, registration_secret_enc, legacy_auth_allowed FROM time_tracking_devices WHERE id=$1',
    [deviceId]
  );
  if (!rows.length || rows[0].legacy_auth_allowed !== true) return false;
  const secret = decryptSecret(rows[0].registration_secret_enc, settingsSecret);
  if (!secret) return false;
  const expected = Buffer.from(secret);
  const provided = Buffer.from(deviceToken);
  return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
}

function createTimeTrackingRouter(options) {
  const {
    pool,
    requireSession,
    requireCsrf,
    requireSameOrigin,
    settingsSecret
  } = options;
  const router = express.Router();
  const authedRead = [requireSession(true)];
  const authedMutation = [requireSession(true), requireCsrf, requireSameOrigin];
  const deviceEnrollmentLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 12,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Zu viele Registrierungsanfragen. Bitte später erneut versuchen.' }
  });
  const deviceChallengeLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    limit: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Zu viele Geräte-Challenges. Bitte später erneut versuchen.' }
  });

  const quarantineLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Zu viele Quarantäne-Uploads. Bitte später erneut versuchen.' }
  });

  let lastDeviceChallengeCleanup = 0;
  async function cleanupExpiredDeviceChallenges() {
    const now = Date.now();
    if (now - lastDeviceChallengeCleanup < 10 * 60 * 1000) return;
    lastDeviceChallengeCleanup = now;
    try {
      // Aufraeumen abgelaufener Challenges: sofort nach Ablauf loeschen,
      // damit alte Registrierungs-Challenges nicht wieder verwendet werden.
      await pool.query(
        `DELETE FROM time_tracking_device_auth_challenges
          WHERE expires_at < now()`
      );
      await pool.query(
        `DELETE FROM time_tracking_tag_challenges
          WHERE expires_at < now()`
      );
    } catch (error) {
      lastDeviceChallengeCleanup = 0;
      throw error;
    }
  }

  const requireSecureTransport = (req, res, next) => {
    if (process.env.NODE_ENV === 'production' && !req.secure) {
      return res.status(426).json({ error: 'Gerätekommunikation benötigt TLS/HTTPS', code: 'https_required' });
    }
    next();
  };

  // Einheitliche Registrierungs-Challenge.
  //
  // WICHTIG: Diese Challenge wird zur Erzeugung des Android-Keystore-Schlüssels
  // verwendet und später bytegenau gegen die Attestation geprüft. Sie muss
  // deshalb serverseitig gespeichert werden - früher wurde sie nur zufällig
  // erzeugt und war dem Server unbekannt, während die Endprüfung eine andere
  // (zweite) Challenge erwartete. Attestation schlug dadurch immer fehl.
  router.post('/devices/enrollment/attestation-challenge', requireSecureTransport, deviceEnrollmentLimiter, async (req, res, next) => {
    try {
      await cleanupExpiredDeviceChallenges();
      const deviceId = safeText(req.body?.deviceId, 100).toLowerCase();
      const publicKeyInput = safeText(req.body?.publicKey, 8192);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(deviceId)) {
        return res.status(400).json({ error: 'Ungültige Geräte-ID', code: 'invalid_device_id' });
      }
      const existing = await pool.query('SELECT id FROM time_tracking_devices WHERE id=$1', [deviceId]);
      if (existing.rows.length) return res.status(409).json({ error: 'Geräte-ID ist bereits registriert', code: 'device_already_registered' });
      // Der öffentliche Schlüssel wird mitgebunden, damit die Challenge nicht
      // mit einem anderen Schlüssel weiterverwendet werden kann.
      const publicKey = publicKeyInput ? parseDevicePublicKey(publicKeyInput) : null;
      const challengeId = crypto.randomUUID();
      const nonce = crypto.randomBytes(32).toString('base64url');
      await pool.query(
        `INSERT INTO time_tracking_device_auth_challenges
           (id,device_id,purpose,nonce,public_key_pem,metadata,expires_at,created_at)
         VALUES ($1,$2,'attestation',$3,$4,'{}'::jsonb,now()+interval '5 minutes',now())`,
        [challengeId, deviceId, nonce, publicKey ? publicKey.export({ type: 'spki', format: 'pem' }).toString() : null]
      );
      res.json({ challengeId, challenge: nonce, expiresInSeconds: 300 });
    } catch (error) {
      next(error);
    }
  });

  router.post('/devices/enrollment/challenge', requireSecureTransport, deviceEnrollmentLimiter, async (req, res, next) => {
    try {
      await cleanupExpiredDeviceChallenges();
      const deviceId = safeText(req.body?.deviceId, 100).toLowerCase();
      const publicKeyInput = safeText(req.body?.publicKey, 8192);
      const metadata = normalizeDeviceMetadata(req.body?.metadata);
      const attestationChain = Array.isArray(req.body?.attestationChain)
        ? req.body.attestationChain.slice(0, 8).map((certificate) => safeText(certificate, 16000))
        : [];
      if (attestationChain.some((certificate) => !/^[A-Za-z0-9_-]+$/.test(certificate))) {
        return res.status(400).json({ error: 'Attestierungsdaten ungültig', code: 'invalid_attestation_data' });
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(deviceId)) {
        return res.status(400).json({ error: 'Ungültige Geräte-ID', code: 'invalid_device_id' });
      }
      const publicKey = parseDevicePublicKey(publicKeyInput);
      if (!publicKey) return res.status(400).json({ error: 'Ungültiger oder nicht unterstützter öffentlicher Schlüssel', code: 'invalid_public_key' });
      const existing = await pool.query('SELECT id FROM time_tracking_devices WHERE id=$1', [deviceId]);
      if (existing.rows.length) return res.status(409).json({ error: 'Geräte-ID ist bereits registriert', code: 'device_already_registered' });
      // Die maßgebliche Challenge ist die Attestation-Challenge aus Schritt 1:
      // Sie steckt im Android-Zertifikat und wird abschließend geprüft.
      // Hier wird KEINE neue Challenge erzeugt - nur eine Registrierungs-Challenge
      // angelegt, die auf die Attestation-Challenge verweist.
      const attestationChallengeId = safeText(req.body?.attestationChallengeId, 100);
      if (!attestationChallengeId) {
        return res.status(400).json({ error: 'Attestation-Challenge fehlt', code: 'attestation_challenge_required' });
      }
      const attestationChallenge = await pool.query(
        `SELECT id, nonce FROM time_tracking_device_auth_challenges
          WHERE id=$1 AND device_id=$2 AND purpose='attestation'
            AND consumed_at IS NULL AND expires_at>now()`,
        [attestationChallengeId, deviceId]
      );
      if (!attestationChallenge.rows.length) {
        return res.status(409).json({ error: 'Attestation-Challenge abgelaufen oder bereits verwendet', code: 'attestation_challenge_invalid' });
      }
      const challengeId = crypto.randomUUID();
      const nonce = attestationChallenge.rows[0].nonce;
      const normalizedDer = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
      const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
      await pool.query(
        `INSERT INTO time_tracking_device_auth_challenges
           (id,device_id,purpose,nonce,public_key_pem,metadata,expires_at,created_at)
         VALUES ($1,$2,'enrollment',$3,$4,$5::jsonb,now()+interval '5 minutes',now())`,
        [challengeId, deviceId, nonce, pem, JSON.stringify({ ...metadata, publicKey: normalizedDer, attestationChain, attestationChallengeId })]
      );
      res.status(201).json({ challengeId, nonce, expiresInSeconds: 300 });
    } catch (error) {
      next(error);
    }
  });

  router.post('/devices/enrollment', requireSecureTransport, deviceEnrollmentLimiter, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const deviceId = safeText(req.body?.deviceId, 100).toLowerCase();
      const challengeId = safeText(req.body?.challengeId, 100);
      const signature = safeText(req.body?.signature, 2048);
      if (!deviceId || !challengeId || !signature) {
        return res.status(400).json({ error: 'Geräte-ID, Challenge und Signatur sind erforderlich', code: 'enrollment_fields_required' });
      }
      await client.query('BEGIN');
      const challenge = await client.query(
        `SELECT * FROM time_tracking_device_auth_challenges
          WHERE id=$1 AND device_id=$2 AND purpose='enrollment'
            AND consumed_at IS NULL AND expires_at>now()
          FOR UPDATE`,
        [challengeId, deviceId]
      );
      if (!challenge.rows.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Registrierungs-Challenge abgelaufen oder bereits verwendet', code: 'enrollment_challenge_invalid' });
      }
      const row = challenge.rows[0];
      const metadata = row.metadata || {};
      const publicKey = parseDevicePublicKey(row.public_key_pem);
      const canonicalPublicKey = publicKey?.export({ type: 'spki', format: 'der' }).toString('base64url') || '';
      // Der Besitznachweis bindet die normalisierten Metadaten. Beim Speichern
      // wurden zusätzlich interne Felder (publicKey, attestationChain, ...)
      // abgelegt; sie gehören nicht zum Nachweis und werden entfernt.
      const { publicKey: _storedKey, attestationChain: _storedChain, attestationChallengeId: _storedChallenge, ...proofMetadata } = metadata;
      const message = enrollmentProofMessage({
        deviceId,
        challengeId,
        nonce: row.nonce,
        publicKey: canonicalPublicKey,
        metadata: proofMetadata
      });
      if (!publicKey || !verifyDeviceSignature(row.public_key_pem, message, signature)) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'Registrierungssignatur ungültig', code: 'enrollment_signature_invalid' });
      }
      const existing = await client.query('SELECT id FROM time_tracking_devices WHERE id=$1', [deviceId]);
      if (existing.rows.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Geräte-ID ist bereits registriert', code: 'device_already_registered' });
      }
      const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
      const deviceName = [metadata.manufacturer, metadata.model].filter(Boolean).join(' ').slice(0, 200) || 'Android-Terminal';
      const appVersion = metadata.appVersion || null;
      const attestationChain = Array.isArray(metadata.attestationChain) ? metadata.attestationChain : [];
      // Verify against the pinned Google roots and this enrollment's challenge.
      // A chain is never treated as trusted just because the client sent it.
      // Die Attestation-Challenge aus Schritt 1 ist maßgeblich: Sie steckt im
      // Android-Zertifikat und muss bytegenau mit dem serverseitig gespeicherten
      // Wert übereinstimmen. Sie darf nicht durch eine zweite Challenge ersetzt werden.
      const attestationChallengeId = metadata.attestationChallengeId;
      const attestationChallengeRow = attestationChallengeId
        ? (await client.query(
            `SELECT id, nonce FROM time_tracking_device_auth_challenges
              WHERE id=$1 AND device_id=$2 AND purpose='attestation'
                AND consumed_at IS NULL AND expires_at>now() FOR UPDATE`,
            [attestationChallengeId, deviceId])).rows[0]
        : null;
      if (!attestationChallengeRow) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Attestation-Challenge fehlt, abgelaufen oder bereits verwendet', code: 'attestation_challenge_invalid' });
      }
      const attestationResult = attestationChain.length
        ? verifyAttestation({
            chain: attestationChain,
            challenge: attestationChallengeRow.nonce,
            expectedChallenge: attestationChallengeRow.nonce,
            packageName: 'com.wachtwerk.timetracking',
            signingDigest: process.env.ANDROID_SIGNING_SHA256 || null,
            extraSigningDigest: process.env.ANDROID_DEBUG_SIGNING_SHA256 || null
          })
        : { status: 'unsupported', verified: false, securityLevel: 'unknown', reason: 'Keine Attestation-Kette übermittelt' };
      // Fail-closed: Nur eine wirklich geprüfte Attestation darf "verified" sein.
      if (attestationResult.verified !== true && attestationResult.status === 'verified') {
        attestationResult.status = 'failed';
      }
      // Test-only Debug-Freigabe: ausschliesslich auf .de/apleona aktiviert,
      // niemals in der .com-Produktion. Der Debug-Build wird dann aus den
      // Client-Metadaten/Challenge registriert; die Attestation bleibt unverifiziert.
      let attestationForVersion = attestationResult;
      if (process.env.ALLOW_DEBUG_DEVICES === 'true' && attestationResult.verified !== true) {
        attestationForVersion = {
          ...attestationResult,
          status: 'unsupported',
          verified: false,
          appVersionCode: metadata.versionCode,
          securityLevel: 'unknown'
        };
      }
      // Nur freigegebene App-Versionen dürfen neue Geräte registrieren.
      // Die Version muss aus der ATTESTIERTEN App-ID stammen. Ein Rückfall auf
      // Client-Angaben ist nur zulässig, wenn die Attestation ausdrücklich als
      // nicht unterstützt gilt (z. B. ältere Geräte) - niemals, wenn sie
      // geprüft und abgelehnt wurde. Sonst könnte ein manipulierter Client
      // eine alte Version als aktuell ausgeben.
      let versionCheck;
      if (Number.isFinite(Number(attestationForVersion.appVersionCode))) {
        versionCheck = checkAndroidVersion(attestationForVersion.appVersionCode);
      } else if (attestationForVersion.status === 'unsupported') {
        versionCheck = checkAndroidVersion(metadata.versionCode);
      } else {
        versionCheck = { ok: false, reason: 'App-Version nicht aus der Attestation bestätigt', code: 'app_version_unattested' };
      }
      if (!versionCheck.ok) {
        await client.query('ROLLBACK');
        return res.status(426).json({ error: versionCheck.reason, code: versionCheck.code });
      }
      const attestationStatus = attestationForVersion.status;
      // Die Sicherheitsstufe des Schlüssels stammt aus dem attestierten
      // KeyDescription, sofern eine gültige Attestation vorliegt. Die vom
      // Client gemeldete Stufe (metadata.keySecurityLevel) ist nur ein Hinweis
      // und darf ein Gerät niemals als hardwaregeschützt ausgeben.
      const keySecurityLevel = attestationForVersion.verified
        ? attestationForVersion.securityLevel
        : 'unknown';
      const attestation = JSON.stringify({
        status: attestationForVersion.status,
        securityLevel: attestationForVersion.securityLevel,
        verifiedBoot: attestationForVersion.verifiedBoot,
        deviceLocked: attestationForVersion.deviceLocked,
        reason: attestationForVersion.reason,
        certificates: attestationChain
      });
      await client.query(
        `INSERT INTO time_tracking_devices
           (id,name,site_id,status,registration_secret_enc,app_version,activation_status,security_status,
            public_key_pem,android_id,manufacturer,model,android_version,security_patch,key_security_level,
            attestation_status,attestation_json,registered_at,created_at,updated_at)
         VALUES ($1,$2,NULL,'suspended',NULL,$3,'pending','pending',$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,now(),now(),now())`,
        [deviceId, deviceName, appVersion, publicKeyPem, metadata.androidId, metadata.manufacturer,
         metadata.model, metadata.androidVersion, metadata.securityPatch, keySecurityLevel,
         attestationStatus, attestation]
      );
      await client.query(
        `UPDATE time_tracking_device_auth_challenges SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL`,
        [attestationChallengeId]
      );
      await client.query(
        `UPDATE time_tracking_device_auth_challenges SET consumed_at=now() WHERE id=$1`,
        [challengeId]
      );
      await client.query(
        `INSERT INTO time_tracking_device_events
           (id,device_id,actor_id,action,detail,created_at)
         VALUES ($1,$2,NULL,'registered',$3::jsonb,now())`,
        [crypto.randomUUID(), deviceId, JSON.stringify({ securityStatus: 'pending', attestationStatus, metadata })]
      );
      await client.query('COMMIT');
      res.status(201).json({ device: { id: deviceId, name: deviceName, siteId: null, status: 'pending', securityStatus: 'pending', attestationStatus } });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client.release();
    }
  });

  router.post('/terminal/auth/challenge', requireSecureTransport, deviceChallengeLimiter, async (req, res, next) => {
    try {
      await cleanupExpiredDeviceChallenges();
      const deviceId = safeText(req.get('x-device-id'), 100).toLowerCase();
      const method = safeText(req.body?.method, 10).toUpperCase();
      const requestPath = safeText(req.body?.path, 300);
      const bodyHash = safeText(req.body?.bodyHash, 64).toLowerCase();
      const allowedTargets = new Set([
        'GET /api/time-tracking/terminal/status',
        'POST /api/time-tracking/terminal/resolve',
        'POST /api/time-tracking/terminal/device/info',
        'POST /api/time-tracking/terminal/nfc/challenge',
        'POST /api/time-tracking/terminal/nfc/discover',
        'POST /api/time-tracking/terminal/events/book',
        'POST /api/time-tracking/terminal/sync/batch',
        // Admin-Modus am Terminal (Ausweis + PIN)
        'POST /api/time-tracking/terminal/admin/identify',
        'POST /api/time-tracking/terminal/admin/login',
        'GET /api/time-tracking/terminal/admin/overview',
        'POST /api/time-tracking/terminal/admin/action',
        // Schluesselrotation: bestehender Geraeteschluessel autorisiert den Wechsel.
        'POST /api/time-tracking/terminal/key/rotate',
        // Separater Upload-Weg: erzeugt keine normale Buchung und keine
        // normalen Receipts. Aktive und gesperrte Geräte dürfen sichern,
        // widerrufene Geräte nicht (Schlüsselvertrauenswürdigkeit endet).
        'POST /api/time-tracking/terminal/quarantine/upload'
      ]);
      const target = `${method} ${requestPath}`;
      const isQuarantineUpload = target === 'POST /api/time-tracking/terminal/quarantine/upload';
      if (!deviceId || !allowedTargets.has(target) || !/^[a-f0-9]{64}$/.test(bodyHash)) {
        return res.status(400).json({ error: 'Ungültiges Authentifizierungsziel', code: 'invalid_auth_target' });
      }
      const result = await pool.query(
        `SELECT public_key_pem,security_status,status,activation_status
           FROM time_tracking_devices WHERE id=$1`,
        [deviceId]
      );
      if (!result.rows.length || !result.rows[0].public_key_pem) {
        return res.status(401).json({ error: 'Gerät nicht kryptografisch registriert', code: 'device_key_not_registered' });
      }
      const device = result.rows[0];
      const revokedDevice = device.security_status === 'revoked' || device.activation_status === 'revoked' || device.status === 'disabled';
      if (revokedDevice) {
        // Widerruf ist in beiden Richtungen absolut: keine Challenge, keine
        // Sicherung. Der dokumentierte manuelle Exportweg wird mitgeliefert,
        // damit der Verantwortliche die Daten ohne Gerätezugriff erhalten kann.
        return res.status(403).json({
          error: isQuarantineUpload ? 'Widerrufenes Gerät darf keine Quarantänesicherung senden' : 'Dieses Gerät wurde widerrufen',
          code: 'device_revoked',
          manualExportRequired: isQuarantineUpload,
          manualExportPath: isQuarantineUpload ? manualExportPath() : undefined
        });
      }
      if (isQuarantineUpload) {
        // Aktiv oder gesperrt darf in die Quarantäne: die Daten bleiben
        // gesichert, werden aber nicht automatisch freigeschaltet.
        if (!['active', 'blocked'].includes(device.security_status)) {
          return res.status(403).json({ error: 'Gerätestatus darf keine Quarantänesicherung senden', code: 'quarantine_device_state_denied' });
        }
      } else if (device.security_status !== 'active' && `${method} ${requestPath}` !== 'GET /api/time-tracking/terminal/status') {
        return res.status(403).json({ error: 'Gerät ist noch nicht freigeschaltet', code: `device_${device.security_status || 'pending'}` });
      }
      const id = crypto.randomUUID();
      const nonce = crypto.randomBytes(32).toString('base64url');
      await pool.query(
        `INSERT INTO time_tracking_device_auth_challenges
           (id,device_id,purpose,nonce,request_method,request_path,request_body_hash,expires_at,created_at)
         VALUES ($1,$2,'request',$3,$4,$5,$6,now()+interval '45 seconds',now())`,
        [id, deviceId, nonce, method, requestPath, bodyHash]
      );
      res.json({ challengeId: id, nonce, expiresInSeconds: 45 });
    } catch (error) {
      next(error);
    }
  });

  const terminalDeviceAuth = async (req, res, next) => {
    if (process.env.NODE_ENV === 'production' && !req.secure) {
      return res.status(426).json({ error: 'Gerätekommunikation benötigt TLS/HTTPS', code: 'https_required' });
    }
    const deviceId = safeText(req.get('x-device-id'), 100).toLowerCase();
    const challengeId = safeText(req.get('x-device-challenge'), 100);
    const signature = safeText(req.get('x-device-signature'), 2048);
    let client;
    try {
      const requestPath = req.originalUrl.split('?')[0];
      const isQuarantineUpload = req.method === 'POST' && requestPath === '/api/time-tracking/terminal/quarantine/upload';
      const deviceResult = await pool.query(
        'SELECT id,public_key_pem,security_status,status,activation_status FROM time_tracking_devices WHERE id=$1',
        [deviceId]
      );
      if (!deviceResult.rows.length || !deviceResult.rows[0].public_key_pem) {
        // Kein Ersatz-/Unverschlüsselungsweg: ohne registrierten Schlüssel
        // gibt es weder normale noch Quarantäne-Authentifizierung.
        if (isQuarantineUpload) {
          return res.status(401).json({ error: 'Quarantäne erfordert einen registrierten kryptografischen Schlüssel', code: 'device_key_not_registered' });
        }
        return next();
      }
      const device = deviceResult.rows[0];
      const trustStatus = quarantineTrustStatus(device);
      if (device.security_status === 'revoked' || device.activation_status === 'revoked' || device.status === 'disabled') {
        // Widerruf gilt auch für den Quarantäne-Upload: ein widerrufener
        // Schlüssel darf keine Daten mehr senden. Herkunft bleibt am Gerät
        // und im dokumentierten manuellen Exportweg erhalten.
        if (isQuarantineUpload) {
          return res.status(403).json({
            error: 'Widerrufenes Gerät darf keine Quarantänesicherung senden',
            code: 'device_revoked',
            manualExportRequired: true,
            manualExportPath: manualExportPath()
          });
        }
        return res.status(403).json({ error: 'Dieses Gerät wurde widerrufen', code: 'device_revoked' });
      }
      const isStatusRead = req.method === 'GET' && requestPath === '/api/time-tracking/terminal/status';
      if (isQuarantineUpload) {
        if (!['active', 'blocked'].includes(device.security_status)) {
          return res.status(403).json({ error: 'Gerätestatus darf keine Quarantänesicherung senden', code: 'quarantine_device_state_denied' });
        }
      } else if (device.security_status !== 'active' && !isStatusRead) {
        return res.status(403).json({ error: 'Gerät ist noch nicht freigeschaltet', code: `device_${device.security_status || 'pending'}` });
      }
      if (!challengeId || !signature) return res.status(401).json({ error: 'Geräte-Challenge und Signatur fehlen', code: 'device_signature_required' });
      const bodyHash = crypto.createHash('sha256').update(req.rawBody || Buffer.alloc(0)).digest('hex');
      client = await pool.connect();
      await client.query('BEGIN');
      const challengeResult = await client.query(
        `SELECT * FROM time_tracking_device_auth_challenges
          WHERE id=$1 AND device_id=$2 AND purpose='request'
            AND consumed_at IS NULL AND expires_at>now()
          FOR UPDATE`,
        [challengeId, deviceId]
      );
      if (!challengeResult.rows.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Geräte-Challenge abgelaufen oder bereits verwendet', code: 'device_challenge_invalid' });
      }
      const challenge = challengeResult.rows[0];
      if (challenge.request_method !== req.method || challenge.request_path !== requestPath || challenge.request_body_hash !== bodyHash) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'Anfrage stimmt nicht mit Geräte-Challenge überein', code: 'device_request_mismatch' });
      }
      const message = authChallengeMessage({
        challengeId: `${challenge.id}:${challenge.nonce}`,
        method: req.method,
        path: requestPath,
        bodyHash
      });
      const verifier = isQuarantineUpload ? verifyQuarantineDeviceSignature : verifyDeviceSignature;
      if (!verifier(device.public_key_pem, message, signature)) {
        await client.query('ROLLBACK');
        return res.status(401).json({
          error: isQuarantineUpload
            ? 'Quarantäne-Upload erfordert eine gültige ECDSA P-256-Signatur'
            : 'Gerätesignatur ungültig',
          code: isQuarantineUpload ? 'quarantine_device_signature_invalid' : 'device_signature_invalid'
        });
      }
      await client.query('UPDATE time_tracking_device_auth_challenges SET consumed_at=now() WHERE id=$1', [challengeId]);
      await client.query('UPDATE time_tracking_devices SET last_authenticated_at=now(),last_seen_at=now(),updated_at=now() WHERE id=$1', [deviceId]);
      await client.query('COMMIT');
      req.deviceAuth = { deviceId, securityStatus: device.security_status, trustStatus };
      next();
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client?.release();
    }
  };

  router.get('/bootstrap', requireSession(true), async (req, res, next) => {
    try {
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      const params = [];
      let devicesSql = 'SELECT * FROM time_tracking_devices ORDER BY created_at DESC';
      let tagsSql = 'SELECT * FROM time_tracking_tags ORDER BY created_at DESC';
      let eventsSql = 'SELECT * FROM time_tracking_events ORDER BY server_time DESC LIMIT 500';
      let correctionsSql = 'SELECT * FROM time_tracking_event_corrections ORDER BY created_at DESC LIMIT 500';

      if (!scope.full) {
        if (req.session.role === 'employee') {
          eventsSql = 'SELECT * FROM time_tracking_events WHERE employee_id=$1 ORDER BY server_time DESC LIMIT 500';
          correctionsSql = `SELECT c.* FROM time_tracking_event_corrections c
                            JOIN time_tracking_events e ON e.id=c.event_id
                            WHERE e.employee_id=$1
                            ORDER BY c.created_at DESC LIMIT 500`;
          params.push(req.session.employee_id);
        } else {
          eventsSql = `SELECT * FROM time_tracking_events
                       WHERE site_id = ANY($1::text[])
                       ORDER BY server_time DESC LIMIT 500`;
          correctionsSql = `SELECT c.* FROM time_tracking_event_corrections c
                            JOIN time_tracking_events e ON e.id=c.event_id
                            WHERE e.site_id = ANY($1::text[])
                            ORDER BY c.created_at DESC LIMIT 500`;
          params.push(scope.siteIds);
        }
        devicesSql = scope.siteIds?.length
          ? 'SELECT * FROM time_tracking_devices WHERE site_id=ANY($1::text[]) ORDER BY created_at DESC'
          : 'SELECT * FROM time_tracking_devices WHERE false';
        tagsSql = scope.siteIds?.length
          ? 'SELECT * FROM time_tracking_tags WHERE site_id=ANY($1::text[]) OR employee_id=ANY($2::text[]) ORDER BY created_at DESC'
          : 'SELECT * FROM time_tracking_tags WHERE false';
      }

      // Parameter nur uebergeben, wenn die Abfrage Platzhalter enthaelt -
      // sonst meldet PostgreSQL "bind message supplies 1 parameters,
      // but prepared statement requires 0" (HTTP 500 beim Speichern).
      const withParams = (sql, values) => (/\$\d/.test(sql) ? pool.query(sql, values) : pool.query(sql));
      const devices = await withParams(devicesSql, [scope.siteIds || []]);
      const tags = await withParams(tagsSql, [scope.siteIds || [], scope.employeeIds || []]);
      const events = await pool.query(eventsSql, params);
      const corrections = await pool.query(correctionsSql, params);
      res.json({
        devices: devices.rows.map(publicDevice),
        tags: tags.rows,
        events: events.rows,
        corrections: corrections.rows
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/tag-discoveries', authedRead, async (req, res, next) => {
    try {
      if (!['management', 'admin'].includes(req.session.role)) {
        return res.status(403).json({ error: 'Keine Berechtigung für das NFC-Scan-Log' });
      }
      const { rows } = await pool.query(
        `SELECT s.tag_id,s.first_seen_at,s.last_seen_at,s.scan_count,s.last_device_id,s.last_site_id,
                d.name AS device_name,t.id IS NOT NULL AS registered,t.employee_id,
                t.status AS tag_status,t.tag_type,t.label AS tag_label
           FROM time_tracking_tag_discoveries s
           LEFT JOIN time_tracking_devices d ON d.id=s.last_device_id
           LEFT JOIN time_tracking_tags t ON upper(t.id)=s.tag_id
          ORDER BY s.last_seen_at DESC
          LIMIT 200`
      );
      res.json({ discoveries: rows });
    } catch (error) {
      next(error);
    }
  });

  router.get('/devices', authedRead, async (req, res, next) => {
    try {
      if (req.session.role === 'employee') return res.status(403).json({ error: 'Keine Geräteverwaltung für Mitarbeiter' });
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      const { rows } = scope.full
        ? await pool.query(`SELECT d.*,
             CASE WHEN d.public_key_pem IS NOT NULL THEN 'public_key' WHEN d.legacy_auth_allowed THEN 'legacy_hmac' ELSE 'unusable' END AS authentication_mode, d.geofence_radius_m,
             CASE WHEN d.last_seen_at >= now()-interval '5 minutes' THEN 'online' ELSE 'offline' END AS connection_status,
             (SELECT max(e.server_time) FROM time_tracking_events e WHERE e.device_id=d.id) AS last_activity_at,
             (SELECT max(r.received_at) FROM time_tracking_sync_receipts r WHERE r.device_id=d.id) AS last_sync_at
             FROM time_tracking_devices d
             ORDER BY d.name`)
        : await pool.query(`SELECT d.*,
             CASE WHEN d.public_key_pem IS NOT NULL THEN 'public_key' WHEN d.legacy_auth_allowed THEN 'legacy_hmac' ELSE 'unusable' END AS authentication_mode,
             CASE WHEN d.last_seen_at >= now()-interval '5 minutes' THEN 'online' ELSE 'offline' END AS connection_status,
             (SELECT max(e.server_time) FROM time_tracking_events e WHERE e.device_id=d.id) AS last_activity_at,
             (SELECT max(r.received_at) FROM time_tracking_sync_receipts r WHERE r.device_id=d.id) AS last_sync_at
             FROM time_tracking_devices d
             WHERE d.site_id=ANY($1::text[])
             ORDER BY d.name`, [scope.siteIds]);
      res.json({ devices: rows.map(publicDevice) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/devices', authedMutation, (req, res) => {
    if (!['management', 'admin'].includes(req.session.role)) {
      return res.status(403).json({ error: 'Keine Geräteverwaltungsberechtigung' });
    }
    return res.status(410).json({
      error: 'Manuelle Geräteschlüssel wurden deaktiviert. Neue Android-Terminals müssen sich mit Android Keystore registrieren.',
      code: 'device_self_enrollment_required'
    });
  });

  router.patch('/devices/:id', authedMutation, async (req, res, next) => {
    try {
      if (!['management', 'admin'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Geräteverwaltungsberechtigung' });
      const id = safeText(req.params.id, 100);
      if (req.body?.status !== undefined || req.body?.siteId !== undefined) {
        return res.status(400).json({ error: 'Status und Objektzuordnung müssen über den Geräte-Workflow geändert werden', code: 'device_workflow_required' });
      }
      const name = req.body?.name === undefined ? null : safeText(req.body.name, 200);
      const siteId = req.body?.siteId === undefined ? null : safeText(req.body.siteId, 100);
      const status = req.body?.status === undefined ? null : req.body.status;
      if (status && !['active', 'suspended', 'disabled'].includes(status)) return res.status(400).json({ error: 'Ungültiger Gerätestatus' });
      if (siteId) {
        const site = await pool.query('SELECT id FROM sites WHERE id=$1', [siteId]);
        if (!site.rows.length) return res.status(404).json({ error: 'Objekt nicht gefunden' });
      }
      const existing = await pool.query('SELECT * FROM time_tracking_devices WHERE id=$1', [id]);
      if (!existing.rows.length) return res.status(404).json({ error: 'Gerät nicht gefunden' });
      const row = existing.rows[0];
      await pool.query(
        `UPDATE time_tracking_devices
           SET name=COALESCE($2,name),
               site_id=COALESCE($3,site_id),
               status=COALESCE($4,status),
               app_version=COALESCE($5,app_version),
               activation_status=CASE
                 WHEN $4='disabled' THEN 'revoked'
                 WHEN $4='active' THEN 'active'
                 ELSE activation_status
               END,
               activated_at=CASE WHEN $4='active' THEN COALESCE(activated_at,now()) ELSE activated_at END,
               updated_at=now()
         WHERE id=$1`,
        [id, name, siteId, status, req.body?.appVersion === undefined ? null : safeText(req.body.appVersion, 100)]
      );
      await pool.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, 'time_tracking_device_updated', { deviceId: id, before: row, after: req.body }]
      );
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.get('/devices/:id/details', authedRead, async (req, res, next) => {
    try {
      if (req.session.role === 'employee') return res.status(403).json({ error: 'Keine Geräteverwaltung für Mitarbeiter' });
      const id = safeText(req.params.id, 100);
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      const deviceRes = await pool.query(
        `SELECT d.*,
           CASE WHEN d.public_key_pem IS NOT NULL THEN 'public_key' WHEN d.legacy_auth_allowed THEN 'legacy_hmac' ELSE 'unusable' END AS authentication_mode,
           CASE WHEN d.last_seen_at >= now()-interval '5 minutes' THEN 'online' ELSE 'offline' END AS connection_status,
           (SELECT max(e.server_time) FROM time_tracking_events e WHERE e.device_id=d.id) AS last_activity_at,
           (SELECT max(r.received_at) FROM time_tracking_sync_receipts r WHERE r.device_id=d.id) AS last_sync_at
         FROM time_tracking_devices d
         WHERE d.id=$1`,
        [id]
      );
      if (!deviceRes.rows.length) return res.status(404).json({ error: 'Gerät nicht gefunden' });
      const device = deviceRes.rows[0];
      if (!scope.full && !scope.siteIds.includes(device.site_id)) {
        return res.status(403).json({ error: 'Gerät liegt außerhalb des Objektbereichs' });
      }
      const siteRes = await pool.query('SELECT id,data FROM sites WHERE id=$1', [device.site_id]);
      const eventsRes = await pool.query(
        `SELECT id,operation_id,employee_id,tag_id,event_type,server_time,effective_time,state_after,status,source
           FROM time_tracking_events
          WHERE device_id=$1
          ORDER BY server_time DESC
          LIMIT 50`,
        [id]
      );
      const syncRes = await pool.query(
        `SELECT operation_id,status,server_status,event_id,error_code,error_detail,received_at
           FROM time_tracking_sync_receipts
          WHERE device_id=$1
          ORDER BY received_at DESC
          LIMIT 50`,
        [id]
      );
      const historyRes = await pool.query(
        `SELECT id,actor_id,action,detail,created_at
           FROM time_tracking_device_events
          WHERE device_id=$1
          ORDER BY created_at DESC
          LIMIT 100`,
        [id]
      );
      res.json({
        device: publicDevice(device),
        site: siteRes.rows[0] || null,
        activity: eventsRes.rows,
        sync: syncRes.rows,
        history: historyRes.rows
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/devices/:id/history', authedRead, async (req, res, next) => {
    try {
      if (req.session.role === 'employee') return res.status(403).json({ error: 'Keine Geräteverwaltung für Mitarbeiter' });
      const id = safeText(req.params.id, 100);
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      const deviceRes = await pool.query('SELECT id,site_id FROM time_tracking_devices WHERE id=$1', [id]);
      if (!deviceRes.rows.length) return res.status(404).json({ error: 'Gerät nicht gefunden' });
      if (!scope.full && !scope.siteIds.includes(deviceRes.rows[0].site_id)) {
        return res.status(403).json({ error: 'Gerät liegt außerhalb des Objektbereichs' });
      }
      const { rows } = await pool.query(
        `SELECT id,actor_id,action,detail,created_at
           FROM time_tracking_device_events
          WHERE device_id=$1
          ORDER BY created_at DESC
          LIMIT 200`,
        [id]
      );
      res.json({ deviceId: id, history: rows });
    } catch (error) {
      next(error);
    }
  });

  router.post('/devices/:id/action', authedMutation, async (req, res, next) => {
    const client = await pool.connect();
    try {
      if (!['management', 'admin', 'site_lead'].includes(req.session.role)) {
        return res.status(403).json({ error: 'Keine Geräteverwaltungsberechtigung' });
      }
      const id = safeText(req.params.id, 100);
      const action = safeText(req.body?.action, 50);
      const scope = ['management', 'admin'].includes(req.session.role)
        ? { full: true, siteIds: null }
        : scopedSiteAndEmployeeIds(await readState(pool), req.session);
      await client.query('BEGIN');
      const existing = await client.query('SELECT * FROM time_tracking_devices WHERE id=$1 FOR UPDATE', [id]);
      if (!existing.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Gerät nicht gefunden' });
      }
      const before = existing.rows[0];
      if (!scope.full && (!before.site_id || !scope.siteIds.includes(before.site_id))) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Gerät liegt außerhalb des Objektbereichs' });
      }
      if (action === 'geofence') {
        if (!['management', 'admin'].includes(req.session.role)) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Radius darf nur die Geschäftsführung oder ein Administrator setzen' });
        }
        const raw = req.body?.radiusM;
        const radius = raw === null || raw === '' || raw === 0 || raw === '0' ? null : Number(raw);
        if (radius !== null && (!Number.isInteger(radius) || radius < 10 || radius > 100000)) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Radius muss zwischen 10 und 100000 Metern liegen (oder leer zum Ausschalten)' });
        }
        const updated = await client.query('UPDATE time_tracking_devices SET geofence_radius_m=$2, updated_at=now() WHERE id=$1 RETURNING geofence_radius_m', [id, radius]);
        await client.query(
          'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
          [req.session.user_id, 'time_tracking_device_geofence', { deviceId: id, radiusM: radius }]
        );
        await client.query('COMMIT');
        return res.json({ ok: true, deviceId: id, geofenceRadiusM: updated.rows[0].geofence_radius_m });
      }
      let targetStatus = before.security_status || (before.status === 'suspended' ? 'blocked' : before.status === 'disabled' ? 'revoked' : 'active');
      let assignedSiteId = before.site_id;
      if (action === 'approve') {
        targetStatus = 'approved';
        assignedSiteId = safeText(req.body?.siteId, 100);
      } else if (action === 'activate') {
        targetStatus = 'active';
      } else if (action === 'suspend' || action === 'block') {
        targetStatus = 'blocked';
      } else if (action === 'disable' || action === 'revoke') {
        targetStatus = 'revoked';
      } else if (action === 'reassign') {
        assignedSiteId = safeText(req.body?.siteId, 100);
      } else {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Ungültige Geräteaktion', code: 'invalid_device_action' });
      }

      if (action === 'approve' || action === 'reassign') {
        const site = assignedSiteId
          ? await client.query('SELECT id FROM sites WHERE id=$1', [assignedSiteId])
          : { rows: [] };
        if (!assignedSiteId || !site.rows.length) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Zielobjekt nicht gefunden', code: 'site_not_found' });
        }
        if (!scope.full && !scope.siteIds.includes(assignedSiteId)) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Zielobjekt liegt außerhalb des Objektbereichs' });
        }
      }

      if (action !== 'reassign') {
        const from = before.security_status || 'active';
        if (!canTransitionDeviceStatus(from, targetStatus)) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            error: `Statuswechsel ${from} → ${targetStatus} ist nicht zulässig`,
            code: 'invalid_device_status_transition'
          });
        }
        if (action === 'approve' && from !== 'pending') {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Nur ausstehende Geräte können freigegeben werden', code: 'device_not_pending' });
        }
        if (action === 'activate' && !['approved', 'blocked'].includes(from)) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Gerät muss zuerst freigegeben sein', code: 'device_approval_required' });
        }
        if (action === 'activate' && !before.public_key_pem) {
          // Legacy devices remain usable for compatibility, but are never upgraded
          // into key-authenticated devices by a status toggle.
          targetStatus = 'active';
        }
      }

      const legacyStatus = targetStatus === 'active' ? 'active' : targetStatus === 'revoked' ? 'disabled' : 'suspended';
      const detail = {
        fromStatus: before.security_status,
        toStatus: targetStatus,
        fromSiteId: before.site_id,
        toSiteId: assignedSiteId,
        attestationStatus: before.attestation_status || 'not_provided'
      };
      await client.query(
        `UPDATE time_tracking_devices
            SET site_id=$2,
                status=$3,
                activation_status=$4,
                security_status=$4,
                activated_at=CASE WHEN $4='active' THEN COALESCE(activated_at,now()) ELSE activated_at END,
                activated_by=CASE WHEN $4='active' THEN $5 ELSE activated_by END,
                approved_at=CASE WHEN $4='approved' THEN now() ELSE approved_at END,
                approved_by=CASE WHEN $4='approved' THEN $5 ELSE approved_by END,
                revoked_at=CASE WHEN $4='revoked' THEN now() ELSE revoked_at END,
                revoked_by=CASE WHEN $4='revoked' THEN $5 ELSE revoked_by END,
                updated_at=now()
          WHERE id=$1`,
        [id, assignedSiteId, legacyStatus, targetStatus, req.session.user_id]
      );
      const eventId = crypto.randomUUID();
      await client.query(
        `INSERT INTO time_tracking_device_events
           (id,device_id,actor_id,action,detail,created_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,now())`,
        [eventId, id, req.session.user_id, action, JSON.stringify(detail)]
      );
      await client.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, `time_tracking_device_${action}`, { deviceId: id, before: publicDevice(before), detail }]
      );
      await client.query('COMMIT');
      res.json({ ok: true, deviceId: id, action, securityStatus: targetStatus, siteId: assignedSiteId, detail });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client.release();
    }
  });

  router.get('/tags', authedRead, async (req, res, next) => {
    try {
      if (req.session.role === 'employee') return res.status(403).json({ error: 'Keine Tag-Verwaltung für Mitarbeiter' });
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      const { rows } = scope.full
        ? await pool.query('SELECT * FROM time_tracking_tags ORDER BY id')
        : await pool.query('SELECT * FROM time_tracking_tags WHERE site_id=ANY($1::text[]) OR employee_id=ANY($2::text[]) ORDER BY id', [scope.siteIds, scope.employeeIds]);
      res.json({ tags: rows });
    } catch (error) {
      next(error);
    }
  });

  router.post('/tags', authedMutation, async (req, res, next) => {
    try {
      if (!['management', 'admin'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Tag-Verwaltungsberechtigung' });
      const id = safeText(req.body?.id, 200).toUpperCase();
      const tagType = req.body?.tagType;
      const siteId = req.body?.siteId ? safeText(req.body.siteId, 100) : null;
      const employeeId = req.body?.employeeId ? safeText(req.body.employeeId, 100) : null;
      const status = ['active', 'suspended', 'disabled'].includes(req.body?.status) ? req.body.status : 'active';
      if (!id || !['standard', 'secure'].includes(tagType)) return res.status(400).json({ error: 'Tag-ID und gültiger Tag-Typ sind erforderlich' });
      if (siteId) {
        const site = await pool.query('SELECT id FROM sites WHERE id=$1', [siteId]);
        if (!site.rows.length) return res.status(404).json({ error: 'Objekt nicht gefunden' });
      }
      if (employeeId) {
        const employee = await pool.query('SELECT id FROM employees WHERE id=$1', [employeeId]);
        if (!employee.rows.length) return res.status(404).json({ error: 'Mitarbeiter nicht gefunden' });
      }
      await pool.query(
        `INSERT INTO time_tracking_tags
           (id,tag_type,site_id,employee_id,status,label,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,now(),now())
         ON CONFLICT (id) DO UPDATE
           SET tag_type=EXCLUDED.tag_type,site_id=EXCLUDED.site_id,
               employee_id=EXCLUDED.employee_id,status=EXCLUDED.status,
               label=EXCLUDED.label,updated_at=now()`,
        [id, tagType, siteId, employeeId, status, safeText(req.body?.label, 200)]
      );
      await pool.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, 'time_tracking_tag_registered', { tagId: id, tagType, siteId, employeeId, status }]
      );
      res.status(201).json({ tag: { id, tagType, siteId, employeeId, status } });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/tags/:id', authedMutation, async (req, res, next) => {
    try {
      if (!['management', 'admin'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Tag-Verwaltungsberechtigung' });
      // Admin-Ausweise (PIN fuer die Verwaltung am Terminal) darf ausschliesslich
      // ein Administrator setzen oder aendern - unabhaengig von der Oberflaeche.
      const touchesAdmin = ['isAdmin', 'adminPin', 'adminUserId']
        .some((key) => Object.prototype.hasOwnProperty.call(req.body || {}, key));
      if (touchesAdmin && req.session.role !== 'admin') {
        return res.status(403).json({ error: 'Nur ein Administrator darf Admin-Ausweise vergeben' });
      }
      const id = safeText(req.params.id, 200);
      const status = req.body?.status;
      if (status && !['active', 'suspended', 'disabled'].includes(status)) return res.status(400).json({ error: 'Ungültiger Tagstatus' });
      const existing = await pool.query('SELECT * FROM time_tracking_tags WHERE id=$1', [id]);
      if (!existing.rows.length) return res.status(404).json({ error: 'Tag nicht gefunden' });
      await pool.query(
        `UPDATE time_tracking_tags
           SET status=COALESCE($2,status),
               label=COALESCE($3,label),
               site_id=CASE WHEN $4::boolean THEN $5 ELSE site_id END,
               employee_id=CASE WHEN $6::boolean THEN $7 ELSE employee_id END,
               is_admin=CASE WHEN $8::boolean THEN $9 ELSE is_admin END,
               admin_user_id=CASE WHEN $8::boolean THEN $10 ELSE admin_user_id END,
               admin_pin_hash=CASE WHEN $8::boolean AND $11::text IS NOT NULL THEN $11 ELSE admin_pin_hash END,
               admin_failed_attempts=CASE WHEN $8::boolean THEN 0 ELSE admin_failed_attempts END,
               admin_locked_until=CASE WHEN $8::boolean THEN NULL ELSE admin_locked_until END,
               updated_at=now()
         WHERE id=$1`,
        [id, status || null, req.body?.label === undefined ? null : safeText(req.body.label, 200),
         Object.prototype.hasOwnProperty.call(req.body || {}, 'siteId'), req.body?.siteId ? safeText(req.body.siteId, 100) : null,
         Object.prototype.hasOwnProperty.call(req.body || {}, 'employeeId'), req.body?.employeeId ? safeText(req.body.employeeId, 100) : null,
         Object.prototype.hasOwnProperty.call(req.body || {}, 'isAdmin'),
         Boolean(req.body?.isAdmin),
         req.body?.adminUserId ? safeText(req.body.adminUserId, 100) : null,
         req.body?.adminPin ? hashPin(String(req.body.adminPin)) : null]
      );
      await pool.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, 'time_tracking_tag_updated', { tagId: id, update: req.body }]
      );
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/tags/:id', authedMutation, async (req, res, next) => {
    try {
      if (!['management', 'admin'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Tag-Verwaltungsberechtigung' });
      const id = safeText(req.params.id, 200);
      const existing = await pool.query('SELECT id FROM time_tracking_tags WHERE id=$1', [id]);
      if (!existing.rows.length) return res.status(404).json({ error: 'Tag nicht gefunden' });
      try {
        await pool.query('DELETE FROM time_tracking_tags WHERE id=$1', [id]);
      } catch (error) {
        if (error.code === '23503') {
          return res.status(409).json({
            error: 'Tag wird noch von Buchungen, Challenges oder einem Terminal verwendet und kann nicht gelöscht werden. Bitte stattdessen sperren.',
            code: 'tag_in_use'
          });
        }
        throw error;
      }
      await pool.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, 'time_tracking_tag_deleted', { tagId: id }]
      );
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.post('/nfc/challenge', authedMutation, async (req, res, next) => {
    try {
      if (!['management', 'admin', 'dispatcher', 'site_lead', 'employee'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
      const deviceId = safeText(req.body?.deviceId, 100);
      const tagId = safeText(req.body?.tagId, 200);
      const deviceToken = req.get('x-device-token') || '';
      if (!deviceToken) return res.status(401).json({ error: 'Gerätefreischaltung erforderlich', code: 'device_token_required' });
      const device = await pool.query('SELECT * FROM time_tracking_devices WHERE id=$1', [deviceId]);
      if (!device.rows.length || device.rows[0].status !== 'active') return res.status(404).json({ error: 'Gerät nicht gefunden oder gesperrt' });
      const validDeviceToken = await verifyDeviceToken(pool, deviceId, deviceToken, settingsSecret);
      if (!validDeviceToken) return res.status(401).json({ error: 'Gerätetoken ungültig', code: 'invalid_device_token' });
      const tag = await pool.query('SELECT * FROM time_tracking_tags WHERE id=$1', [tagId]);
      if (!tag.rows.length || tag.rows[0].status !== 'active') return res.status(404).json({ error: 'Tag nicht gefunden oder gesperrt' });
      if (tag.rows[0].tag_type !== 'secure') return res.status(400).json({ error: 'Tag ist kein sicherer NFC-Tag' });
      if (tag.rows[0].site_id && tag.rows[0].site_id !== device.rows[0].site_id) return res.status(409).json({ error: 'Tag und Gerät gehören zu verschiedenen Objekten' });
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      if (!scope.full && !scope.siteIds.includes(device.rows[0].site_id) && !scope.employeeIds.length) return res.status(403).json({ error: 'Gerät liegt außerhalb des Objektbereichs' });
      const id = crypto.randomUUID();
      const nonce = crypto.randomBytes(32).toString('base64url');
      await pool.query(
        `INSERT INTO time_tracking_tag_challenges
           (id,nonce,device_id,tag_id,expires_at,created_at)
         VALUES ($1,$2,$3,$4,now()+interval '5 minutes',now())`,
        [id, nonce, deviceId, tagId]
      );
      res.json({ challengeId: id, nonce, expiresInSeconds: 300 });
    } catch (error) {
      next(error);
    }
  });

  async function verifyTerminalDevice(client, deviceId, deviceToken, deviceAuth = null) {
    if (!deviceId) {
      return { ok: false, httpStatus: 401, code: 'device_token_required', error: 'Geräteauthentifizierung erforderlich' };
    }
    const { rows } = await client.query(
      'SELECT * FROM time_tracking_devices WHERE id=$1 FOR UPDATE',
      [deviceId]
    );
    if (!rows.length) {
      return { ok: false, httpStatus: 404, code: 'device_not_found', error: 'Gerät nicht gefunden' };
    }
    const device = rows[0];
    if (device.public_key_pem) {
      if (!deviceAuth || deviceAuth.deviceId !== deviceId) {
        return { ok: false, httpStatus: 401, code: 'device_signature_required', error: 'Kryptografische Geräteauthentifizierung erforderlich' };
      }
    } else if (!await verifyDeviceToken(client, deviceId, deviceToken, settingsSecret)) {
      return { ok: false, httpStatus: 401, code: 'invalid_device_token', error: 'Gerätetoken ungültig' };
    }
    if (device.security_status === 'revoked' || device.activation_status === 'revoked' || device.status === 'disabled') {
      return { ok: false, httpStatus: 403, code: 'device_revoked', error: 'Gerät wurde widerrufen' };
    }
    if (device.security_status !== 'active' || device.status !== 'active' || device.activation_status !== 'active') {
      const code = device.security_status === 'pending' ? 'device_pending' : 'device_blocked';
      return { ok: false, httpStatus: 403, code, error: 'Gerät ist noch nicht freigeschaltet oder gesperrt' };
    }
    return { ok: true, device };
  }

  async function terminalTagAndShift(client, body, device) {
    const tagId = safeText(body?.tagId, 200);
    if (!tagId) {
      return { ok: false, httpStatus: 400, code: 'tag_required', error: 'NFC-Tag-ID ist erforderlich' };
    }
    const { rows } = await client.query(
      'SELECT * FROM time_tracking_tags WHERE id=$1',
      [tagId]
    );
    if (!rows.length) {
      return { ok: false, httpStatus: 404, code: 'tag_not_found', error: 'Tag nicht gefunden' };
    }
    const tag = rows[0];
    if (tag.status !== 'active') {
      return { ok: false, httpStatus: 403, code: 'tag_suspended', error: 'Tag ist gesperrt' };
    }
    if (!tag.employee_id) {
      return { ok: false, httpStatus: 409, code: 'tag_employee_required', error: 'Tag ist keinem Mitarbeiter zugeordnet' };
    }
    if (tag.site_id && tag.site_id !== device.site_id) {
      return { ok: false, httpStatus: 409, code: 'tag_site_mismatch', error: 'Tag und Gerät gehören zu verschiedenen Objekten' };
    }
    return { ok: true, tag };
  }

  async function preconsumeSecureTagChallenge(client, body, deviceAuth = null, deviceToken = '') {
    const deviceId = safeText(body?.deviceId, 100);
    const tagId = safeText(body?.tagId, 200);
    if (!deviceId || !tagId) return { ok: true, consumed: false };
    const tagType = await client.query('SELECT tag_type FROM time_tracking_tags WHERE id=$1', [tagId]);
    if (!tagType.rows.length || tagType.rows[0].tag_type !== 'secure') return { ok: true, consumed: false };
    const deviceResult = await verifyTerminalDevice(client, deviceId, deviceToken, deviceAuth);
    if (!deviceResult.ok) return deviceResult;
    const device = deviceResult.device;
    const tagResult = await terminalTagAndShift(client, { tagId }, device);
    if (!tagResult.ok) return tagResult;

    const challengeId = safeText(body?.challengeId, 100);
    const proof = safeText(body?.secureProof, 200);
    if (!challengeId || !proof) {
      return { ok: false, httpStatus: 400, code: 'secure_challenge_required', error: 'Sicherer Tag benötigt Challenge und Proof' };
    }
    const challengeRes = await client.query(
      `SELECT * FROM time_tracking_tag_challenges
        WHERE id=$1 AND device_id=$2 AND tag_id=$3
          AND consumed_at IS NULL AND expires_at>now()`,
      [challengeId, deviceId, tagId]
    );
    if (!challengeRes.rows.length) {
      return { ok: false, httpStatus: 409, code: 'challenge_invalid', error: 'Challenge ist ungültig, abgelaufen oder bereits verwendet' };
    }
    const challenge = challengeRes.rows[0];
    const validProof = device.public_key_pem
      ? verifyDeviceSignature(
          device.public_key_pem,
          secureTagProofMessage({ deviceId, tagId, challengeId, nonce: challenge.nonce }),
          proof
        )
      : (() => {
          const secret = decryptSecret(device.registration_secret_enc, settingsSecret);
          const expected = secret
            ? crypto.createHmac('sha256', secret).update(challenge.nonce).digest('base64url')
            : '';
          return expected.length === proof.length &&
            crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(proof));
        })();
    if (!validProof) {
      return { ok: false, httpStatus: 403, code: 'secure_proof_invalid', error: 'Sicherer Tag konnte nicht authentifiziert werden' };
    }
    const consumed = await client.query(
      `UPDATE time_tracking_tag_challenges
          SET consumed_at=now()
        WHERE id=$1 AND device_id=$2 AND tag_id=$3
          AND consumed_at IS NULL AND expires_at>now()
        RETURNING id`,
      [challengeId, deviceId, tagId]
    );
    if (!consumed.rows.length) {
      return { ok: false, httpStatus: 409, code: 'challenge_invalid', error: 'Challenge wurde bereits verwendet' };
    }
    return { ok: true, consumed: true };
  }

  async function prepareSecureTagChallengeForOperation(client, body, deviceAuth = null, deviceToken = '') {
    body._secureChallengeConsumed = false;
    body._secureChallengeError = null;
    const operationId = safeText(body?.operationId, 100);
    if (!operationId) return;
    const existing = await client.query(
      'SELECT operation_id FROM time_tracking_sync_receipts WHERE operation_id=$1',
      [operationId]
    );
    if (existing.rows.length) return;
    const result = await preconsumeSecureTagChallenge(client, body, deviceAuth, deviceToken);
    if (result.ok) body._secureChallengeConsumed = result.consumed === true;
    else body._secureChallengeError = result;
  }

  async function matchingShiftForNow(client, employeeId, siteId, reference = new Date(), timeZone = TIMEZONE) {
    const now = new Date();
    const local = zonedParts(reference, timeZone);
    const { rows } = local ? await client.query(
      `SELECT id,site_id,date,start_time,end_time,employee_id,data->>$$label$$ AS label
         FROM shifts
        WHERE employee_id=$1 AND site_id=$2
        ORDER BY date,start_time`,
      [employeeId, siteId]
    ) : { rows: [] };
    const matching = local ? rows.filter(shift => shiftContainsTime(shift, local)) : [];
    return { now, local, shifts: rows, matching };
  }

  // Loest eine manuelle Buchung auf die Schicht, die den Zeitpunkt enthaelt.
  // Wichtig fuer Nachtschichten: ein Zeitpunkt am Anfang des Nachttages gehoert
  // der Schicht des Vortages, nicht der nachfolgenden Schicht.
  async function resolveShiftForEvent(client, employeeId, siteId, eventTimeIso) {
    const local = zonedTimeParts(eventTimeIso, TIMEZONE);
    if (!local) return null;
    const windowStart = new Date(`${local.date}T00:00:00Z`);
    windowStart.setUTCDate(windowStart.getUTCDate() - 1);
    const from = windowStart.toISOString().slice(0, 10);
    const { rows } = await client.query(
      `SELECT id,employee_id,site_id,date,start_time,end_time
         FROM shifts
        WHERE employee_id=$1 AND site_id=$2
          AND date >= $3::date AND date <= $4::date`,
      [employeeId, siteId, from, local.date]
    );
    return resolveShiftForTime(rows, employeeId, siteId, eventTimeIso, TIMEZONE);
  }

  async function recordTerminalReceipt(client, body, result, deviceId, tagId, employeeId) {
    const operationId = safeText(body?.operationId, 100);
    if (!operationId) return;
    const payloadHash = fingerprint(body);
    const status = result?.code === 'operation_conflict'
      ? 'conflict'
      : 'rejected';
    await client.query(
      `INSERT INTO time_tracking_sync_receipts
         (operation_id,payload_hash,status,device_id,tag_id,employee_id,error_code,error_detail,server_status,received_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
       ON CONFLICT (operation_id) DO NOTHING`,
      [operationId, payloadHash, status, deviceId || null, tagId || null, employeeId || null,
       result?.code || 'request_rejected', safeText(result?.error || '', 500), status]
    );
  }

  router.get('/terminal/status', terminalDeviceAuth, async (req, res, next) => {
    try {
      const deviceId = safeText(req.get('x-device-id'), 100);
      const deviceToken = safeText(req.get('x-device-token'), 200);
      const client = await pool.connect();
      try {
        const securityState = await client.query(
          'SELECT id,status,activation_status,security_status,app_version,last_seen_at,public_key_pem FROM time_tracking_devices WHERE id=$1',
          [deviceId]
        );
        if (securityState.rows.length && securityState.rows[0].public_key_pem && securityState.rows[0].security_status !== 'active') {
          if (!req.deviceAuth || req.deviceAuth.deviceId !== deviceId) {
            return res.status(401).json({ error: 'Gerätesignatur fehlt oder ist ungültig', code: 'device_signature_required' });
          }
          const pendingDevice = securityState.rows[0];
          const statusMessage = pendingDevice.security_status === 'pending'
            ? 'Freischaltung durch die Verwaltung erforderlich.'
            : pendingDevice.security_status === 'blocked'
              ? 'Dieses Gerät wurde gesperrt.'
              : 'Gerät ist noch nicht einsatzbereit.';
          return res.json({
            ok: true,
            connection: 'online',
            device: {
              id: pendingDevice.id,
              status: pendingDevice.status,
              activationStatus: pendingDevice.security_status,
              securityStatus: pendingDevice.security_status,
              appVersion: pendingDevice.app_version,
              lastSeenAt: pendingDevice.last_seen_at
            },
            site: null,
            sync: { status: pendingDevice.security_status, message: statusMessage, pendingCount: null }
          });
        }
        const deviceResult = await verifyTerminalDevice(client, deviceId, deviceToken, req.deviceAuth);
        if (!deviceResult.ok) {
          return res.status(deviceResult.httpStatus).json({ error: deviceResult.error, code: deviceResult.code });
        }
        const device = deviceResult.device;
        const site = await client.query(
          `SELECT id, data
             FROM sites
            WHERE id=$1`,
          [device.site_id]
        );
        await client.query(
          'UPDATE time_tracking_devices SET last_seen_at=now(),updated_at=now() WHERE id=$1',
          [device.id]
        );
        // Pausen-Erinnerung: Der Server liefert den offenen Pausenbeginn mit,
        // damit das Terminal nach 30 Minuten akustisch gemahnen kann. Die Uhr
        // des Handys entscheidet dabei nicht über die Pausendauer.
        // Maßgeblich ist der jeweils LETZTE Zustand je Mitarbeiter: Nur wenn
        // dieser 'on_break' ist, läuft noch eine Pause – eine ältere,
        // inzwischen beendete Pause darf nicht weiter mahnen.
        const openBreak = await client.query(
          `WITH current_employee AS (
             SELECT employee_id
               FROM time_tracking_events
              WHERE device_id=$1 AND status='accepted'
              ORDER BY COALESCE(effective_time, server_time) DESC, server_time DESC
              LIMIT 1
           ),
           last_state AS (
             SELECT DISTINCT ON (employee_id)
                    employee_id, id AS event_id, state_after,
                    COALESCE(effective_time, server_time) AS at_time
               FROM time_tracking_events
              WHERE site_id=$2
                AND employee_id=(SELECT employee_id FROM current_employee)
                AND status='accepted'
              ORDER BY employee_id, COALESCE(effective_time, server_time) DESC, server_time DESC
           )
           SELECT event_id, employee_id, at_time AS started_at
             FROM last_state
            WHERE state_after='on_break'
            ORDER BY at_time ASC
            LIMIT 1`,
          [device.id, device.site_id]
        );
        let breakInfo = breakReminder(
          openBreak.rows.length ? 'on_break' : null,
          openBreak.rows[0]?.started_at
        );
        // Automatisches Ausbuchen nach zu langer Pause (Einstellung in der
        // Zeiterfassung, Standard 30 Minuten). Der Server bucht selbst aus -
        // mit derselben Buchung wie ein manuelles Gehen, damit der
        // Stundenzettel stimmt.
        let autoCheckedOutAt = null;
        try {
          const autoLimit = Number((await getServerSettings(pool, false)).breakAutoCheckoutMinutes);
          if (openBreak.rows.length && shouldAutoCheckOut('on_break', openBreak.rows[0].started_at, new Date().toISOString(), autoLimit)) {
            const employeeId = (await client.query(
              `SELECT employee_id FROM time_tracking_events WHERE id=$1`, [openBreak.rows[0].event_id])).rows[0]?.employee_id;
            if (employeeId) {
              await lockEmployee(client, employeeId);
              const latestForEmployee = await latestEvent(client, employeeId);
              if (latestForEmployee?.state_after === 'on_break') {
                const id = crypto.randomUUID();
                const operationId = 'auto-break-' + id;
                const hash = sha256(operationId);
                const at = new Date().toISOString();
                await client.query(
                  `INSERT INTO time_tracking_events
                     (id,operation_id,payload_hash,sequence_no,employee_id,site_id,shift_id,device_id,tag_id,event_type,client_time,server_time,effective_time,state_after,status,source)
                   VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,$8,'check_out',$9,$9,$9,'checked_out','accepted','auto_break_limit')`,
                  [id, operationId, hash, employeeId, latestForEmployee.site_id, latestForEmployee.shift_id || null,
                   device.id, latestForEmployee.tag_id, at]);
                await client.query(
                  'INSERT INTO audit_log (actor_id,action,detail) VALUES (NULL,$1,$2)',
                  ['time_tracking_auto_checkout', { eventId: id, employeeId, at, reason: `Pause laenger als ${autoLimit} Minuten`, limitMinutes: autoLimit }]);
                autoCheckedOutAt = at;
                breakInfo = { ...breakInfo, overdue: false, autoCheckedOut: true };
              }
            }
          }
        } catch (autoError) {
          console.error('Automatisches Ausbuchen fehlgeschlagen:', autoError.message);
        }
        res.json({
          ok: true,
          serverTime: new Date().toISOString(),
          connection: 'online',
          device: {
            id: device.id,
            name: device.name,
            status: device.status,
            activationStatus: device.activation_status,
            securityStatus: device.security_status || 'active',
            appVersion: device.app_version,
            lastSeenAt: new Date().toISOString()
          },
          site: {
            id: device.site_id,
            name: site.rows[0]?.data?.name || device.site_id
          },
          breakReminder: breakInfo,
          sync: {
            status: 'server_connected',
            pendingCount: null
          }
        });
      } finally {
        client.release();
      }
    } catch (error) {
      next(error);
    }
  });

  // ---- Admin-Ausweis am Terminal (Karte + PIN) -------------------------
  // Der Admin haelt seinen Ausweis an das Terminal. Nur bei einem
  // Admin-Ausweis fragt das Terminal nach der PIN (isAdmin in der Antwort).
  // Erst Ausweis + richtige PIN ergeben eine Admin-Sitzung mit beschraenkten
  // Verwaltungsrechten (Freigeben/Sperren von Geraeten und Ausweisen, Scan-Log).
  const ADMIN_SESSION_MINUTES = 15;
  const adminSessions = new Map(); // token -> { userId, role, tagId, expiresAt }

  function adminSessionFromRequest(req) {
    const token = safeText(req.get('x-admin-session'), 200);
    if (!token) return null;
    const entry = adminSessions.get(token);
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) { adminSessions.delete(token); return null; }
    return entry;
  }

  async function requireAdminSession(req, res) {
    const session = adminSessionFromRequest(req);
    if (!session) {
      res.status(401).json({ error: 'Admin-Anmeldung am Terminal erforderlich', code: 'admin_session_required' });
      return null;
    }
    // Die Sitzung gehoert zu genau dem Terminal, an dem die PIN eingegeben wurde.
    const deviceId = safeText(req.get('x-device-id'), 100).toLowerCase();
    if (!session.deviceId || session.deviceId !== deviceId) {
      res.status(403).json({ error: 'Admin-Sitzung gehört zu einem anderen Gerät', code: 'admin_session_device_mismatch' });
      return null;
    }
    // Rolle und Aktivstatus des Kontos werden bei jeder Aktion frisch geprueft:
    // ein inzwischen gesperrtes Konto verliert seine Verwaltungsrechte sofort.
    const user = (await pool.query('SELECT id,role,status,site_ids FROM users WHERE id=$1', [session.userId])).rows[0];
    if (!user || user.status !== 'Aktiv') {
      adminSessions.delete(safeText(req.get('x-admin-session'), 200));
      res.status(403).json({ error: 'Benutzerkonto ist nicht mehr aktiv', code: 'admin_user_inactive' });
      return null;
    }
    session.role = user.role;
    session.siteIds = user.site_ids || [];
    if (!['management', 'admin', 'dispatcher', 'site_lead'].includes(user.role)) {
      res.status(403).json({ error: 'Diese Rolle darf die Verwaltung nicht nutzen', code: 'admin_role_not_allowed' });
      return null;
    }
    return session;
  }

  // Schritt 1: Ausweis erkannt - ist es ein Admin-Ausweis?
  router.post('/terminal/admin/identify', terminalDeviceAuth, async (req, res, next) => {
    try {
      const tagId = safeText(req.body?.tagId, 200).toUpperCase();
      if (!tagId) return res.status(400).json({ error: 'Ausweis-ID fehlt' });
      const { rows } = await pool.query(
        'SELECT id,is_admin,admin_user_id,status FROM time_tracking_tags WHERE upper(id)=$1', [tagId]);
      const tag = rows[0];
      // Normale Ausweise: keine PIN-Abfrage, keine Admin-Anmeldung.
      if (!tag || !tag.is_admin) return res.json({ ok: true, isAdmin: false });
      if (tag.status !== 'active') return res.status(403).json({ error: 'Admin-Ausweis ist gesperrt', code: 'admin_tag_suspended' });
      const user = (await pool.query('SELECT id,name,role,status FROM users WHERE id=$1', [tag.admin_user_id])).rows[0];
      if (!user || user.status !== 'Aktiv') return res.status(403).json({ error: 'Kein aktives Benutzerkonto am Admin-Ausweis', code: 'admin_user_inactive' });
      return res.json({ ok: true, isAdmin: true, pinRequired: true, userName: user.name, role: user.role });
    } catch (error) { next(error); }
  });

  // Schritt 2: PIN eingeben -> Admin-Sitzung
  router.post('/terminal/admin/login', terminalDeviceAuth, async (req, res, next) => {
    try {
      const tagId = safeText(req.body?.tagId, 200).toUpperCase();
      const pin = String(req.body?.pin || '');
      if (!tagId || !isValidPinFormat(pin)) return res.status(400).json({ error: 'PIN mit 4 bis 12 Ziffern erforderlich' });
      const { rows } = await pool.query(
        'SELECT id,is_admin,admin_user_id,admin_pin_hash,status,admin_failed_attempts,admin_locked_until FROM time_tracking_tags WHERE upper(id)=$1', [tagId]);
      const tag = rows[0];
      if (!tag || !tag.is_admin || tag.status !== 'active') return res.status(403).json({ error: 'Kein gültiger Admin-Ausweis' });
      if (isLocked(tag.admin_failed_attempts, tag.admin_locked_until)) {
        return res.status(429).json({ error: 'Zu viele Fehlversuche – bitte einige Minuten warten', code: 'admin_pin_locked' });
      }
      if (!verifyPin(pin, tag.admin_pin_hash)) {
        const next = nextFailureState(tag.admin_failed_attempts);
        await pool.query('UPDATE time_tracking_tags SET admin_failed_attempts=$2, admin_locked_until=$3 WHERE id=$1',
          [tag.id, next.failedAttempts, next.lockedUntil]);
        await pool.query('INSERT INTO audit_log (actor_id,action,detail) VALUES (NULL,$1,$2)',
          ['time_tracking_admin_pin_failed', { tagId: tag.id }]);
        return res.status(401).json({ error: 'PIN falsch', code: 'admin_pin_invalid' });
      }
      await pool.query('UPDATE time_tracking_tags SET admin_failed_attempts=0, admin_locked_until=NULL WHERE id=$1', [tag.id]);
      const user = (await pool.query('SELECT id,name,role FROM users WHERE id=$1', [tag.admin_user_id])).rows[0];
      const token = crypto.randomBytes(32).toString('base64url');
      adminSessions.set(token, { userId: user.id, role: user.role, tagId: tag.id, deviceId: safeText(req.get('x-device-id'), 100).toLowerCase(), expiresAt: Date.now() + ADMIN_SESSION_MINUTES * 60000 });
      await pool.query('INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [user.id, 'time_tracking_admin_login', { tagId: tag.id, deviceId: safeText(req.get('x-device-id'), 100) }]);
      return res.json({ ok: true, adminSession: token, expiresInMinutes: ADMIN_SESSION_MINUTES, user: { name: user.name, role: user.role } });
    } catch (error) { next(error); }
  });

  // Verwaltungsdaten fuer das Terminal (nur mit Admin-Sitzung).
  // Rechteverteilung (serverseitig):
  //   management, admin -> vollstaendig
  //   site_lead          -> nur eigenes Objekt (Geräte/Ausweise des Bereichs)
  //   dispatcher, employee -> kein Zugriff
  router.get('/terminal/admin/overview', terminalDeviceAuth, async (req, res, next) => {
    try {
      const session = await requireAdminSession(req, res);
      if (!session) return;
      if (!['management', 'admin', 'site_lead'].includes(session.role)) {
        return res.status(403).json({ error: 'Keine Berechtigung für die Terminalverwaltung', code: 'admin_role_not_allowed' });
      }
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, { role: session.role, site_ids: session.siteIds || [], user_id: session.userId });
      const restricted = !scope.full;
      const devices = (await pool.query(
        restricted
          ? `SELECT id,name,status,security_status,site_id,last_seen_at FROM time_tracking_devices WHERE site_id=ANY($1::text[]) ORDER BY created_at DESC LIMIT 50`
          : `SELECT id,name,status,security_status,site_id,last_seen_at FROM time_tracking_devices ORDER BY created_at DESC LIMIT 50`,
        restricted ? [scope.siteIds] : [])).rows;
      const tags = (await pool.query(
        restricted
          ? `SELECT id,status,employee_id,site_id,label,is_admin,admin_user_id FROM time_tracking_tags WHERE site_id=ANY($1::text[]) OR employee_id=ANY($2::text[]) ORDER BY created_at DESC LIMIT 100`
          : `SELECT id,status,employee_id,site_id,label,is_admin,admin_user_id FROM time_tracking_tags ORDER BY created_at DESC LIMIT 100`,
        restricted ? [scope.siteIds, scope.employeeIds] : [])).rows;
      const discoveries = (await pool.query(
        restricted
          ? `SELECT tag_id,scan_count,last_seen_at FROM time_tracking_tag_discoveries WHERE last_site_id=ANY($1::text[]) ORDER BY last_seen_at DESC LIMIT 50`
          : `SELECT tag_id,scan_count,last_seen_at FROM time_tracking_tag_discoveries ORDER BY last_seen_at DESC LIMIT 50`,
        restricted ? [scope.siteIds] : [])).rows;
      const employees = (await pool.query(
        restricted
          ? `SELECT id, data->>'first' AS first, data->>'last' AS last, data->>'number' AS number FROM employees WHERE id=ANY($1::text[]) ORDER BY data->>'last'`
          : `SELECT id, data->>'first' AS first, data->>'last' AS last, data->>'number' AS number FROM employees ORDER BY data->>'last'`,
        restricted ? [scope.employeeIds] : [])).rows;
      res.json({ ok: true, role: session.role, scope: restricted ? 'own_sites' : 'all', devices, tags, discoveries, employees });
    } catch (error) { next(error); }
  });

  // Aktion ausfuehren: Ausweis sperren/entsperren, Geraet sperren/freigeben, Ausweis zuordnen.
  // Ausweise verwalten: management, admin.
  // Geräte verwalten:   management, admin (Objektleitung nur ihr eigenes Objekt, siehe unten).
  // Zuordnen:           management, admin.
  // Immer nur mit Admin-Sitzung, die zu diesem Terminal gehoert.
  router.post('/terminal/admin/action', terminalDeviceAuth, async (req, res, next) => {
    try {
      const session = await requireAdminSession(req, res);
      if (!session) return;
      const target = safeText(req.body?.target, 20);
      const id = safeText(req.body?.id, 200);
      const action = safeText(req.body?.action, 30);
      if (!id || !['tag', 'device'].includes(target)) return res.status(400).json({ error: 'Ziel und ID erforderlich' });
      if (target === 'tag') {
        // NFC-Ausweise verwaltet nur die Geschäftsführung / der Administrator.
        if (!['management', 'admin'].includes(session.role)) {
          return res.status(403).json({ error: 'NFC-Ausweise darf nur die Geschäftsführung oder ein Administrator verwalten' });
        }
        // Admin-Ausweise darf nur ein Administrator veraendern.
        const adminField = await pool.query('SELECT is_admin FROM time_tracking_tags WHERE id=$1', [id]);
        if (adminField.rows[0]?.is_admin && session.role !== 'admin') {
          return res.status(403).json({ error: 'Admin-Ausweise darf nur ein Administrator ändern' });
        }
        if (action === 'assign') {
          // Ausweis einem Mitarbeiter zuordnen (leere ID entfernt die Zuordnung).
          const employeeId = safeText(req.body?.employeeId, 100) || null;
          if (employeeId) {
            const exists = await pool.query('SELECT id FROM employees WHERE id=$1', [employeeId]);
            if (!exists.rows.length) return res.status(404).json({ error: 'Mitarbeiter nicht gefunden' });
          }
          await pool.query('UPDATE time_tracking_tags SET employee_id=$2, updated_at=now() WHERE id=$1', [id, employeeId]);
          await pool.query('INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
            [session.userId, 'time_tracking_tag_assigned_terminal', { tagId: id, employeeId }]);
          return res.json({ ok: true, id, employeeId });
        }
        if (!['lock', 'unlock'].includes(action)) return res.status(400).json({ error: 'Unbekannte Aktion' });
        const status = action === 'lock' ? 'suspended' : 'active';
        const { rowCount } = await pool.query('UPDATE time_tracking_tags SET status=$2, updated_at=now() WHERE id=$1', [id, status]);
        if (!rowCount) return res.status(404).json({ error: 'Ausweis nicht gefunden' });
        await pool.query('INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
          [session.userId, 'time_tracking_tag_' + (action === 'lock' ? 'suspended' : 'activated') + '_terminal', { tagId: id }]);
        return res.json({ ok: true, id, status });
      }
      // Geraete: nur Geschäftsführung/Administrator; Objektleitung nur das eigene Objekt.
      if (!['management', 'admin', 'site_lead'].includes(session.role)) {
        return res.status(403).json({ error: 'Geräteverwaltung nur für Geschäftsführung, Administrator oder Objektleitung' });
      }
      const device = (await pool.query('SELECT id,site_id FROM time_tracking_devices WHERE id=$1', [id])).rows[0];
      if (!device) return res.status(404).json({ error: 'Gerät nicht gefunden' });
      if (session.role === 'site_lead') {
        // Der Objektbereich kommt aus dem Benutzerkonto, nie aus der Anfrage.
        const full = await readState(pool);
        const scope = scopedSiteAndEmployeeIds(full, { role: session.role, site_ids: session.siteIds || [], user_id: session.userId });
        if (!scope.siteIds.includes(device.site_id)) {
          return res.status(403).json({ error: 'Gerät liegt außerhalb des Objektbereichs' });
        }
      }
      if (!['block', 'activate'].includes(action)) return res.status(400).json({ error: 'Unbekannte Aktion' });
      const status = action === 'block' ? 'blocked' : 'active';
      await pool.query('UPDATE time_tracking_devices SET security_status=$2, updated_at=now() WHERE id=$1', [id, status]);
      await pool.query('INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [session.userId, 'time_tracking_device_terminal_' + action, { deviceId: id, status }]);
      return res.json({ ok: true, id, status });
    } catch (error) { next(error); }
  });

  // ---- Schlüsselrotation -------------------------------------------------
  // Ein bereits registriertes Terminal kann seinen Keystore-Schlüssel
  // erneuern (z. B. nach einem App-Update), ohne Geräte-ID, Objektzuordnung
  // oder Freigabestatus zu verlieren.
  //
  // Ablauf (alles in einer Transaktion):
  //  1. Der Aufruf ist mit dem BESTEHENDEN Geräteschlüssel signiert
  //     (terminalDeviceAuth).
  //  2. Der neue öffentliche Schlüssel und die Attestation-Kette kommen mit.
  //  3. Die Attestation wird gegen die Rotations-Challenge geprüft
  //     (purpose 'attestation', an die Geräte-ID gebunden).
  //  4. Signatur-Digest und App-Version werden geprüft.
  //  5. Erst dann wird public_key_pem atomar ersetzt; die Challenge wird
  //     verbraucht. Schlägt etwas fehl, bleibt der alte Schlüssel gültig.
  router.post('/terminal/key/rotate', terminalDeviceAuth, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const deviceId = safeText(req.get('x-device-id'), 100).toLowerCase();
      const attestationChallengeId = safeText(req.body?.attestationChallengeId, 100);
      const newPublicKeyInput = safeText(req.body?.publicKey, 8192);
      const attestationChain = Array.isArray(req.body?.attestationChain)
        ? req.body.attestationChain.slice(0, 8).map((c) => safeText(c, 16000)) : [];
      if (!attestationChallengeId || !newPublicKeyInput) {
        return res.status(400).json({ error: 'Neuer Schlüssel und Attestation-Challenge sind erforderlich' });
      }
      const newPublicKey = parseDevicePublicKey(newPublicKeyInput);
      if (!newPublicKey) return res.status(400).json({ error: 'Ungültiger neuer Geräteschlüssel', code: 'invalid_public_key' });

      await client.query('BEGIN');
      const device = (await client.query(
        'SELECT id,public_key_pem,security_status,status,activation_status FROM time_tracking_devices WHERE id=$1 FOR UPDATE',
        [deviceId])).rows[0];
      if (!device) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Gerät nicht gefunden' }); }
      if (device.security_status !== 'active' || device.status !== 'active') {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Gerät ist nicht aktiv', code: 'device_not_active' });
      }

      // Rotations-Challenge prüfen (einmalig, frisch, gerätegebunden).
      const challenge = (await client.query(
        `SELECT id, nonce FROM time_tracking_device_auth_challenges
          WHERE id=$1 AND device_id=$2 AND purpose='attestation'
            AND consumed_at IS NULL AND expires_at>now() FOR UPDATE`,
        [attestationChallengeId, deviceId])).rows[0];
      if (!challenge) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Rotations-Challenge fehlt, abgelaufen oder bereits verwendet', code: 'rotation_challenge_invalid' });
      }

      const attestationResult = attestationChain.length
        ? verifyAttestation({
            chain: attestationChain,
            challenge: challenge.nonce,
            expectedChallenge: challenge.nonce,
            packageName: 'com.wachtwerk.timetracking',
            signingDigest: process.env.ANDROID_SIGNING_SHA256 || null
          })
        : { status: 'unsupported', verified: false, securityLevel: 'unknown', reason: 'Keine Attestation-Kette übermittelt' };
      if (!attestationResult.verified) {
        await client.query('ROLLBACK');
        return res.status(401).json({
          error: 'Attestation des neuen Schlüssels fehlgeschlagen: ' + (attestationResult.reason || attestationResult.status),
          code: 'rotation_attestation_failed'
        });
      }
      // Wie bei der Registrierung: die attestierte Version hat Vorrang; die
      // Client-Angabe wird nur akzeptiert, wenn gar keine Attestation vorliegt
      // (status 'unsupported'). Eine geprueffte, aber verworfene Attestation
      // darf niemals zu einem Rueckfall auf Client-Angaben fuehren.
      let versionCheck;
      if (Number.isFinite(Number(attestationResult.appVersionCode))) {
        versionCheck = checkAndroidVersion(attestationResult.appVersionCode);
      } else if (attestationResult.status === 'unsupported') {
        versionCheck = checkAndroidVersion(req.body?.versionCode);
      } else {
        versionCheck = { ok: false, reason: 'App-Version nicht aus der Attestation bestätigt', code: 'app_version_unattested' };
      }
      if (!versionCheck.ok) {
        await client.query('ROLLBACK');
        return res.status(426).json({ error: versionCheck.reason, code: versionCheck.code });
      }

      // Atomarer Wechsel: nur der öffentliche Schlüssel ändert sich.
      await client.query(
        'UPDATE time_tracking_devices SET public_key_pem=$2, key_security_level=$3, attestation_status=$4, updated_at=now() WHERE id=$1',
        [deviceId, newPublicKey.export({ type: 'spki', format: 'pem' }).toString(),
         attestationResult.securityLevel, attestationResult.status]);
      await client.query(
        'UPDATE time_tracking_device_auth_challenges SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL',
        [attestationChallengeId]);
      await client.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES (NULL,$1,$2)',
        ['time_tracking_device_key_rotated', {
          deviceId, attestationChallengeId,
          securityLevel: attestationResult.securityLevel,
          previousKeySha256: crypto.createHash('sha256').update(String(device.public_key_pem)).digest('hex').slice(0, 16)
        }]);
      await client.query('COMMIT');
      res.json({ ok: true, deviceId, securityLevel: attestationResult.securityLevel });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client.release();
    }
  });

  router.post('/terminal/device/info', terminalDeviceAuth, async (req, res, next) => {
    try {
      const deviceId = safeText(req.get('x-device-id'), 100).toLowerCase();
      if (!req.deviceAuth || req.deviceAuth.deviceId !== deviceId) {
        return res.status(401).json({ error: 'Gerätesignatur fehlt oder ist ungültig', code: 'device_signature_required' });
      }
      const metadata = normalizeDeviceMetadata(req.body?.metadata);
      const { rows } = await pool.query(
        `UPDATE time_tracking_devices
            SET android_id=COALESCE($2,android_id),
                manufacturer=COALESCE($3,manufacturer),
                model=COALESCE($4,model),
                android_version=COALESCE($5,android_version),
                app_version=COALESCE($6,app_version),
                security_patch=COALESCE($7,security_patch),
                key_security_level=$8,
                updated_at=now()
          WHERE id=$1 AND public_key_pem IS NOT NULL AND security_status='active'
          RETURNING id,security_status`,
        [deviceId, metadata.androidId, metadata.manufacturer, metadata.model,
         metadata.androidVersion, metadata.appVersion, metadata.securityPatch, metadata.keySecurityLevel]
      );
      if (!rows.length) return res.status(403).json({ error: 'Geräteinformationen dürfen für dieses Gerät nicht geändert werden', code: 'device_info_update_denied' });
      res.json({ ok: true, deviceId, securityStatus: rows[0].security_status });
    } catch (error) {
      next(error);
    }
  });

  router.post('/terminal/nfc/challenge', terminalDeviceAuth, async (req, res, next) => {
    try {
      const deviceId = safeText(req.get('x-device-id'), 100);
      const deviceToken = safeText(req.get('x-device-token'), 200);
      const tagId = safeText(req.body?.tagId, 200);
      const client = await pool.connect();
      try {
        const deviceResult = await verifyTerminalDevice(client, deviceId, deviceToken, req.deviceAuth);
        if (!deviceResult.ok) return res.status(deviceResult.httpStatus).json({ error: deviceResult.error, code: deviceResult.code });
        const tagResult = await terminalTagAndShift(client, { tagId }, deviceResult.device);
        if (!tagResult.ok) return res.status(tagResult.httpStatus).json({ error: tagResult.error, code: tagResult.code });
        if (tagResult.tag.tag_type !== 'secure') {
          return res.status(400).json({ error: 'Tag ist kein sicherer NFC-Tag', code: 'not_secure_tag' });
        }
        const id = crypto.randomUUID();
        const nonce = crypto.randomBytes(32).toString('base64url');
        await client.query(
          `INSERT INTO time_tracking_tag_challenges
             (id,nonce,device_id,tag_id,expires_at,created_at)
           VALUES ($1,$2,$3,$4,now()+interval '5 minutes',now())`,
          [id, nonce, deviceId, tagId]
        );
        res.json({ challengeId: id, nonce, expiresInSeconds: 300 });
      } finally {
        client.release();
      }
    } catch (error) {
      next(error);
    }
  });

  router.post('/terminal/nfc/discover', terminalDeviceAuth, async (req, res, next) => {
    const deviceId = safeText(req.get('x-device-id'), 100).toLowerCase();
    const deviceToken = safeText(req.get('x-device-token'), 200);
    const tagId = safeText(req.body?.tagId, 64).toUpperCase();
    if (!/^(?:[A-F0-9]{2}){1,32}$/.test(tagId)) {
      return res.status(400).json({ error: 'NFC-UID muss aus 1 bis 32 Bytes Hexadezimaldaten bestehen', code: 'invalid_tag_uid' });
    }

    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const deviceResult = await verifyTerminalDevice(client, deviceId, deviceToken, req.deviceAuth);
      if (!deviceResult.ok) return res.status(deviceResult.httpStatus).json({ error: deviceResult.error, code: deviceResult.code });
      const device = deviceResult.device;
      const registered = await client.query(
        'SELECT id,employee_id,status FROM time_tracking_tags WHERE upper(id)=$1',
        [tagId]
      );
      if (registered.rows.length && registered.rows[0].status !== 'active') {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'NFC-Tag ist gesperrt', code: 'tag_suspended' });
      }
      const sighting = await recordTagSighting(client, tagId, device);
      await client.query(
        'UPDATE time_tracking_devices SET last_seen_at=now(),updated_at=now() WHERE id=$1',
        [deviceId]
      );
      await client.query('COMMIT');
      res.json({
        ok: true,
        tagId: sighting.tag_id,
        firstSeenAt: sighting.first_seen_at,
        lastSeenAt: sighting.last_seen_at,
        scanCount: sighting.scan_count,
        registered: Boolean(registered.rows.length),
        employeeAssigned: Boolean(registered.rows[0]?.employee_id)
      });
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client?.release();
    }
  });

  async function recordTagSighting(client, tagId, device) {
    const canonical = safeText(tagId, 64).toUpperCase();
    if (!/^(?:[A-F0-9]{2}){1,32}$/.test(canonical)) return null;
    const { rows } = await client.query(
      `INSERT INTO time_tracking_tag_discoveries
         (tag_id,first_seen_at,last_seen_at,scan_count,last_device_id,last_site_id)
       VALUES ($1,now(),now(),1,$2,$3)
       ON CONFLICT (tag_id) DO UPDATE
         SET last_seen_at=now(),
             scan_count=time_tracking_tag_discoveries.scan_count+1,
             last_device_id=EXCLUDED.last_device_id,
             last_site_id=EXCLUDED.last_site_id
       RETURNING tag_id,first_seen_at,last_seen_at,scan_count`,
      [canonical, device.id, device.site_id]
    );
    return rows[0] || null;
  }

  router.post('/terminal/resolve', terminalDeviceAuth, async (req, res, next) => {
    try {
      const deviceId = safeText(req.get('x-device-id'), 100);
      const deviceToken = safeText(req.get('x-device-token'), 200);
      const tagId = safeText(req.body?.tagId, 200);
      const client = await pool.connect();
      try {
        const deviceResult = await verifyTerminalDevice(client, deviceId, deviceToken, req.deviceAuth);
        if (!deviceResult.ok) return res.status(deviceResult.httpStatus).json({ error: deviceResult.error, code: deviceResult.code });
        await recordTagSighting(client, tagId, deviceResult.device);
        const tagResult = await terminalTagAndShift(client, { tagId }, deviceResult.device);
        if (!tagResult.ok) return res.status(tagResult.httpStatus).json({ error: tagResult.error, code: tagResult.code });
        const tag = tagResult.tag;
        const shiftResult = await matchingShiftForNow(client, tag.employee_id, deviceResult.device.site_id);
        if (!shiftResult.matching.length) {
          return res.status(422).json({
            error: 'Keine gültige serverseitige Dienstplanzuordnung für dieses Terminal',
            code: 'no_shift_assignment'
          });
        }
        if (shiftResult.matching.length > 1) {
          return res.status(422).json({
            error: 'Mehrdeutige Dienstplanzuordnung',
            code: 'shift_assignment_conflict'
          });
        }
        // Einbuchen höchstens 30 Minuten vor Schichtbeginn.
        const earlyResolve = earlyCheckInRejection(shiftResult.matching[0], new Date().toISOString());
        if (earlyResolve && earlyResolve.code === 'check_in_too_early') {
          const previousResolve = await latestEvent(client, tag.employee_id);
          if (!previousResolve || previousResolve.state_after === 'checked_out') {
            return res.status(earlyResolve.httpStatus).json({ error: earlyResolve.error, code: earlyResolve.code, minutesUntilShiftStart: earlyResolve.minutesUntilShiftStart });
          }
        }
        const previous = await latestEvent(client, tag.employee_id);
        const action = determineTerminalNextAction(previous?.state_after || null);
        await client.query(
          'UPDATE time_tracking_tags SET last_seen_at=now(),updated_at=now() WHERE id=$1',
          [tag.id]
        );
        res.json({
          ok: true,
          tagType: tag.tag_type,
          employeeAssigned: true,
          shiftId: shiftResult.matching[0].id,
          previousState: action.state,
          nextAction: action.nextAction,
          allowedActions: action.allowedActions
        });
      } finally {
        client.release();
      }
    } catch (error) {
      next(error);
    }
  });

  async function processTerminalEvent(client, body, deviceAuth = null) {
    const operationId = safeText(body?.operationId, 100);
    if (!operationId) return { httpStatus: 400, code: 'operation_required', error: 'Operation-ID ist erforderlich' };

    const deviceId = safeText(body?.deviceId, 100);
    const deviceToken = safeText(body?.deviceToken, 200);
    const deviceResult = await verifyTerminalDevice(client, deviceId, deviceToken, deviceAuth);
    if (!deviceResult.ok) return { httpStatus: deviceResult.httpStatus, code: deviceResult.code, error: deviceResult.error };
    const device = deviceResult.device;

    const receipt = await client.query(
      `SELECT operation_id,payload_hash,status,event_id,error_code,error_detail
         FROM time_tracking_sync_receipts
        WHERE operation_id=$1`,
      [operationId]
    );
    if (receipt.rows.length) {
      const row = receipt.rows[0];
      if (row.payload_hash !== fingerprint(body)) {
        return { httpStatus: 409, code: 'operation_conflict', error: 'Operation-ID wurde bereits mit anderem Inhalt verwendet' };
      }
      return {
        httpStatus: 200,
        ok: true,
        duplicate: true,
        status: row.status,
        serverStatus: row.status,
        eventId: row.event_id,
        errorCode: row.error_code
      };
    }

    // Ein Vorgang muss eine ausdrücklich gewählte Aktion enthalten. Fehlt sie
    // oder ist sie unbekannt, wird nichts gebucht und kein Serverzustand
    // darf still eine andere Aktion ableiten.
    const actionCheck = validateRequestedAction(body);
    if (!actionCheck.ok) return { httpStatus: 400, code: actionCheck.code, error: actionCheck.error };
    const requestedAction = actionCheck.requestedAction;

    const tagResult = await terminalTagAndShift(client, body, device);
    if (!tagResult.ok) return { httpStatus: tagResult.httpStatus, code: tagResult.code, error: tagResult.error };
    const tag = tagResult.tag;

    // Serialize state transitions per employee: concurrent taps/retries must
    // not both read the same "latest event" and both be accepted.
    await lockEmployee(client, tag.employee_id);

    const eventTime = zonedTimeParts(body?.clientTime, TIMEZONE);
    if (!eventTime) {
      return { httpStatus: 400, code: 'invalid_client_time', error: 'Ungültige Client-Zeit' };
    }

    if (body?._secureChallengeError) {
      const error = body._secureChallengeError;
      return { httpStatus: error.httpStatus, code: error.code, error: error.error };
    }
    if (tag.tag_type === 'secure' && body?._secureChallengeConsumed !== true) {
      return { httpStatus: 409, code: 'challenge_invalid', error: 'Sicherer Tag benötigt eine neu verbrauchte Challenge' };
    }

    const shiftResult = await matchingShiftForNow(client, tag.employee_id, device.site_id, body.clientTime, TIMEZONE);
    if (!shiftResult.matching.length) {
      return { httpStatus: 422, code: 'no_shift_assignment', error: 'Keine gültige serverseitige Dienstplanzuordnung' };
    }
    if (shiftResult.matching.length > 1) {
      return { httpStatus: 422, code: 'shift_assignment_conflict', error: 'Mehrdeutige Dienstplanzuordnung' };
    }
    const shift = shiftResult.matching[0];
    const previous = await latestEvent(client, tag.employee_id);
    const action = determineTerminalNextAction(previous?.state_after || null, requestedAction);
    if (action.requestedRejected) {
      // Klar sagen, was jetzt möglich ist, statt nur abzulehnen: Der Vorschlag
      // "Pause beginnen" bei gedrücktem Kommen verwirrt (es wird nichts gebucht).
      const possible = action.allowedActions
        .map((a) => ({ check_in: 'Kommen', break_start: 'Pause beginnen', break_end: 'Pause beenden', check_out: 'Gehen' }[a] || a))
        .join(' oder ');
      const reason = requestedAction === 'check_in'
        ? (previous?.state_after === 'on_break'
          ? 'Sie sind in der Pause'
          : 'Sie sind bereits eingebucht')
        : requestedAction === 'break'
          ? 'Sie sind nicht eingebucht'
          : 'Sie sind nicht eingebucht';
      return {
        httpStatus: 409,
        code: 'requested_action_not_allowed',
        error: `${reason} – möglich ist: ${possible}.`,
        state: previous?.state_after || null,
        nextAction: action.nextAction,
        allowedActions: action.allowedActions
      };
    }
    const eventType = action.nextAction;
    const newShiftDay = previous?.state_after === 'checked_out' &&
      startsNewShiftDay(previous?.effective_time, body?.clientTime);
    if (!isValidTransition(previous?.state_after || null, eventType, { newShiftDay })) {
      // Diagnose: berechneter Zustand, gewuenschte Aktion und letzte Buchung
      // mitschreiben, damit die Ablehnung nachvollziehbar ist.
      console.warn('invalid_state_transition', JSON.stringify({
        employeeId: tag.employee_id,
        tagId: tag.id,
        previousState: previous?.state_after || null,
        previousEvent: previous?.event_type || null,
        previousTime: previous?.effective_time || null,
        requestedAction,
        nextAction: eventType,
        newShiftDay,
        shiftId: shift.id
      }));
      return { httpStatus: 409, code: 'invalid_state_transition', error: 'Zeiterfassungszustand erlaubt keinen Serverübergang', state: previous?.state_after || null };
    }
    // Einbuchen hoechstens 30 Minuten vor Schichtbeginn.
    if (eventType === 'check_in') {
      const early = earlyCheckInRejection(shift, body?.clientTime);
      if (early) return early;
    }
    if (isDuplicateTap(previous, eventType, body?.clientTime)) {
      return {
        httpStatus: 409,
        code: 'duplicate_scan',
        error: 'Dieser Ausweis wurde gerade eben schon gebucht. Bitte kurz warten.',
        state: previous?.state_after || null
      };
    }
    if (requestedAction === 'check_in' && previous?.state_after === 'on_break') {
      return { httpStatus: 409, code: 'requested_action_not_allowed', error: 'Kommen nicht möglich: Der Mitarbeiter ist in der Pause.', state: previous?.state_after || null };
    }
    if (requestedAction === 'check_out') {
      const minutesToEnd = earlyCheckoutMinutes(shift, body.clientTime, TIMEZONE);
      if (minutesToEnd !== null && minutesToEnd > MAX_EARLY_CHECKOUT_MINUTES) {
        return {
          httpStatus: 409,
          code: 'checkout_too_early',
          error: `Gehen ist höchstens ${MAX_EARLY_CHECKOUT_MINUTES} Minuten vor Schichtende möglich (noch ${minutesToEnd} Minuten).`,
          minutesUntilShiftEnd: minutesToEnd
        };
      }
    }

    const id = crypto.randomUUID();
    const hash = fingerprint(body);
    const stateAfter = STATE_BY_EVENT[eventType];
    const serverTime = new Date().toISOString();
    await client.query(
      `INSERT INTO time_tracking_events
         (id,operation_id,payload_hash,sequence_no,employee_id,site_id,shift_id,device_id,tag_id,event_type,client_time,server_time,effective_time,state_after,status,source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'accepted','terminal')`,
      [id, operationId, hash, body?.sequenceNo ? Number(body.sequenceNo) : null,
       tag.employee_id, device.site_id, shift.id, device.id, tag.id, eventType,
       eventTime.iso, serverTime, eventTime.iso, stateAfter]
    );
    await client.query(
      `INSERT INTO time_tracking_sync_receipts
         (operation_id,payload_hash,status,event_id,device_id,tag_id,employee_id,server_status,received_at)
       VALUES ($1,$2,'accepted',$3,$4,$5,$6,'accepted',now())`,
      [operationId, hash, id, device.id, tag.id, tag.employee_id]
    );
    await client.query(
      'UPDATE time_tracking_devices SET last_seen_at=now(),updated_at=now() WHERE id=$1',
      [device.id]
    );
    await client.query(
      'UPDATE time_tracking_tags SET last_seen_at=now(),updated_at=now() WHERE id=$1',
      [tag.id]
    );
    await client.query(
      'INSERT INTO audit_log (actor_id,action,detail) VALUES (NULL,$1,$2)',
      ['time_tracking_terminal_event_accepted',
       { eventId: id, operationId, employeeId: tag.employee_id, deviceId: device.id, tagId: tag.id, shiftId: shift.id, eventType, stateAfter, source: 'terminal' }]
    );
    const next = determineTerminalNextAction(stateAfter);
    // Eigene Zeiten des Mitarbeiters fuer die Anzeige am Terminal: letztes
    // Kommen und letztes Gehen des laufenden Tages (servergestempelt).
    // Nur zur Anzeige - der Zustand selbst bleibt Aufgabe des Servers.
    const dayEvents = await client.query(
      `SELECT event_type, COALESCE(effective_time, server_time) AS at_time
         FROM time_tracking_events
        WHERE employee_id=$1 AND status='accepted'
          AND (COALESCE(effective_time, server_time) AT TIME ZONE $2)::date
              = (COALESCE($3::timestamptz, now()) AT TIME ZONE $2)::date
        ORDER BY COALESCE(effective_time, server_time)`,
      [tag.employee_id, TIMEZONE, eventTime.iso]
    );
    const firstOf = (type) => dayEvents.rows.find((row) => row.event_type === type)?.at_time || null;
    const lastOf = (type) => dayEvents.rows.filter((row) => row.event_type === type).pop()?.at_time || null;
    return {
      httpStatus: 201,
      ok: true,
      duplicate: false,
      status: 'accepted',
      serverStatus: 'accepted',
      eventId: id,
      state: stateAfter,
      eventType,
      shiftId: shift.id,
      serverTime,
      effectiveTime: eventTime.iso,
      nextAction: next.nextAction,
      allowedActions: next.allowedActions,
      today: {
        date: zonedParts(eventTime.iso, TIMEZONE)?.date || null,
        checkedInAt: firstOf('check_in'),
        checkedOutAt: lastOf('check_out'),
        breakStartedAt: lastOf('break_start'),
        breakEndedAt: lastOf('break_end')
      }
    };
  }

  router.post('/terminal/events/book', terminalDeviceAuth, async (req, res, next) => {
    let client;
    let body;
    try {
      body = {
        ...req.body,
        deviceId: safeText(req.get('x-device-id'), 100),
        deviceToken: safeText(req.get('x-device-token'), 200),
        _secureChallengeConsumed: false,
        _secureChallengeError: null
      };
      client = await pool.connect();
      await client.query('BEGIN');
      await prepareSecureTagChallengeForOperation(client, body, req.deviceAuth, body.deviceToken);
      await client.query('SAVEPOINT terminal_booking');
      const result = await processTerminalEvent(client, body, req.deviceAuth);
      if (result.httpStatus >= 400) {
        await client.query('ROLLBACK TO SAVEPOINT terminal_booking');
        await client.query('RELEASE SAVEPOINT terminal_booking');
        await client.query('COMMIT');
        // Rejected receipts are persisted independently; a secure-tag challenge
        // consumed before the savepoint remains one-use even when booking rejects.
        try {
          await recordTerminalReceipt(client, body, result, body.deviceId, body.tagId, null);
        } catch (error) {
          console.error('Rejected receipt could not be stored:', error.message);
        }
      } else {
        await client.query('RELEASE SAVEPOINT terminal_booking');
        await client.query('COMMIT');
      }
      res.status(result.httpStatus).json(result);
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client?.release();
    }
  });

  router.post('/events/manual', authedMutation, async (req, res, next) => {
    const client = await pool.connect();
    try {
      if (!['management', 'admin', 'dispatcher', 'site_lead'].includes(req.session.role)) {
        return res.status(403).json({ error: 'Keine Berechtigung für manuelle Buchungen' });
      }
      const employeeId = safeText(req.body?.employeeId, 100);
      const eventType = safeText(req.body?.eventType, 20);
      const manualReason = safeText(req.body?.manualReason, 1000);
      const eventTime = zonedTimeParts(req.body?.eventTime, TIMEZONE);
      if (!employeeId || !ACCEPTED_EVENTS.has(eventType) || !manualReason || !eventTime) {
        return res.status(400).json({ error: 'Mitarbeiter, Buchungsart, Zeitpunkt und Grund sind erforderlich' });
      }
      const employeeRow = await client.query('SELECT id FROM employees WHERE id=$1', [employeeId]);
      if (!employeeRow.rows.length) return res.status(404).json({ error: 'Mitarbeiter nicht gefunden' });
      let siteId = req.body?.siteId ? safeText(req.body.siteId, 100) : null;
      if (!siteId) {
        // Ohne Objekt muss die Schicht erst ueber die Zeit gefunden werden.
        // Sonst landet eine Nachtschicht am Anfang des Nachttages im falschen
        // Objekt bzw. auf der Schicht des naechsten Tages.
        const windowStart = new Date(`${eventTime.date}T00:00:00Z`);
        windowStart.setUTCDate(windowStart.getUTCDate() - 1);
        const from = windowStart.toISOString().slice(0, 10);
        const siteRes = await client.query(
          `SELECT DISTINCT site_id FROM shifts
            WHERE employee_id=$1 AND date >= $2::date AND date <= $3::date`,
          [employeeId, from, eventTime.date]
        );
        const matches = [];
        for (const row of siteRes.rows) {
          const resolved = await resolveShiftForEvent(client, employeeId, row.site_id, eventTime.iso);
          if (resolved === 'ambiguous') {
            return res.status(422).json({ error: 'Mehrdeutige Dienstplanzuordnung für diesen Zeitpunkt.' });
          }
          if (resolved) matches.push({ id: resolved, site_id: row.site_id });
        }
        if (matches.length !== 1) {
          return res.status(422).json({
            error: matches.length > 1
              ? 'Mehrdeutige Dienstplanzuordnung für diesen Zeitpunkt.'
              : 'Keine gültige Dienstplanzuordnung für diesen Zeitpunkt.'
          });
        }
        siteId = matches[0].site_id;
      }
      if (!siteId) return res.status(400).json({ error: 'Kein Objekt ermittelbar – bitte Objekt auswählen' });
      const siteRow = await client.query('SELECT id FROM sites WHERE id=$1', [siteId]);
      if (!siteRow.rows.length) return res.status(404).json({ error: 'Objekt nicht gefunden' });
      if (req.session.role === 'site_lead') {
        const full = await readState(pool);
        const scope = scopedSiteAndEmployeeIds(full, req.session);
        if (!scope.siteIds.includes(siteId)) return res.status(403).json({ error: 'Objekt liegt außerhalb des Objektbereichs' });
      }

      await client.query('BEGIN');
      await lockEmployee(client, employeeId);
      const previous = await latestEvent(client, employeeId);
      // Ein neuer Schichttag beginnt wieder mit Kommen (auch beim Nachbuchen):
      // Maßgeblich ist der GEBUCHTE Zeitpunkt, nicht wann die Buchung erfasst wird.
      const newShiftDay = previous?.state_after === 'checked_out' &&
        startsNewShiftDay(previous?.effective_time, eventTime.iso);
      if (!isValidTransition(previous?.state_after || null, eventType, { newShiftDay })) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Buchungsart passt nicht zum aktuellen Zustand des Mitarbeiters', state: previous?.state_after || null });
      }
      // Die Schicht wird ueber den Zeitpunkt aufgeloest, nicht ueber das
      // Kalendertag. Sonst wird eine Nachtschicht am Ende des ersten Tages
      // der nachfolgenden Schicht zugeordnet. Fuer Schliess-Events kann ein
      // etwas spaeterer Gehen-Zeitpunkt noch der vorherigen Schicht gehoeren;
      // dort nutzen wir die Schicht des zuletzt erfassten Events.
      let shiftId = await resolveShiftForEvent(client, employeeId, siteId, eventTime.iso);
      if (!shiftId && (eventType === 'check_out' || eventType === 'break_end')
        && previous?.site_id === siteId && previous?.shift_id) {
        shiftId = previous.shift_id;
      }
      if (shiftId === 'ambiguous') {
        await client.query('ROLLBACK');
        return res.status(422).json({ error: 'Mehrdeutige Dienstplanzuordnung für diesen Zeitpunkt.' });
      }
      if (!shiftId) {
        await client.query('ROLLBACK');
        return res.status(422).json({ error: 'Keine gültige Dienstplanzuordnung für diesen Zeitpunkt.' });
      }
      // The event table requires a device and a tag. Both must belong to the
      // selected object: a terminal of another site would falsify the booking.
      const deviceRow = await client.query(
        `SELECT id FROM time_tracking_devices
          WHERE site_id=$1 AND status='active'
          ORDER BY last_seen_at DESC NULLS LAST LIMIT 1`,
        [siteId]
      );
      const tagRow = await client.query(
        'SELECT id FROM time_tracking_tags WHERE employee_id=$1 AND (site_id IS NULL OR site_id=$2) ORDER BY updated_at DESC LIMIT 1',
        [employeeId, siteId]
      );
      const deviceId = deviceRow.rows[0]?.id || null;
      const tagId = tagRow.rows[0]?.id || null;
      if (!deviceId || !tagId) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'Nachbuchung benötigt ein aktives Terminal am gewählten Objekt und einen dem Mitarbeiter zugeordneten Ausweis'
        });
      }
      const id = crypto.randomUUID();
      const operationId = 'manual-' + id;
      const body = { operationId, employeeId, siteId, eventType, clientTime: eventTime.iso, source: 'manual_entry' };
      const hash = fingerprint(body);
      const stateAfter = STATE_BY_EVENT[eventType];
      const serverTime = new Date().toISOString();
      await client.query(
        `INSERT INTO time_tracking_events
           (id,operation_id,payload_hash,sequence_no,employee_id,site_id,shift_id,device_id,tag_id,event_type,client_time,server_time,effective_time,state_after,status,source)
         VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'accepted','manual_entry')`,
        [id, operationId, hash, employeeId, siteId, shiftId, deviceId, tagId, eventType, eventTime.iso, serverTime, eventTime.iso, stateAfter]
      );
      await client.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, 'time_tracking_event_manual', { eventId: id, employeeId, siteId, shiftId, eventType, time: eventTime.iso, manualReason }]
      );
      await client.query('COMMIT');
      res.status(201).json({ ok: true, eventId: id, eventType, stateAfter, time: eventTime.iso });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client.release();
    }
  });

  router.post('/terminal/sync/batch', terminalDeviceAuth, async (req, res, next) => {
    const operations = Array.isArray(req.body?.operations) ? req.body.operations : [];
    if (!operations.length) return res.status(400).json({ error: 'Mindestens eine Operation ist erforderlich' });
    if (operations.length > 500) return res.status(413).json({ error: 'Batch enthält zu viele Operationen' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const results = [];
      for (let index = 0; index < operations.length; index += 1) {
        const operation = operations[index];
        const body = {
          ...operation,
          deviceId: safeText(req.get('x-device-id'), 100),
          deviceToken: safeText(req.get('x-device-token'), 200),
          _secureChallengeConsumed: false,
          _secureChallengeError: null
        };
        await prepareSecureTagChallengeForOperation(client, body, req.deviceAuth, body.deviceToken);
        const savepoint = `terminal_operation_${index}`;
        await client.query(`SAVEPOINT ${savepoint}`);
        const result = await processTerminalEvent(client, body, req.deviceAuth);
        if (result.httpStatus >= 400) {
          await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          await client.query(`RELEASE SAVEPOINT ${savepoint}`);
          await recordTerminalReceipt(client, body, result, body.deviceId, body.tagId, null);
        } else {
          await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        }
        results.push({
          operationId: safeText(operation.operationId, 100),
          httpStatus: result.httpStatus,
          ...result
        });
      }
      await client.query('COMMIT');
      res.json({ results });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client.release();
    }
  });

  async function processEvent(client, req, body) {
    const operationId = safeText(body?.operationId, 100);
    if (!operationId) return { httpStatus: 400, result: { error: 'Operation-ID ist erforderlich' } };
    const eventType = body?.eventType;
    if (!ACCEPTED_EVENTS.has(eventType)) return { httpStatus: 400, result: { error: 'Ungültiger Zeiterfassungsvorgang' } };
    const deviceId = safeText(body?.deviceId, 100);
    const tagId = safeText(body?.tagId, 200);
    const employeeId = req.session.employee_id;
    if (!employeeId) return { httpStatus: 403, result: { error: 'Benutzer ist keinem Mitarbeiterprofil zugeordnet' } };
    const deviceToken = req.get('x-device-token') || '';
    if (!deviceToken) return { httpStatus: 401, result: { error: 'Gerätefreischaltung erforderlich', code: 'device_token_required' } };
    const valid = await verifyDeviceToken(client, deviceId, deviceToken, settingsSecret);
    if (!valid) return { httpStatus: 401, result: { error: 'Gerätetoken ungültig', code: 'invalid_device_token' } };
    const deviceRes = await client.query(
      'SELECT * FROM time_tracking_devices WHERE id=$1 FOR UPDATE',
      [deviceId]
    );
    if (!deviceRes.rows.length) return { httpStatus: 404, result: { error: 'Gerät nicht gefunden', code: 'device_not_found' } };
    const device = deviceRes.rows[0];
    if (device.security_status !== 'active' || device.activation_status !== 'active' || device.status !== 'active') {
      return { httpStatus: 403, result: { error: 'Gerät ist noch nicht freigeschaltet oder gesperrt', code: 'device_blocked' } };
    }
    const hash = fingerprint(body);
    const receipt = await client.query(
      `SELECT operation_id,payload_hash,status,event_id,error_code,error_detail
         FROM time_tracking_sync_receipts
        WHERE operation_id=$1`,
      [operationId]
    );
    if (receipt.rows.length) {
      const row = receipt.rows[0];
      if (row.payload_hash !== hash) {
        return { httpStatus: 409, result: { error: 'Operation-ID wurde bereits mit anderem Inhalt verwendet', code: 'operation_conflict' } };
      }
      return { httpStatus: 200, result: { ok: true, duplicate: true, status: row.status, eventId: row.event_id, errorCode: row.error_code } };
    }

    const clientTime = zonedTimeParts(body?.clientTime, TIMEZONE);
    if (!clientTime) return { httpStatus: 400, result: { error: 'Ungültige Client-Zeit', code: 'invalid_client_time' } };

    const tagRes = await client.query(
      'SELECT * FROM time_tracking_tags WHERE id=$1',
      [tagId]
    );
    if (!tagRes.rows.length) return { httpStatus: 404, result: { error: 'Tag nicht gefunden', code: 'tag_not_found' } };
    const tag = tagRes.rows[0];
    if (tag.status !== 'active') return { httpStatus: 403, result: { error: 'Tag ist gesperrt', code: 'tag_suspended' } };
    if (tag.employee_id && tag.employee_id !== employeeId) return { httpStatus: 403, result: { error: 'Tag gehört nicht zu diesem Mitarbeiter', code: 'tag_employee_mismatch' } };
    if (tag.site_id && tag.site_id !== device.site_id) return { httpStatus: 409, result: { error: 'Tag und Gerät gehören zu verschiedenen Objekten', code: 'tag_site_mismatch' } };

    if (body?._secureChallengeError) {
      const error = body._secureChallengeError;
      return { httpStatus: error.httpStatus, result: { error: error.error, code: error.code } };
    }
    if (tag.tag_type === 'secure' && body?._secureChallengeConsumed !== true) {
      return { httpStatus: 409, result: { error: 'Sicherer Tag benötigt eine neu verbrauchte Challenge', code: 'challenge_invalid' } };
    }

    const shiftRes = await client.query(
      `SELECT id,site_id,date,start_time,end_time,employee_id,data->>$$label$$ AS label
         FROM shifts
        WHERE employee_id=$1 AND site_id=$2
        ORDER BY date,start_time`,
      [employeeId, device.site_id]
    );
    const matching = shiftRes.rows.filter(shift => shiftContainsTime(shift, clientTime));
    if (!matching.length) {
      return { httpStatus: 422, result: { error: 'Keine gültige serverseitige Dienstplanzuordnung für dieses Ereignis', code: 'no_shift_assignment' } };
    }
    const requestedShiftId = body?.shiftId ? safeText(body.shiftId, 100) : null;
    const shift = requestedShiftId
      ? matching.find(row => row.id === requestedShiftId)
      : (matching.length === 1 ? matching[0] : null);
    if (!shift) return { httpStatus: 422, result: { error: 'Mehrdeutige oder ungültige Dienstplanzuordnung', code: 'shift_assignment_conflict' } };

    await lockEmployee(client, employeeId);
    const previous = await latestEvent(client, employeeId);
    if (isDuplicateTap(previous, eventType, body?.clientTime)) {
      return { httpStatus: 409, result: { error: 'Dieses Ereignis wurde gerade eben schon gebucht.', code: 'duplicate_scan', state: previous?.state_after || null } };
    }
    // Ein neuer Schichttag beginnt wieder mit Kommen (gleiche Regel wie am
    // Terminal und beim Nachbuchen); maßgeblich ist der gebuchte Zeitpunkt.
    const newShiftDay = previous?.state_after === 'checked_out' &&
      startsNewShiftDay(previous?.effective_time, body?.clientTime);
    if (!isValidTransition(previous?.state_after || null, eventType, { newShiftDay })) {
      return { httpStatus: 409, result: { error: 'Zeiterfassungszustand erlaubt diesen Übergang nicht', code: 'invalid_state_transition', state: previous?.state_after || null } };
    }

    const id = crypto.randomUUID();
    const stateAfter = STATE_BY_EVENT[eventType];
    const clientInstant = new Date(body.clientTime).toISOString();
    const serverInstant = new Date().toISOString();
    await client.query(
      `INSERT INTO time_tracking_events
         (id,operation_id,payload_hash,sequence_no,employee_id,site_id,shift_id,device_id,tag_id,event_type,client_time,server_time,effective_time,state_after,status,source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'accepted','android')`,
      [id, operationId, hash, body?.sequenceNo ? Number(body.sequenceNo) : null,
       employeeId, device.site_id, shift.id, deviceId, tagId, eventType,
       // Web: Serverzeit ist maßgeblich. Das Terminal übernimmt die Tap-Zeit
       // (siehe processTerminalEvent), damit offline Buchungen keine Zeit verlieren.
       clientInstant, serverInstant, serverInstant, stateAfter]
    );
    await client.query(
      `INSERT INTO time_tracking_sync_receipts
         (operation_id,payload_hash,status,event_id,received_at)
       VALUES ($1,$2,'accepted',$3,now())`,
      [operationId, hash, id]
    );
    await client.query(
      'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
      [req.session.user_id, 'time_tracking_event_accepted', { eventId: id, operationId, employeeId, deviceId, tagId, shiftId: shift.id, eventType, stateAfter }]
    );
    await client.query(
      'UPDATE time_tracking_devices SET last_seen_at=now(),updated_at=now() WHERE id=$1',
      [deviceId]
    );
    await client.query(
      'UPDATE time_tracking_tags SET last_seen_at=now(),updated_at=now() WHERE id=$1',
      [tagId]
    );
    return { httpStatus: 201, result: { ok: true, duplicate: false, status: 'accepted', eventId: id, state: stateAfter, shiftId: shift.id } };
  }

  router.post('/events/check-in', authedMutation, async (req, res, next) => {
    req.body = {
      ...req.body,
      eventType: 'check_in',
      _secureChallengeConsumed: false,
      _secureChallengeError: null
    };
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await prepareSecureTagChallengeForOperation(client, req.body, null, req.get('x-device-token') || '');
      await client.query('SAVEPOINT web_booking');
      const result = await processEvent(client, req, req.body);
      if (result.httpStatus >= 400) {
        await client.query('ROLLBACK TO SAVEPOINT web_booking');
        await client.query('RELEASE SAVEPOINT web_booking');
        await client.query('COMMIT');
        await recordRejectedReceipt(client, req.body, result);
      } else {
        await client.query('RELEASE SAVEPOINT web_booking');
        await client.query('COMMIT');
      }
      res.status(result.httpStatus).json(result.result);
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client?.release();
    }
  });
  for (const [path, eventType] of [
    ['/events/break-start', 'break_start'],
    ['/events/break-end', 'break_end'],
    ['/events/check-out', 'check_out']
  ]) {
    router.post(path, authedMutation, async (req, res, next) => {
      req.body = {
        ...req.body,
        eventType,
        _secureChallengeConsumed: false,
        _secureChallengeError: null
      };
      let client;
      try {
        client = await pool.connect();
        await client.query('BEGIN');
        await prepareSecureTagChallengeForOperation(client, req.body, null, req.get('x-device-token') || '');
        await client.query('SAVEPOINT web_booking');
        const result = await processEvent(client, req, req.body);
        if (result.httpStatus >= 400) {
          await client.query('ROLLBACK TO SAVEPOINT web_booking');
          await client.query('RELEASE SAVEPOINT web_booking');
          await client.query('COMMIT');
          await recordRejectedReceipt(client, req.body, result);
        } else {
          await client.query('RELEASE SAVEPOINT web_booking');
          await client.query('COMMIT');
        }
        res.status(result.httpStatus).json(result.result);
      } catch (error) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        next(error);
      } finally {
        client?.release();
      }
    });
  }

  router.post('/sync/batch', authedMutation, async (req, res, next) => {
    const operations = Array.isArray(req.body?.operations) ? req.body.operations : [];
    if (!operations.length) return res.status(400).json({ error: 'Mindestens eine Operation ist erforderlich' });
    if (operations.length > 500) return res.status(413).json({ error: 'Batch enthält zu viele Operationen' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const results = [];
      for (let index = 0; index < operations.length; index += 1) {
        const operation = operations[index];
        const body = {
          ...operation,
          _secureChallengeConsumed: false,
          _secureChallengeError: null
        };
        await prepareSecureTagChallengeForOperation(client, body, null, req.get('x-device-token') || '');
        const savepoint = `web_operation_${index}`;
        await client.query(`SAVEPOINT ${savepoint}`);
        const result = await processEvent(client, req, body);
        if (result.httpStatus >= 400) {
          await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          await client.query(`RELEASE SAVEPOINT ${savepoint}`);
          await recordRejectedReceipt(client, body, result);
        } else {
          await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        }
        results.push({ operationId: safeText(operation.operationId, 100), httpStatus: result.httpStatus, ...result.result });
      }
      await client.query('COMMIT');
      res.json({ results });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client.release();
    }
  });

  router.get('/events', authedRead, async (req, res, next) => {
    try {
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      const employeeId = req.query.employeeId ? safeText(req.query.employeeId, 100) : null;
      const siteId = req.query.siteId ? safeText(req.query.siteId, 100) : null;
      const from = req.query.from ? safeText(req.query.from, 10) : null;
      const to = req.query.to ? safeText(req.query.to, 10) : null;
      let sql = 'SELECT * FROM time_tracking_events WHERE 1=1';
      const params = [];
      if (!scope.full) {
        if (req.session.role === 'employee') {
          params.push(req.session.employee_id);
          sql += ` AND employee_id=$${params.length}`;
        } else {
          params.push(scope.siteIds);
          sql += ` AND site_id=ANY($${params.length}::text[])`;
        }
      }
      if (employeeId) {
        if (!scope.full && !scope.employeeIds.includes(employeeId)) return res.status(403).json({ error: 'Mitarbeiter liegt außerhalb des Objektbereichs' });
        params.push(employeeId);
        sql += ` AND employee_id=$${params.length}`;
      }
      if (siteId) {
        if (!scope.full && !scope.siteIds.includes(siteId)) return res.status(403).json({ error: 'Objekt liegt außerhalb des Objektbereichs' });
        params.push(siteId);
        sql += ` AND site_id=$${params.length}`;
      }
      if (from || to) {
        params.push(TIMEZONE, from || '0000-01-01', to || '9999-12-31');
        sql += ` AND (COALESCE(effective_time, server_time) AT TIME ZONE $${params.length - 2})::date BETWEEN $${params.length - 1}::date AND $${params.length}::date`;
      }
      sql += ' ORDER BY server_time DESC LIMIT 1000';
      const { rows } = await pool.query(sql, params);
      res.json({ events: rows });
    } catch (error) {
      next(error);
    }
  });

  router.post('/corrections', authedMutation, async (req, res, next) => {
    try {
      const eventId = safeText(req.body?.eventId, 100);
      const reason = safeText(req.body?.reason, 2000);
      if (!eventId || !reason) return res.status(400).json({ error: 'Event, neue Zeit und Grund sind erforderlich' });
      // Lokale Zeitangaben (datetime-local, ohne Zeitzone) gelten in
      // Europe/Berlin und werden DST-sicher nach UTC umgerechnet - unabhaengig
      // von der Systemzeitzone des Servers. Kein new Date(localTime), das auf
      // einem UTC-Server eine Stunde daneben liegen wuerde.
      const parsedTime = parseLocalDateTimeToUtc(req.body?.requestedTime, TIMEZONE);
      if (parsedTime.error === 'nonexistent') {
        return res.status(422).json({ error: 'Diese Uhrzeit existiert am gewählten Tag nicht (Zeitumstellung).', code: 'local_time_nonexistent' });
      }
      if (parsedTime.error === 'ambiguous') {
        return res.status(422).json({ error: 'Diese Uhrzeit kommt am gewählten Tag zweimal vor (Zeitumstellung). Bitte die Zeit mit Zeitzone angeben.', code: 'local_time_ambiguous' });
      }
      if (parsedTime.error || !parsedTime.iso) return res.status(400).json({ error: 'Event, neue Zeit und Grund sind erforderlich' });
      const requestedIso = parsedTime.iso;
      const eventRes = await pool.query('SELECT * FROM time_tracking_events WHERE id=$1', [eventId]);
      if (!eventRes.rows.length) return res.status(404).json({ error: 'Ereignis nicht gefunden' });
      const event = eventRes.rows[0];
      if (req.session.role === 'employee' && event.employee_id !== req.session.employee_id) return res.status(403).json({ error: 'Ereignis liegt außerhalb des eigenen Mitarbeiterbereichs' });
      if (req.session.role === 'site_lead') {
        const full = await readState(pool);
        const scope = scopedSiteAndEmployeeIds(full, req.session);
        if (!scope.siteIds.includes(event.site_id)) return res.status(403).json({ error: 'Ereignis liegt außerhalb des Objektbereichs' });
      }
      const id = crypto.randomUUID();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO time_tracking_event_corrections
             (id,event_id,requested_time,reason,requested_by,status,created_at,updated_at)
           VALUES ($1,$2,$3,$4,$5,'pending',now(),now())`,
          [id, eventId, requestedIso, reason, req.session.user_id]
        );
        await client.query(
          'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
          [req.session.user_id, 'time_tracking_correction_requested', { correctionId: id, eventId, requestedTime: requestedIso, requestedInput: String(req.body?.requestedTime || '').slice(0, 60), timezone: TIMEZONE, reason }]
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      res.status(201).json({ ok: true, correctionId: id, status: 'pending', requestedTime: requestedIso });
    } catch (error) {
      next(error);
    }
  });

  router.post('/corrections/:id/decision', authedMutation, async (req, res, next) => {
    try {
      if (!['management', 'admin', 'dispatcher', 'site_lead'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Korrekturberechtigung' });
      const decision = req.body?.decision;
      if (!['approved', 'rejected'].includes(decision)) return res.status(400).json({ error: 'Ungültige Entscheidung' });
      const id = safeText(req.params.id, 100);
      // Sperre auf der Korrekturzeile + Statuspruefung + Event-Aenderung +
      // Audit in EINER Transaktion: eine Entscheidung gilt genau einmal,
      // parallele Entscheidungen koennen sich nicht widersprechen, und ein
      // Fehler in einem Schritt rollt alles zurueck.
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const correction = await client.query(
          `SELECT c.*,e.employee_id,e.site_id
             FROM time_tracking_event_corrections c
             JOIN time_tracking_events e ON e.id=c.event_id
            WHERE c.id=$1
            FOR UPDATE OF c`,
          [id]
        );
        if (!correction.rows.length) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Korrektur nicht gefunden' });
        }
        const correctionRow = correction.rows[0];
        if (req.session.role === 'site_lead') {
          const full = await readState(pool);
          const scope = scopedSiteAndEmployeeIds(full, req.session);
          if (!scope.siteIds.includes(correctionRow.site_id)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ error: 'Korrektur liegt außerhalb des Objektbereichs' });
          }
        }
        if (correctionRow.status !== 'pending') {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Korrektur wurde bereits bearbeitet' });
        }
        let shiftId = null;
        if (decision === 'approved') {
          const shiftResult = await client.query(
            `SELECT id,employee_id,site_id,date,start_time,end_time
               FROM shifts
              WHERE employee_id=$1 AND site_id=$2`,
            [correctionRow.employee_id, correctionRow.site_id]
          );
          shiftId = resolveShiftForTime(
            shiftResult.rows,
            correctionRow.employee_id,
            correctionRow.site_id,
            correctionRow.requested_time,
            TIMEZONE
          );
          if (shiftId === 'ambiguous') {
            await client.query('ROLLBACK');
            return res.status(422).json({ error: 'Der neue Zeitpunkt liegt in mehreren Schichten; bitte die Schicht vor der Freigabe prüfen' });
          }
        }
        const updatedCorrection = await client.query(
          `UPDATE time_tracking_event_corrections
             SET status=$2,decided_by=$3,decided_at=now(),updated_at=now()
           WHERE id=$1 AND status='pending'`,
          [id, decision, req.session.user_id]
        );
        if (!updatedCorrection.rowCount) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Korrektur wurde bereits bearbeitet' });
        }
        if (decision === 'approved') {
          const updatedEvent = await client.query(
            'UPDATE time_tracking_events SET effective_time=$2,shift_id=$3 WHERE id=$1',
            [correctionRow.event_id, correctionRow.requested_time, shiftId]
          );
          if (!updatedEvent.rowCount) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Ereignis nicht gefunden' });
          }
        }
        await client.query(
          'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
          [req.session.user_id, 'time_tracking_correction_decided', { correctionId: id, eventId: correctionRow.event_id, decision, shiftId }]
        );
        await client.query('COMMIT');
        res.json({ ok: true, status: decision });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      next(error);
    }
  });

  // Löscht eine einzelne Buchung. Auch eine freigegebene Korrektur ändert nur
  // die Zeit – eine falsch erzeugte Buchung (z. B. Doppelbuchung) muss auch
  // entfernt werden können. Regeln:
  //  - nur berechtigte Rollen, Objektleitung nur im eigenen Objektbereich,
  //  - Begründung ist Pflicht und wird im Audit-Log mit dem vollständigen
  //    Datensatz festgehalten (nichts verschwindet spurlos),
  //  - die Buchung darf nicht die letzte sein, aus der der aktuelle Zustand des
  //    Mitarbeiters folgt (sonst würden Kommen/Gehen/Pause unlogisch),
  //  - abhängige Korrekturen und Quittungen (ON DELETE RESTRICT) werden vorher
  //    gezählt und führen zu einer klaren Meldung statt zu einem Datenbankfehler.
  router.delete('/events/:id', authedMutation, async (req, res, next) => {
    const client = await pool.connect();
    try {
      if (!['management', 'admin', 'dispatcher', 'site_lead'].includes(req.session.role)) {
        return res.status(403).json({ error: 'Keine Berechtigung zum Löschen von Buchungen' });
      }
      const eventId = safeText(req.params.id, 100);
      const reason = safeText(req.body?.reason, 1000);
      if (!reason) return res.status(400).json({ error: 'Grund für das Löschen ist erforderlich' });
      await client.query('BEGIN');
      const eventResult = await client.query('SELECT * FROM time_tracking_events WHERE id=$1 FOR UPDATE', [eventId]);
      if (!eventResult.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Buchung nicht gefunden' });
      }
      const event = eventResult.rows[0];
      if (req.session.role === 'site_lead') {
        const full = await readState(pool);
        const scope = scopedSiteAndEmployeeIds(full, req.session);
        if (!scope.siteIds.includes(event.site_id)) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Buchung liegt außerhalb des Objektbereichs' });
        }
      }
      await lockEmployee(client, event.employee_id);
      const latest = await latestEvent(client, event.employee_id);
      if (latest && latest.id === event.id) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'Die letzte Buchung bestimmt den aktuellen Zustand des Mitarbeiters und kann nicht gelöscht werden. Bitte zuerst eine Korrektur oder eine neue Buchung vornehmen.',
          code: 'event_is_latest_state'
        });
      }
      const dependents = await client.query(
        `SELECT (SELECT count(*) FROM time_tracking_event_corrections WHERE event_id=$1)::int AS corrections,
                (SELECT count(*) FROM time_tracking_sync_receipts WHERE event_id=$1)::int AS receipts`,
        [eventId]
      );
      const { corrections, receipts } = dependents.rows[0];
      if (corrections > 0 || receipts > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: `Zur Buchung gehören ${corrections} Korrektur(en) und ${receipts} Quittung(en). Sie kann erst gelöscht werden, wenn diese entfernt sind.`,
          code: 'event_in_use'
        });
      }
      await client.query('DELETE FROM time_tracking_events WHERE id=$1', [eventId]);
      await client.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, 'time_tracking_event_deleted', {
          eventId,
          employeeId: event.employee_id,
          siteId: event.site_id,
          eventType: event.event_type,
          clientTime: event.client_time,
          serverTime: event.server_time,
          effectiveTime: event.effective_time,
          source: event.source,
          deviceId: event.device_id,
          tagId: event.tag_id,
          reason
        }]
      );
      await client.query('COMMIT');
      res.json({ ok: true, eventId });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client.release();
    }
  });

  router.get('/time-accounts', authedRead, async (req, res, next) => {
    try {
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      let sql =
        `SELECT a.*,e.number,e.data AS employee_data
           FROM time_tracking_time_accounts a
           JOIN employees e ON e.id=a.employee_id
          WHERE 1=1`;
      const params = [];
      if (!scope.full) {
        if (req.session.role === 'employee') {
          params.push(req.session.employee_id);
          sql += ` AND a.employee_id=$${params.length}`;
        } else {
          params.push(scope.employeeIds);
          sql += ` AND a.employee_id=ANY($${params.length}::text[])`;
        }
      }
      sql += ' ORDER BY e.number,a.employee_id';
      const { rows } = await pool.query(sql, params);
      res.json({ accounts: rows });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/time-accounts/:employeeId', authedMutation, async (req, res, next) => {
    try {
      if (!['management', 'admin'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Zeitkonten-Berechtigung' });
      const employeeId = safeText(req.params.employeeId, 100);
      const employee = await pool.query('SELECT id FROM employees WHERE id=$1', [employeeId]);
      if (!employee.rows.length) return res.status(404).json({ error: 'Mitarbeiter nicht gefunden' });
      const contractMonthlyMinutes = Number(req.body?.contractMonthlyMinutes);
      const overtimeBalanceMinutes = Number(req.body?.overtimeBalanceMinutes || 0);
      const leaveBalanceDays = Number(req.body?.leaveBalanceDays || 0);
      if (!Number.isInteger(contractMonthlyMinutes) || contractMonthlyMinutes < 0) return res.status(400).json({ error: 'Monatliche Soll-Minuten sind ungültig' });
      if (!Number.isInteger(overtimeBalanceMinutes)) return res.status(400).json({ error: 'Überstundensaldo ist ungültig' });
      if (!Number.isFinite(leaveBalanceDays) || leaveBalanceDays < 0) return res.status(400).json({ error: 'Urlaubssaldo ist ungültig' });
      const asOfDate = req.body?.asOfDate ? safeText(req.body.asOfDate, 10) : null;
      if (asOfDate && !/^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) return res.status(400).json({ error: 'Ungültiges Stichtagsdatum' });
      // Kontostand und Audit gemeinsam in einer Transaktion (kein halb
      // gespeicherter Stand, wenn der Audit-Eintrag scheitert).
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO time_tracking_time_accounts
             (employee_id,contract_monthly_minutes,overtime_balance_minutes,leave_balance_days,as_of_date,updated_by,created_at,updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,now(),now())
           ON CONFLICT (employee_id) DO UPDATE
             SET contract_monthly_minutes=EXCLUDED.contract_monthly_minutes,
                 overtime_balance_minutes=EXCLUDED.overtime_balance_minutes,
                 leave_balance_days=EXCLUDED.leave_balance_days,
                 as_of_date=EXCLUDED.as_of_date,
                 updated_by=EXCLUDED.updated_by,
                 updated_at=now()`,
          [employeeId, contractMonthlyMinutes, overtimeBalanceMinutes, leaveBalanceDays, asOfDate, req.session.user_id]
        );
        await client.query(
          'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
          [req.session.user_id, 'time_tracking_time_account_updated', { employeeId, contractMonthlyMinutes, overtimeBalanceMinutes, leaveBalanceDays, asOfDate }]
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      res.json({ ok: true, employeeId });
    } catch (error) {
      next(error);
    }
  });

  router.post('/time-accounts/:employeeId/entries', authedMutation, async (req, res, next) => {
    try {
      if (!['management', 'admin', 'dispatcher'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Zeitkonto-Freigabeberechtigung' });
      const employeeId = safeText(req.params.employeeId, 100);
      const periodFrom = safeText(req.body?.periodFrom, 10);
      const periodTo = safeText(req.body?.periodTo, 10);
      const plannedMinutes = Number(req.body?.plannedMinutes);
      const workedMinutes = Number(req.body?.workedMinutes);
      const adjustmentMinutes = Number(req.body?.adjustmentMinutes || 0);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(periodFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(periodTo) || periodFrom > periodTo) return res.status(400).json({ error: 'Ungültiger Zeitkonten-Zeitraum' });
      if (!Number.isInteger(plannedMinutes) || plannedMinutes < 0 || !Number.isInteger(workedMinutes) || workedMinutes < 0 || !Number.isInteger(adjustmentMinutes)) return res.status(400).json({ error: 'Ungültige Zeitkontenwerte' });
      const employee = await pool.query('SELECT id FROM employees WHERE id=$1', [employeeId]);
      if (!employee.rows.length) return res.status(404).json({ error: 'Mitarbeiter nicht gefunden' });
      const balanceDeltaMinutes = workedMinutes - plannedMinutes + adjustmentMinutes;
      const entryReason = safeText(req.body?.reason, 2000);
      const id = crypto.randomUUID();
      // Kontostand sperren (FOR UPDATE), Buchung einfuegen, Saldo fortschreiben
      // und Audit schreiben - in EINER Transaktion. Gleiche Buchung (identischer
      // Zeitraum/Werte/Grund) wird nicht doppelt gebucht (409).
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO time_tracking_time_accounts
             (employee_id,contract_monthly_minutes,overtime_balance_minutes,leave_balance_days,as_of_date,updated_by,created_at,updated_at)
           VALUES ($1,0,0,0,NULL,$2,now(),now())
           ON CONFLICT (employee_id) DO NOTHING`,
          [employeeId, req.session.user_id]
        );
        const account = await client.query(
          'SELECT overtime_balance_minutes FROM time_tracking_time_accounts WHERE employee_id=$1 FOR UPDATE',
          [employeeId]
        );
        const duplicate = await client.query(
          `SELECT id FROM time_tracking_time_account_entries
            WHERE employee_id=$1 AND period_from=$2::date AND period_to=$3::date
              AND planned_minutes=$4 AND worked_minutes=$5 AND adjustment_minutes=$6
              AND COALESCE(reason,'')=$7
            LIMIT 1`,
          [employeeId, periodFrom, periodTo, plannedMinutes, workedMinutes, adjustmentMinutes, entryReason]
        );
        if (duplicate.rows.length) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Diese Zeitkontobuchung existiert bereits.', entryId: duplicate.rows[0].id });
        }
        await client.query(
          `INSERT INTO time_tracking_time_account_entries
             (id,employee_id,period_from,period_to,planned_minutes,worked_minutes,adjustment_minutes,balance_delta_minutes,reason,created_by,created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())`,
          [id, employeeId, periodFrom, periodTo, plannedMinutes, workedMinutes, adjustmentMinutes, balanceDeltaMinutes, entryReason, req.session.user_id]
        );
        const newBalance = Number(account.rows[0]?.overtime_balance_minutes || 0) + balanceDeltaMinutes;
        await client.query(
          `UPDATE time_tracking_time_accounts
             SET overtime_balance_minutes=$2,
                 updated_by=$3,
                 updated_at=now()
           WHERE employee_id=$1`,
          [employeeId, newBalance, req.session.user_id]
        );
        await client.query(
          'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
          [req.session.user_id, 'time_tracking_time_account_entry_created', { entryId: id, employeeId, periodFrom, periodTo, balanceDeltaMinutes, overtimeBalanceMinutes: newBalance }]
        );
        await client.query('COMMIT');
        res.status(201).json({ ok: true, entryId: id, balanceDeltaMinutes });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      next(error);
    }
  });

  async function reportData(req, res, next) {
    try {
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      const from = safeText(req.query.from || '', 10);
      const to = safeText(req.query.to || '', 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
        return res.status(400).json({ error: 'Gültiger Zeitraum mit from und to ist erforderlich' });
      }
      let sql = `SELECT * FROM time_tracking_events
                 WHERE COALESCE(
                   (SELECT s.date FROM shifts s WHERE s.id = time_tracking_events.shift_id),
                   (COALESCE(time_tracking_events.effective_time, time_tracking_events.server_time) AT TIME ZONE $1)::date
                 ) BETWEEN $2::date AND $3::date`;
      const params = [TIMEZONE, from, to];
      if (!scope.full) {
        if (req.session.role === 'employee') {
          params.push(req.session.employee_id);
          sql += ` AND employee_id=$${params.length}`;
        } else {
          params.push(scope.siteIds);
          sql += ` AND site_id=ANY($${params.length}::text[])`;
        }
      }
      if (req.query.employeeId) {
        const employeeId = safeText(req.query.employeeId, 100);
        if (!scope.full && !scope.employeeIds.includes(employeeId)) return res.status(403).json({ error: 'Mitarbeiter liegt außerhalb des Objektbereichs' });
        params.push(employeeId);
        sql += ` AND employee_id=$${params.length}`;
      }
      if (req.query.siteId) {
        const siteId = safeText(req.query.siteId, 100);
        if (!scope.full && !scope.siteIds.includes(siteId)) return res.status(403).json({ error: 'Objekt liegt außerhalb des Objektbereichs' });
        params.push(siteId);
        sql += ` AND site_id=$${params.length}`;
      }
      sql += ' ORDER BY employee_id,server_time';
      const { rows } = await pool.query(sql, params);
      let correctionSql =
        `SELECT c.*,e.employee_id,e.site_id,e.event_type,e.server_time
           FROM time_tracking_event_corrections c
           JOIN time_tracking_events e ON e.id=c.event_id
          WHERE c.status='approved'
            AND (c.requested_time AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date`;
      const correctionParams = [TIMEZONE, from, to];
      if (!scope.full) {
        if (req.session.role === 'employee') {
          correctionParams.push(req.session.employee_id);
          correctionSql += ` AND e.employee_id=$${correctionParams.length}`;
        } else {
          correctionParams.push(scope.siteIds);
          correctionSql += ` AND e.site_id=ANY($${correctionParams.length}::text[])`;
        }
      }
      if (req.query.employeeId) {
        correctionParams.push(safeText(req.query.employeeId, 100));
        correctionSql += ` AND e.employee_id=$${correctionParams.length}`;
      }
      if (req.query.siteId) {
        correctionParams.push(safeText(req.query.siteId, 100));
        correctionSql += ` AND e.site_id=$${correctionParams.length}`;
      }
      correctionSql += ' ORDER BY c.requested_time';
      const corrections = await pool.query(correctionSql, correctionParams);
      res.json({
        from,
        to,
        events: rows,
        approvedCorrections: corrections.rows,
        summary: summarizeEvents(rows, full.shifts)
      });
    } catch (error) {
      next(error);
    }
  }

  router.get('/reports/daily', authedRead, reportData);
  router.get('/reports/monthly', authedRead, reportData);

  router.get('/reports/dashboard', authedRead, async (req, res, next) => {
    try {
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      const today = zonedParts(new Date(), TIMEZONE).date;
      let eventSql = `SELECT * FROM time_tracking_events
                       WHERE COALESCE(
                         (SELECT s.date FROM shifts s WHERE s.id = time_tracking_events.shift_id),
                         (COALESCE(effective_time, server_time) AT TIME ZONE $1)::date
                       ) = $2::date`;
      const eventParams = [TIMEZONE, today];
      if (!scope.full) {
        if (req.session.role === 'employee') {
          eventParams.push(req.session.employee_id);
          eventSql += ` AND employee_id=$${eventParams.length}`;
        } else {
          eventParams.push(scope.siteIds);
          eventSql += ` AND site_id=ANY($${eventParams.length}::text[])`;
        }
      }
      eventSql += ' ORDER BY employee_id,server_time';
      const eventRows = await pool.query(eventSql, eventParams);
      const byEmployee = new Map();
      for (const event of eventRows.rows) {
        byEmployee.set(event.employee_id, event.state_after);
      }
      let correctionSql = `SELECT c.* FROM time_tracking_event_corrections c
                           JOIN time_tracking_events e ON e.id=c.event_id
                           WHERE c.status='pending'`;
      const correctionParams = [];
      if (!scope.full) {
        if (req.session.role === 'employee') {
          correctionParams.push(req.session.employee_id);
          correctionSql += ` AND e.employee_id=$${correctionParams.length}`;
        } else {
          correctionParams.push(scope.siteIds);
          correctionSql += ` AND e.site_id=ANY($${correctionParams.length}::text[])`;
        }
      }
      const corrections = await pool.query(correctionSql, correctionParams);
      let deviceSql = 'SELECT count(*)::int AS count FROM time_tracking_devices WHERE status=$1';
      const deviceParams = ['active'];
      if (!scope.full) {
        if (req.session.role === 'employee') {
          deviceSql = 'SELECT 0::int AS count';
          deviceParams.length = 0;
        } else {
          deviceSql = 'SELECT count(*)::int AS count FROM time_tracking_devices WHERE status=$1 AND site_id=ANY($2::text[])';
          deviceParams.push(scope.siteIds);
        }
      }
      const devices = await pool.query(deviceSql, deviceParams);
      res.json({
        date: today,
        checkedIn: [...byEmployee.values()].filter(value => value === 'checked_in').length,
        onBreak: [...byEmployee.values()].filter(value => value === 'on_break').length,
        checkedOut: [...byEmployee.values()].filter(value => value === 'checked_out').length,
        openCorrections: corrections.rows.length,
        activeDevices: devices.rows[0]?.count || 0,
        summary: summarizeEvents(eventRows.rows, full.shifts)
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/reports/export.csv', authedRead, async (req, res, next) => {
    try {
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      const from = safeText(req.query.from || '', 10);
      const to = safeText(req.query.to || '', 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return res.status(400).json({ error: 'Gültiger Zeitraum erforderlich' });
      let sql = `SELECT e.*,s.data->>'name' AS site_name FROM time_tracking_events e JOIN sites s ON s.id=e.site_id
                 WHERE COALESCE(
                   (SELECT s2.date FROM shifts s2 WHERE s2.id = e.shift_id),
                   (COALESCE(e.effective_time, e.server_time) AT TIME ZONE $1)::date
                 ) BETWEEN $2::date AND $3::date`;
      const params = [TIMEZONE, from, to];
      if (!scope.full) {
        if (req.session.role === 'employee') {
          params.push(req.session.employee_id);
          sql += ` AND e.employee_id=$${params.length}`;
        } else {
          params.push(scope.siteIds);
          sql += ` AND e.site_id=ANY($${params.length}::text[])`;
        }
      }
      sql += ' ORDER BY e.employee_id,e.server_time';
      const { rows } = await pool.query(sql, params);
      const employeeIds = [...new Set(rows.map(row => row.employee_id))];
      const employees = employeeIds.length
        ? await pool.query('SELECT id,number,data FROM employees WHERE id=ANY($1::text[])', [employeeIds])
        : { rows: [] };
      const names = new Map(employees.rows.map(row => [row.id, `${row.data?.first || ''} ${row.data?.last || ''}`.trim()]));
      const csvRows = [
        ['Mitarbeiter-ID','Mitarbeiter','Objekt','Ereignis','Zeit','Gerät','Tag','Schicht','Status','Operation-ID'],
        ...rows.map(row => [row.employee_id,names.get(row.employee_id) || '',row.site_name,row.event_type,new Date(row.effective_time || row.server_time).toISOString(),row.device_id,row.tag_id,row.shift_id || '',row.state_after,row.operation_id]),
        [],
        ['Mitarbeiter-ID','Datum','Kommen','Gehen','Pause-Minuten','Ist-Minuten','Soll-Minuten','Saldo-Minuten','Status'],
        ...summarizeEvents(rows, full.shifts).map(summary => [
          summary.employeeId,
          summary.date,
          summary.checkIn || '',
          summary.checkOut || '',
          summary.breakMinutes,
          summary.workedMinutes,
          summary.plannedMinutes,
          summary.balanceMinutes,
          summary.status
        ])
      ];
      // CSV-Formel-Injection verhindern: Zellen, die mit = + - @ (oder Tab/CR)
      // beginnen, bekommen ein fuehrendes Apostroph, damit Excel/LibreOffice den
      // Inhalt als Text und nicht als Formel ausfuehrt. Escaping bleibt erhalten.
      const escape = value => {
        const raw = String(value ?? '');
        const guarded = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
        return `"${guarded.replace(/"/g,'""')}"`;
      };
      const csv = csvRows.map(row => row.map(escape).join(';')).join('\r\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="zeiterfassung-${from}-${to}.csv"`);
      res.send(`\uFEFF${csv}`);
    } catch (error) {
      next(error);
    }
  });

  router.get('/reports/export.pdf', authedRead, async (req, res, next) => {
    try {
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      const from = safeText(req.query.from || '', 10);
      const to = safeText(req.query.to || '', 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return res.status(400).json({ error: 'Gültiger Zeitraum erforderlich' });
      let sql = `SELECT e.*,s.data->>'name' AS site_name FROM time_tracking_events e JOIN sites s ON s.id=e.site_id
                 WHERE COALESCE(
                   (SELECT s2.date FROM shifts s2 WHERE s2.id = e.shift_id),
                   (COALESCE(e.effective_time, e.server_time) AT TIME ZONE $1)::date
                 ) BETWEEN $2::date AND $3::date`;
      const params = [TIMEZONE, from, to];
      if (!scope.full) {
        if (req.session.role === 'employee') {
          params.push(req.session.employee_id);
          sql += ` AND e.employee_id=$${params.length}`;
        } else {
          params.push(scope.siteIds);
          sql += ` AND e.site_id=ANY($${params.length}::text[])`;
        }
      }
      const employeeId = req.query.employeeId ? safeText(req.query.employeeId, 100) : null;
      if (employeeId) {
        if (!scope.full && !scope.employeeIds.includes(employeeId)) return res.status(403).json({ error: 'Mitarbeiter liegt außerhalb des Objektbereichs' });
        params.push(employeeId);
        sql += ` AND e.employee_id=$${params.length}`;
      }
      sql += ' ORDER BY e.employee_id,e.server_time';
      const { rows } = await pool.query(sql, params);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `${employeeId ? 'inline' : 'attachment'}; filename="${employeeId ? `stundenzettel-${employeeId}-${from}-${to}` : `zeiterfassung-${from}-${to}`}.pdf"`);
      const doc = new PDFDocument({ margin: 36, size: 'A4' });
      doc.pipe(res);
      doc.fontSize(16).text(employeeId ? 'Wachtwerk – Stundenzettel' : 'Wachtwerk – Zeiterfassung');
      doc.moveDown(0.4);
      const employeeLabel = employeeId
        ? ((full.employees || []).find(e => e.id === employeeId) ? `${(full.employees || []).find(e => e.id === employeeId).first || ''} ${(full.employees || []).find(e => e.id === employeeId).last || ''}`.trim() : employeeId)
        : null;
      if (employeeLabel) doc.fontSize(11).text(`Mitarbeiter: ${employeeLabel}`);
      doc.fontSize(10).text(`Zeitraum: ${from} bis ${to}`);
      doc.text(`Erstellt: ${new Date().toLocaleString('de-DE', { timeZone: TIMEZONE })}`);
      doc.moveDown();
      if (!rows.length) {
        doc.text('Keine serverbestätigten Zeiterfassungsereignisse im gewählten Zeitraum.');
      } else {
        const employeeNames = new Map((full.employees || []).map(e => [e.id, `${e.first || ''} ${e.last || ''}`.trim() || e.id]));
        const siteNames = new Map((full.sites || []).map(s => [s.id, s.name]));
        const summaries = summarizeEvents(rows, full.shifts);
        const byEmployee = new Map();
        for (const summary of summaries) {
          if (!byEmployee.has(summary.employeeId)) byEmployee.set(summary.employeeId, []);
          byEmployee.get(summary.employeeId).push(summary);
        }
        for (const [employeeId, days] of byEmployee) {
          doc.fontSize(12).fillColor('#111').text(employeeNames.get(employeeId) || employeeId);
          doc.moveDown(0.2);
          for (const summary of days) {
            const objects = (summary.siteIds || []).map(id => siteNames.get(id) || id).join(', ') || '–';
            doc.fontSize(9).fillColor('#111').text(
              `${summary.date} · Objekt: ${objects} · Gekommen ${formatTime(summary.checkIn)} · Gegangen ${formatTime(summary.checkOut)}`
            );
            doc.fillColor('#555').text(
              `Pause ${summary.breakMinutes} Min · Geleistet ${summary.workedMinutes} Min · Geplant ${summary.plannedMinutes} Min · Saldo ${summary.balanceMinutes} Min · ${summary.status === 'closed' ? 'abgeschlossen' : summary.status === 'open' ? 'läuft' : 'unvollständig'}`
            );
            doc.moveDown(0.15);
          }
          doc.moveDown(0.6);
        }
        const totals = summaries.reduce((acc, s) => ({
          worked: acc.worked + s.workedMinutes,
          planned: acc.planned + s.plannedMinutes,
          balance: acc.balance + s.balanceMinutes
        }), { worked: 0, planned: 0, balance: 0 });
        doc.fontSize(11).fillColor('#111').text('Gesamtsumme');
        doc.fontSize(9).text(`Geleistet ${totals.worked} Min · Geplant ${totals.planned} Min · Saldo ${totals.balance} Min`);
      }
      doc.moveDown(2);
      doc.fontSize(9).fillColor('#333').text('Ort, Datum: ______________________________', { width: 520 });
      doc.moveDown(2);
      doc.text('Unterschrift Mitarbeiter: ______________________________     Unterschrift Vorgesetzter: ______________________________', { width: 520 });
      doc.end();
    } catch (error) {
      next(error);
    }
  });

  router.get('/sync/pending/:clientId', authedRead, async (req, res, next) => {
    if (!['management', 'admin', 'dispatcher', 'site_lead', 'employee'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
    const clientId = safeText(req.params.clientId, 100);
    if (!clientId) return res.status(400).json({ error: 'Client-ID erforderlich' });
    // Es gibt serverseitig keine Client-Identität; Pending-Status lebt auf dem
    // Terminal. Ein stilles leeres Ergebnis würde die UI falsch anzeigen.
    res.status(501).json({ error: 'Serverseitiger Sync-Pending-Status ist nicht implementiert', code: 'not_implemented' });
  });

  // ---------- Quarantäne: separat von der normalen Buchung ----------
  // Diese Helfer sind ausschließlich für den Quarantäne-Upload-/Verwaltungsweg.
  // Es gibt keinen Pfad, der aus einer Quarantäne-Zeile eine normale
  // time_tracking_events- oder time_tracking_sync_receipts-Zeile ableitet.

  function quarantineHttpError(status, code, message, extra = {}) {
    return Object.assign(new Error(message), { status, code, extra });
  }

  function isQuarantineAuditFailure(error) {
    return Boolean(error && (
      error.code === 'insufficient_privilege'
      || /quarantine_audit|Audit-Hashkette|append-only/i.test(error.message || '')
    ));
  }

  function decryptQuarantinePayload(encrypted, settingsSecretValue) {
    const json = decryptSecret(encrypted, settingsSecretValue);
    if (!json) return null;
    try { return JSON.parse(json); } catch (_) { return null; }
  }

  async function quarantineScopeFor(req) {
    if (!['management', 'admin', 'dispatcher', 'site_lead'].includes(req.session.role)) {
      throw quarantineHttpError(403, 'quarantine_forbidden', 'Keine Berechtigung für Quarantäneverwaltung');
    }
    const scope = scopedSiteAndEmployeeIds(await readState(pool), req.session);
    return { full: scope.full, siteIds: scope.siteIds || [] };
  }

  async function appendQuarantineAudit(client, entry) {
    const chain = await client.query(
      'SELECT last_hash FROM time_tracking_quarantine_audit_chain WHERE id = true FOR UPDATE'
    );
    const prevHash = chain.rows[0]?.last_hash || GENESIS_HASH;
    const sealed = buildQuarantineAuditEntry({ ...entry, prevHash });
    await client.query(
      `INSERT INTO time_tracking_quarantine_audit
         (id,quarantine_id,actor_id,actor_role,action,result,detail,detail_sha256,prev_hash,entry_hash,hash_algorithm,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,'sha256',$11)`,
      [
        sealed.id,
        sealed.quarantine_id,
        sealed.actor_id,
        sealed.actor_role,
        sealed.action,
        sealed.result,
        sealed.detail,
        sealed.detail_sha256,
        sealed.prev_hash,
        sealed.entry_hash,
        sealed.created_at
      ]
    );
    return sealed;
  }

  async function loadScopedQuarantineRecords(client, req, scope) {
    const params = [];
    const where = scope.full
      ? ''
      : (params.push(scope.siteIds || []), 'WHERE q.site_id = ANY($1::text[])');
    const { rows } = await client.query(
      `SELECT q.*, d.name AS device_name
         FROM time_tracking_quarantine_records q
         JOIN time_tracking_devices d ON d.id = q.device_id
         ${where}
        ORDER BY q.received_at DESC
        LIMIT 500`,
      params
    );
    if (!rows.length) return { records: [], conflictsByOperation: new Map() };
    const operations = rows.map((row) => row.operation_id);
    const conflictResult = await client.query(
      `SELECT id,operation_id,device_id,site_id,existing_payload_sha256,incoming_payload_enc,
              incoming_payload_sha256,received_at
         FROM time_tracking_quarantine_conflicts
        WHERE operation_id = ANY($1::text[])
        ORDER BY received_at DESC`,
      [operations]
    );
    const conflictsByOperation = new Map();
    for (const conflict of conflictResult.rows) {
      const incoming = decryptQuarantinePayload(conflict.incoming_payload_enc, settingsSecret);
      if (!incoming) throw quarantineHttpError(500, 'quarantine_conflict_undecryptable', `Konflikt-Payload (ID ${conflict.id}) ist nicht entschlüsselbar`);
      const list = conflictsByOperation.get(conflict.operation_id) || [];
      list.push({
        id: conflict.id,
        deviceId: conflict.device_id,
        siteId: conflict.site_id,
        existingPayloadSha256: conflict.existing_payload_sha256,
        incomingPayloadSha256: conflict.incoming_payload_sha256,
        incomingPayload: incoming,
        receivedAt: conflict.received_at
      });
      conflictsByOperation.set(conflict.operation_id, list);
    }
    const records = rows.map((row) => {
      const original = decryptQuarantinePayload(row.original_payload_enc, settingsSecret);
      if (!original) throw quarantineHttpError(500, 'quarantine_payload_undecryptable', 'Gespeicherter Payload ist nicht entschlüsselbar');
      return {
        id: row.id,
        operationId: row.operation_id,
        deviceId: row.device_id,
        deviceName: row.device_name,
        siteId: row.site_id,
        sequenceNo: Number(row.sequence_no),
        originalPayload: original,
        payloadSha256: row.payload_sha256,
        originalStatus: row.original_status,
        deviceSecurityStatus: row.device_security_status,
        trustStatus: row.trust_status,
        quarantineStatus: row.quarantine_status,
        originalCreatedAt: row.original_created_at,
        originalLastAttemptAt: row.original_last_attempt_at,
        errorCode: row.error_code,
        conflictReason: row.conflict_reason,
        receivedAt: row.received_at,
        validatedAt: row.validated_at,
        reviewedBy: row.reviewed_by,
        reviewedAt: row.reviewed_at,
        reviewedRole: row.reviewed_role,
        reviewNote: row.review_note,
        decisionAction: row.decision_action,
        decisionResult: row.decision_result,
        decidedAt: row.decided_at,
        integrityConflicts: conflictsByOperation.get(row.operation_id) || []
      };
    });
    return { records, conflictsByOperation };
  }

  function buildQuarantineExportRecords(records) {
    // Export enthält die Originaldaten einmal und Konflikte nur über Prüfsummen,
    // um dieselben sensiblen Inhalte nicht mehrfach zu kopieren.
    return records.map((record) => ({
      id: record.id,
      operationId: record.operationId,
      deviceId: record.deviceId,
      siteId: record.siteId,
      sequenceNo: record.sequenceNo,
      originalPayload: record.originalPayload,
      payloadSha256: record.payloadSha256,
      originalStatus: record.originalStatus,
      deviceSecurityStatus: record.deviceSecurityStatus,
      trustStatus: record.trustStatus,
      quarantineStatus: record.quarantineStatus,
      originalCreatedAt: record.originalCreatedAt,
      originalLastAttemptAt: record.originalLastAttemptAt,
      errorCode: record.errorCode,
      conflictReason: record.conflictReason,
      receivedAt: record.receivedAt,
      validatedAt: record.validatedAt,
      reviewedBy: record.reviewedBy,
      reviewedAt: record.reviewedAt,
      reviewedRole: record.reviewedRole,
      reviewNote: record.reviewNote,
      decisionAction: record.decisionAction,
      decisionResult: record.decisionResult,
      decidedAt: record.decidedAt,
      integrityConflicts: record.integrityConflicts.map((conflict) => ({
        id: conflict.id,
        existingPayloadSha256: conflict.existingPayloadSha256,
        incomingPayloadSha256: conflict.incomingPayloadSha256,
        receivedAt: conflict.receivedAt
      }))
    }));
  }

  router.post('/terminal/quarantine/upload', terminalDeviceAuth, quarantineLimiter, async (req, res, next) => {
    const client = await pool.connect();
    try {
      if (!req.deviceAuth?.deviceId) {
        return res.status(401).json({ error: 'Kryptografische Geräteauthentifizierung erforderlich', code: 'device_signature_required' });
      }
      const deviceId = String(req.deviceAuth.deviceId).toLowerCase();
      const records = Array.isArray(req.body?.records) ? req.body.records : null;
      if (!records || records.length < 1 || records.length > 100) {
        return res.status(400).json({ error: '1 bis 100 Quarantänedatensätze erforderlich', code: 'invalid_quarantine_batch' });
      }
      if (Buffer.byteLength(JSON.stringify(req.body || {}), 'utf8') > 256 * 1024) {
        return res.status(413).json({ error: 'Quarantäne-Upload zu groß', code: 'quarantine_payload_too_large' });
      }

      await client.query('BEGIN');
      const deviceResult = await client.query(
        `SELECT id,site_id,status,activation_status,security_status,public_key_pem
           FROM time_tracking_devices WHERE id=$1 FOR UPDATE`,
        [deviceId]
      );
      if (!deviceResult.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Gerät nicht gefunden', code: 'device_not_found' });
      }
      const device = deviceResult.rows[0];
      if (!device.public_key_pem) {
        await client.query('ROLLBACK');
        return res.status(403).json({
          error: 'Quarantäne-Upload ohne kryptografischen Geräteschlüssel ist nicht erlaubt',
          code: 'device_key_not_registered',
          manualExportRequired: true,
          manualExportPath: manualExportPath()
        });
      }
      if (device.security_status === 'revoked' || device.activation_status === 'revoked' || device.status === 'disabled') {
        await client.query('ROLLBACK');
        return res.status(403).json({
          error: 'Widerrufenes Gerät darf keine Quarantänesicherung senden',
          code: 'device_revoked',
          manualExportRequired: true,
          manualExportPath: manualExportPath()
        });
      }
      if (!['active', 'blocked'].includes(device.security_status)) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Gerätestatus darf keine Quarantänesicherung senden', code: 'quarantine_device_state_denied' });
      }
      if (!device.site_id) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Gerät ist keinem Objekt zugeordnet; Objektscope nicht möglich', code: 'device_site_missing' });
      }
      const trustStatus = quarantineTrustStatus(device);
      const seen = new Map();
      const receipts = [];

      for (const record of records) {
        const validated = validateQuarantineRecord(record, deviceId);
        if (!validated) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Quarantänedatensatz ungültig', code: 'invalid_quarantine_record' });
        }
        if (seen.has(validated.operationId)) {
          const existing = seen.get(validated.operationId);
          if (existing.payloadSha256 !== validated.payloadHash) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Operation-ID wurde im Batch mit anderem Inhalt verwendet', code: 'operation_conflict' });
          }
          if (existing.alreadyServerConfirmed) {
            receipts.push({
              operationId: validated.operationId,
              deviceId,
              eventId: existing.eventId,
              sha256: validated.payloadHash,
              storageStatus: 'already_server_confirmed',
              timeTrackingStatus: 'accepted',
              note: 'Server hat die Buchung bereits bestätigt; Quarantäne erzeugt keine neue Buchung.'
            });
            continue;
          }
          receipts.push({
            operationId: validated.operationId,
            deviceId,
            quarantineId: existing.quarantineId,
            sha256: validated.payloadHash,
            storageStatus: 'duplicate',
            timeTrackingStatus: 'not_confirmed',
            note: 'Im Batch wiederholt; identischer Inhalt, keine neue Ablage.'
          });
          continue;
        }
        seen.set(validated.operationId, { payloadSha256: validated.payloadHash, quarantineId: null });

        // Bereits bestätigte normale Buchung: keine zweite Buchung, keine
        // Quarantäne-Ablage, nur die serverseitige Bestätigung wird gereflektiert.
        const normalReceipt = await client.query(
          `SELECT r.operation_id,r.payload_hash,r.status,r.event_id,e.device_id,e.status AS event_status
             FROM time_tracking_sync_receipts r
             LEFT JOIN time_tracking_events e ON e.id = r.event_id
            WHERE r.operation_id = $1`,
          [validated.operationId]
        );
        if (normalReceipt.rows.length) {
          const receipt = normalReceipt.rows[0];
          if (receipt.payload_hash !== validated.payloadHash) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Operation-ID wurde bereits mit anderem Inhalt normal verarbeitet', code: 'operation_conflict' });
          }
          if (receipt.status === 'accepted' && receipt.event_id && receipt.event_status === 'accepted' && receipt.device_id === deviceId) {
            seen.set(validated.operationId, {
              payloadSha256: validated.payloadHash,
              quarantineId: null,
              alreadyServerConfirmed: true,
              eventId: receipt.event_id
            });
            receipts.push({
              operationId: validated.operationId,
              deviceId,
              eventId: receipt.event_id,
              sha256: validated.payloadHash,
              storageStatus: 'already_server_confirmed',
              timeTrackingStatus: 'accepted',
              note: 'Server hat die Buchung bereits bestätigt; Quarantäne erzeugt keine neue Buchung.'
            });
            continue;
          }
          // Gleicher Inhalt, aber normal nicht bestätigt (z. B. abgelehnt):
          // Die Daten bleiben in der Quarantäne, ohne normale Daten zu verändern.
        }

        const existing = await client.query(
          'SELECT * FROM time_tracking_quarantine_records WHERE operation_id = $1 FOR UPDATE',
          [validated.operationId]
        );
        if (existing.rows.length) {
          const row = existing.rows[0];
          if (row.device_id !== deviceId || row.payload_sha256 !== validated.payloadHash) {
            const conflict = await client.query(
              `SELECT id FROM time_tracking_quarantine_conflicts
                WHERE operation_id = $1 AND incoming_payload_sha256 = $2`,
              [validated.operationId, validated.payloadHash]
            );
            if (conflict.rows.length) {
              receipts.push({
                operationId: validated.operationId,
                deviceId,
                quarantineId: row.id,
                sha256: validated.payloadHash,
                storageStatus: 'integrity_conflict',
                timeTrackingStatus: 'not_confirmed',
                note: 'Identischer Konflikt bereits gespeichert; keine neue Buchung.'
              });
              continue;
            }
            const encrypted = encryptSecret(validated.original, settingsSecret);
            await client.query(
              `INSERT INTO time_tracking_quarantine_conflicts
                 (id,operation_id,device_id,site_id,existing_payload_sha256,incoming_payload_enc,incoming_payload_sha256,received_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
              [
                crypto.randomUUID(),
                validated.operationId,
                deviceId,
                device.site_id,
                row.payload_sha256,
                encrypted,
                validated.payloadHash
              ]
            );
            await client.query(
              `UPDATE time_tracking_quarantine_records
                  SET quarantine_status = 'integrity_conflict',
                      conflict_reason = COALESCE(conflict_reason, 'Inhaltskonflikt bei Upload')
                WHERE id = $1`,
              [row.id]
            );
            const audit = await appendQuarantineAudit(client, {
              id: crypto.randomUUID(),
              quarantineId: row.id,
              actorId: null,
              actorRole: 'device',
              action: 'integrity_conflict',
              result: 'conflict',
              detail: {
                operationId: validated.operationId,
                deviceId,
                siteId: device.site_id,
                sequenceNo: validated.sequenceNo,
                existingPayloadSha256: row.payload_sha256,
                incomingPayloadSha256: validated.payloadHash,
                conflictReason: 'Inhaltskonflikt bei Upload'
              }
            });
            seen.set(validated.operationId, { payloadSha256: validated.payloadHash, quarantineId: row.id });
            receipts.push({
              operationId: validated.operationId,
              deviceId,
              quarantineId: row.id,
              sha256: validated.payloadHash,
              storageStatus: 'integrity_conflict',
              timeTrackingStatus: 'not_confirmed',
              auditId: audit.id,
              note: 'Inhaltskonflikt gespeichert; keine Buchung wurde überschrieben oder bestätigt.'
            });
            continue;
          }
          const audits = await client.query(
            'SELECT id,action FROM time_tracking_quarantine_audit WHERE quarantine_id = $1 ORDER BY seq',
            [row.id]
          );
          receipts.push({
            operationId: validated.operationId,
            deviceId,
            quarantineId: row.id,
            sha256: row.payload_sha256,
            storageStatus: 'duplicate',
            timeTrackingStatus: 'not_confirmed',
            auditIds: audits.rows.map((rowAudit) => rowAudit.id),
            note: 'Bereits zentral gesichert; keine doppelte Buchung, keine Arbeitszeitbestätigung.'
          });
          continue;
        }

        const quarantineId = crypto.randomUUID();
        seen.set(validated.operationId, { payloadSha256: validated.payloadHash, quarantineId });
        const encrypted = encryptSecret(validated.original, settingsSecret);
        await client.query(
          `INSERT INTO time_tracking_quarantine_records
             (id,operation_id,device_id,site_id,sequence_no,original_payload_enc,payload_sha256,
              original_status,device_security_status,trust_status,quarantine_status,
              original_created_at,original_last_attempt_at,error_code,conflict_reason,received_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'received',$11,$12,$13,$14,now())`,
          [
            quarantineId,
            validated.operationId,
            deviceId,
            device.site_id,
            validated.sequenceNo,
            encrypted,
            validated.payloadHash,
            validated.originalStatus,
            device.security_status,
            trustStatus,
            validated.original.createdAt,
            validated.original.lastAttemptAt,
            safeText(validated.original.errorCode, 200) || null,
            safeText(validated.original.conflictReason, 2000) || null
          ]
        );
        const receivedAudit = await appendQuarantineAudit(client, {
          id: crypto.randomUUID(),
          quarantineId,
          actorId: null,
          actorRole: 'device',
          action: 'received',
          result: 'success',
          detail: {
            operationId: validated.operationId,
            deviceId,
            siteId: device.site_id,
            sequenceNo: validated.sequenceNo,
            originalStatus: validated.originalStatus,
            deviceSecurityStatus: device.security_status,
            trustStatus,
            payloadSha256: validated.payloadHash
          }
        });
        await client.query(
          `UPDATE time_tracking_quarantine_records
              SET quarantine_status = 'validated', validated_at = now()
            WHERE id = $1`,
          [quarantineId]
        );
        const validatedAudit = await appendQuarantineAudit(client, {
          id: crypto.randomUUID(),
          quarantineId,
          actorId: null,
          actorRole: 'device',
          action: 'validated',
          result: 'success',
          detail: {
            operationId: validated.operationId,
            deviceId,
            siteId: device.site_id,
            sequenceNo: validated.sequenceNo,
            payloadSha256: validated.payloadHash,
            receivedAuditId: receivedAudit.id
          }
        });
        receipts.push({
          operationId: validated.operationId,
          deviceId,
          quarantineId,
          sha256: validated.payloadHash,
          storageStatus: 'quarantined',
          timeTrackingStatus: 'not_confirmed',
          receivedAt: new Date(),
          auditIds: [receivedAudit.id, validatedAudit.id],
          note: 'Zentral in Quarantäne gesichert; keine Arbeitszeit wurde gebucht oder bestätigt.'
        });
      }

      await client.query('COMMIT');
      return res.status(200).json({
        ok: true,
        storage: 'quarantine',
        timeTrackingStatus: 'not_confirmed',
        normalBookingsCreated: false,
        manualExportRequired: false,
        receipts
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (isQuarantineAuditFailure(error)) {
        return res.status(500).json({ ok: false, error: 'Sicherheitskritischer Upload konnte nicht protokolliert werden', code: 'audit_unavailable' });
      }
      if (error.status) {
        return res.status(error.status).json({
          error: error.message,
          code: error.code,
          ...(error.extra || {}),
          manualExportRequired: error.extra?.manualExportRequired ?? false,
          ...(error.extra?.manualExportPath ? { manualExportPath: error.extra.manualExportPath } : {})
        });
      }
      next(error);
    } finally {
      client.release();
    }
  });

  router.get('/quarantine', authedRead, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const scope = await quarantineScopeFor(req);
      const { records } = await loadScopedQuarantineRecords(client, req, scope);
      return res.json({
        ok: true,
        records,
        timeTrackingStatus: 'not_confirmed',
        normalBookingsCreated: false,
        scope: { full: scope.full, siteIds: scope.full ? null : scope.siteIds }
      });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message, code: error.code });
      next(error);
    } finally {
      client.release();
    }
  });

  router.get('/quarantine/:id', authedRead, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const scope = await quarantineScopeFor(req);
      const id = safeText(req.params.id, 100);
      const { records } = await loadScopedQuarantineRecords(client, req, scope);
      const record = records.find((row) => row.id === id);
      if (!record) return res.status(404).json({ error: 'Quarantänedatensatz nicht gefunden oder nicht berechtigt', code: 'not_found' });
      return res.json({ ok: true, record, timeTrackingStatus: 'not_confirmed', normalBookingsCreated: false });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message, code: error.code });
      next(error);
    } finally {
      client.release();
    }
  });

  router.post('/quarantine/export', authedMutation, async (req, res, next) => {
    const client = await pool.connect();
    const exportId = crypto.randomUUID();
    try {
      const scope = await quarantineScopeFor(req);
      const { records } = await loadScopedQuarantineRecords(client, req, scope);
      const metadata = {
        format: EXPORT_FORMAT,
        version: EXPORT_VERSION,
        exportId,
        recordCount: records.length,
        siteIds: [...new Set(records.map((row) => row.siteId).filter(Boolean))].sort(),
        scope: req.session.role,
        scopeSiteIds: scope.full ? null : scope.siteIds,
        createdAt: new Date().toISOString()
      };
      const envelope = encryptQuarantineExport({
        records: buildQuarantineExportRecords(records),
        password: { password: req.body?.password, confirmPassword: req.body?.confirmPassword },
        metadata
      });
      // Audit erst nach Berechtigung/Scope und vor der Antwort; schlägt das
      // Audit fehl, wird die Transaktion gerollt und keine Antwort erzeugt.
      const audit = await appendQuarantineAudit(client, {
        id: crypto.randomUUID(),
        quarantineId: null,
        actorId: req.session.user_id,
        actorRole: req.session.role,
        action: 'export',
        result: 'success',
        detail: {
          exportId,
          recordCount: records.length,
          siteIds: metadata.siteIds,
          scope: req.session.role,
          scopeSiteIds: metadata.scopeSiteIds,
          format: EXPORT_FORMAT,
          iterations: PBKDF2_ITERATIONS,
          ciphertextBytes: Buffer.from(envelope.ciphertext, 'base64').length,
          encrypted: true
        }
      });
      await client.query('COMMIT');
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.set('Pragma', 'no-cache');
      res.set('Expires', '0');
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Content-Disposition', `attachment; filename="quarantine-export-${exportId}.json"`);
      return res.json({
        ok: true,
        exportId,
        exportedAt: new Date().toISOString(),
        format: EXPORT_FORMAT,
        version: EXPORT_VERSION,
        kdf: 'PBKDF2-SHA256',
        iterations: PBKDF2_ITERATIONS,
        cipher: 'AES-256-GCM',
        recordCount: records.length,
        siteIds: metadata.siteIds,
        scope: req.session.role,
        scopeSiteIds: metadata.scopeSiteIds,
        auditId: audit.id,
        envelope
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (isQuarantineAuditFailure(error)) {
        return res.status(500).json({ ok: false, error: 'Export konnte nicht protokolliert werden', code: 'audit_unavailable' });
      }
      if (error.status) return res.status(error.status).json({ error: error.message, code: error.code });
      next(error);
    } finally {
      client.release();
    }
  });

  router.post('/quarantine/:id/decision', authedMutation, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const actorRole = req.session.role;
      if (!['management', 'admin', 'dispatcher', 'site_lead'].includes(actorRole)) {
        return res.status(403).json({ error: 'Keine Berechtigung für Quarantäneentscheidungen', code: 'quarantine_decision_forbidden' });
      }
      const id = safeText(req.params.id, 100);
      const action = safeText(req.body?.action, 30);
      const reason = safeText(req.body?.reason, 2000);
      if (!['start_review', 'approve', 'reject', 'complete', 'fail'].includes(action)) {
        return res.status(400).json({ error: 'Ungültige Entscheidung', code: 'invalid_decision_action' });
      }
      if (reason.length < 10) {
        return res.status(400).json({ error: 'Begründung ist erforderlich (mindestens 10 Zeichen)', code: 'reason_required' });
      }
      const scope = await quarantineScopeFor(req);
      await client.query('BEGIN');
      const rowResult = await client.query(
        `SELECT q.*, d.site_id AS device_site_id
           FROM time_tracking_quarantine_records q
           JOIN time_tracking_devices d ON d.id = q.device_id
          WHERE q.id = $1
          FOR UPDATE`,
        [id]
      );
      if (!rowResult.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Quarantänedatensatz nicht gefunden', code: 'not_found' });
      }
      const row = rowResult.rows[0];
      if (!scope.full && !scope.siteIds.includes(row.site_id)) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Datensatz liegt außerhalb des Objektbereichs', code: 'out_of_scope' });
      }
      const nextStatus = QUARANTINE_TRANSITIONS[row.quarantine_status]?.[action];
      if (!nextStatus) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'Zustandsübergang nicht erlaubt',
          code: 'invalid_transition',
          currentStatus: row.quarantine_status,
          action
        });
      }
      const updated = await client.query(
        `UPDATE time_tracking_quarantine_records
            SET quarantine_status = $2,
                reviewed_by = $3,
                reviewed_at = now(),
                reviewed_role = $4,
                review_note = $5,
                decision_action = $6,
                decision_result = $7,
                decided_at = now()
          WHERE id = $1
          RETURNING id,operation_id,device_id,site_id,quarantine_status,decision_action,decision_result,reviewed_by,reviewed_at,review_note`,
        [id, nextStatus, req.session.user_id, actorRole, reason, action, DECISION_RESULT[action]]
      );
      const audit = await appendQuarantineAudit(client, {
        id: crypto.randomUUID(),
        quarantineId: id,
        actorId: req.session.user_id,
        actorRole,
        action: DECISION_AUDIT_ACTION[action],
        result: DECISION_RESULT[action],
        detail: {
          recordId: id,
          operationId: row.operation_id,
          deviceId: row.device_id,
          siteId: row.site_id,
          sequenceNo: Number(row.sequence_no),
          previousStatus: row.quarantine_status,
          nextStatus,
          action,
          result: DECISION_RESULT[action],
          reason,
          source: 'api'
        }
      });
      await client.query('COMMIT');
      // Kein Insert in time_tracking_events/time_tracking_sync_receipts:
      // Freigabe heisst nur "fuer manuelle Weiterbearbeitung freigegeben".
      return res.json({
        ok: true,
        id,
        quarantineStatus: nextStatus,
        timeTrackingStatus: 'not_confirmed',
        normalBookingCreated: false,
        manualProcessingRequired: nextStatus === 'approved_for_manual_processing',
        decision: {
          action,
          result: DECISION_RESULT[action],
          reason,
          by: req.session.user_id,
          role: actorRole,
          at: updated.rows[0].reviewed_at,
          auditId: audit.id
        }
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (isQuarantineAuditFailure(error)) {
        return res.status(500).json({ ok: false, error: 'Entscheidung konnte nicht protokolliert werden', code: 'audit_unavailable' });
      }
      if (error.status) return res.status(error.status).json({ error: error.message, code: error.code });
      next(error);
    } finally {
      client.release();
    }
  });

  return router;
}

module.exports = {
  createTimeTrackingRouter,
  canonicalStringify,
  fingerprint,
  isValidTransition,
  determineTerminalNextAction,
  validateRequestedAction,
  earlyCheckoutMinutes,
  isDuplicateTap,
  shiftContainsTime,
  shiftDateForEvent,
  resolveShiftForTime,
  summarizeEvents,
  timeRangeMinutes,
  zonedParts,
  zonedTimeParts,
  parseLocalDateTimeToUtc,
  lockEmployee,
  verifyDeviceToken,
  encryptSecret,
  decryptSecret
};
