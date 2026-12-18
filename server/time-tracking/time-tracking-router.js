'use strict';

const crypto = require('crypto');
const express = require('express');
const PDFDocument = require('pdfkit');
const { readState, scopeFor } = require('../state');

const ACCEPTED_EVENTS = new Set(['check_in', 'break_start', 'break_end', 'check_out']);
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

function isValidTransition(currentState, eventType) {
  if (!currentState) return eventType === 'check_in';
  if (currentState === 'checked_in') return eventType === 'break_start' || eventType === 'check_out';
  if (currentState === 'on_break') return eventType === 'break_end' || eventType === 'check_out';
  return false;
}

function determineTerminalNextAction(currentState) {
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
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function encryptSecret(secret, settingsSecret) {
  const key = crypto.createHash('sha256').update(String(settingsSecret || '')).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()]);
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

function publicDevice(row) {
  if (!row) return row;
  const { registration_secret_enc, ...device } = row;
  return device;
}

function timeToMinute(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(String(value || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function shiftContainsTime(shift, client) {
  const shiftStart = timeToMinute(shift.start_time ?? shift.start);
  const shiftEnd = timeToMinute(shift.end_time ?? shift.end);
  if (shiftStart === null || shiftEnd === null) return false;
  // Database rows deliver a Date for the date column; state rows use YYYY-MM-DD.
  const shiftDay = shift.date instanceof Date
    ? shift.date.toISOString().slice(0, 10)
    : String(shift.date || '').slice(0, 10);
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
    `SELECT event_type, state_after, COALESCE(effective_time, server_time) AS effective_time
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
    'SELECT id, registration_secret_enc FROM time_tracking_devices WHERE id=$1',
    [deviceId]
  );
  if (!rows.length) return false;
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

      const devices = await pool.query(devicesSql, scope.full ? [] : [scope.siteIds || []]);
      const tags = await pool.query(tagsSql, scope.full ? [] : [scope.siteIds || [], scope.employeeIds || []]);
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

  router.get('/devices', authedRead, async (req, res, next) => {
    try {
      if (req.session.role === 'employee') return res.status(403).json({ error: 'Keine Geräteverwaltung für Mitarbeiter' });
      const full = await readState(pool);
      const scope = scopedSiteAndEmployeeIds(full, req.session);
      const { rows } = scope.full
        ? await pool.query(`SELECT d.*,
             CASE WHEN d.last_seen_at >= now()-interval '5 minutes' THEN 'online' ELSE 'offline' END AS connection_status,
             (SELECT max(e.server_time) FROM time_tracking_events e WHERE e.device_id=d.id) AS last_activity_at,
             (SELECT max(r.received_at) FROM time_tracking_sync_receipts r WHERE r.device_id=d.id) AS last_sync_at
             FROM time_tracking_devices d
             ORDER BY d.name`)
        : await pool.query(`SELECT d.*,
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

  router.post('/devices', authedMutation, async (req, res, next) => {
    try {
      if (!['management', 'admin'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Geräteverwaltungsberechtigung' });
      const id = safeText(req.body?.id || crypto.randomUUID(), 100);
      const name = safeText(req.body?.name, 200);
      const siteId = safeText(req.body?.siteId, 100);
      const status = ['active', 'suspended', 'disabled'].includes(req.body?.status) ? req.body.status : 'active';
      if (!name || !siteId) return res.status(400).json({ error: 'Name und Objekt sind erforderlich' });
      const site = await pool.query('SELECT id FROM sites WHERE id=$1', [siteId]);
      if (!site.rows.length) return res.status(404).json({ error: 'Objekt nicht gefunden' });
      const secret = crypto.randomBytes(32).toString('base64url');
      const encrypted = encryptSecret(secret, settingsSecret);
      await pool.query(
        `INSERT INTO time_tracking_devices
           (id,name,site_id,status,registration_secret_enc,app_version,activation_status,activated_at,activated_by,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,'active',now(),$7,now(),now())
         ON CONFLICT (id) DO UPDATE
           SET name=EXCLUDED.name,site_id=EXCLUDED.site_id,status=EXCLUDED.status,
               registration_secret_enc=EXCLUDED.registration_secret_enc,
               app_version=EXCLUDED.app_version,activation_status='active',
               activated_at=now(),activated_by=EXCLUDED.activated_by,updated_at=now()`,
        [id, name, siteId, status, encrypted, safeText(req.body?.appVersion, 100), req.session.user_id]
      );
      await pool.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, 'time_tracking_device_registered', { deviceId: id, siteId, status }]
      );
      await pool.query(
        `INSERT INTO time_tracking_device_events
           (id,device_id,actor_id,action,detail,created_at)
         VALUES ($1,$2,$3,'activate',$4::jsonb,now())`,
        [crypto.randomUUID(), id, req.session.user_id,
         JSON.stringify({ siteId, status, activationStatus: 'active', initialActivation: true })]
      );
      res.status(201).json({ device: { id, name, siteId, status }, registrationToken: secret });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/devices/:id', authedMutation, async (req, res, next) => {
    try {
      if (!['management', 'admin'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Geräteverwaltungsberechtigung' });
      const id = safeText(req.params.id, 100);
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
    try {
      if (!['management', 'admin'].includes(req.session.role)) {
        return res.status(403).json({ error: 'Keine Geräteverwaltungsberechtigung' });
      }
      const id = safeText(req.params.id, 100);
      const action = safeText(req.body?.action, 50);
      const existing = await pool.query('SELECT * FROM time_tracking_devices WHERE id=$1', [id]);
      if (!existing.rows.length) return res.status(404).json({ error: 'Gerät nicht gefunden' });
      const before = existing.rows[0];
      let afterStatus = before.status;
      let activationStatus = before.activation_status;
      let detail = {};
      if (action === 'activate') {
        afterStatus = 'active';
        activationStatus = 'active';
        detail = { status: afterStatus, activationStatus };
      } else if (action === 'suspend') {
        afterStatus = 'suspended';
        detail = { status: afterStatus, activationStatus };
      } else if (action === 'disable') {
        afterStatus = 'disabled';
        activationStatus = 'revoked';
        detail = { status: afterStatus, activationStatus };
      } else if (action === 'reassign') {
        const siteId = safeText(req.body?.siteId, 100);
        const site = await pool.query('SELECT id FROM sites WHERE id=$1', [siteId]);
        if (!siteId || !site.rows.length) return res.status(404).json({ error: 'Objekt nicht gefunden' });
        await pool.query(
          `UPDATE time_tracking_devices
              SET site_id=$2,updated_at=now()
            WHERE id=$1`,
          [id, siteId]
        );
        detail = { fromSiteId: before.site_id, toSiteId: siteId };
      } else {
        return res.status(400).json({ error: 'Ungültige Geräteaktion', code: 'invalid_device_action' });
      }
      if (action !== 'reassign') {
        await pool.query(
          `UPDATE time_tracking_devices
              SET status=$2,activation_status=$3,
                  activated_at=CASE WHEN $3='active' THEN COALESCE(activated_at,now()) ELSE activated_at END,
                  updated_at=now()
            WHERE id=$1`,
          [id, afterStatus, activationStatus]
        );
      }
      const eventId = crypto.randomUUID();
      await pool.query(
        `INSERT INTO time_tracking_device_events
           (id,device_id,actor_id,action,detail,created_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,now())`,
        [eventId, id, req.session.user_id, action, JSON.stringify(detail)]
      );
      await pool.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, `time_tracking_device_${action}`, { deviceId: id, before, detail }]
      );
      res.json({ ok: true, deviceId: id, action, detail });
    } catch (error) {
      next(error);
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
      const id = safeText(req.body?.id, 200);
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
               updated_at=now()
         WHERE id=$1`,
        [id, status || null, req.body?.label === undefined ? null : safeText(req.body.label, 200),
         Object.prototype.hasOwnProperty.call(req.body || {}, 'siteId'), req.body?.siteId ? safeText(req.body.siteId, 100) : null,
         Object.prototype.hasOwnProperty.call(req.body || {}, 'employeeId'), req.body?.employeeId ? safeText(req.body.employeeId, 100) : null]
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

  async function verifyTerminalDevice(client, deviceId, deviceToken) {
    if (!deviceId || !deviceToken) {
      return { ok: false, httpStatus: 401, code: 'device_token_required', error: 'Gerätefreischaltung erforderlich' };
    }
    const valid = await verifyDeviceToken(client, deviceId, deviceToken, settingsSecret);
    if (!valid) {
      return { ok: false, httpStatus: 401, code: 'invalid_device_token', error: 'Gerätetoken ungültig' };
    }
    const { rows } = await client.query(
      'SELECT * FROM time_tracking_devices WHERE id=$1',
      [deviceId]
    );
    if (!rows.length) {
      return { ok: false, httpStatus: 404, code: 'device_not_found', error: 'Gerät nicht gefunden' };
    }
    if (rows[0].status !== 'active' || rows[0].activation_status !== 'active') {
      return { ok: false, httpStatus: 403, code: 'device_suspended', error: 'Gerät ist nicht aktiviert oder gesperrt' };
    }
    return { ok: true, device: rows[0] };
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

  async function matchingShiftForNow(client, employeeId, siteId, reference = new Date(), timeZone = TIMEZONE) {
    const now = new Date();
    const local = zonedParts(reference, timeZone);
    const { rows } = local ? await client.query(
      `SELECT id,site_id,date,start_time,end_time,employee_id,label
         FROM shifts
        WHERE employee_id=$1 AND site_id=$2
        ORDER BY date,start_time`,
      [employeeId, siteId]
    ) : { rows: [] };
    const matching = local ? rows.filter(shift => shiftContainsTime(shift, local)) : [];
    return { now, local, shifts: rows, matching };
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

  router.get('/terminal/status', async (req, res, next) => {
    try {
      const deviceId = safeText(req.get('x-device-id'), 100);
      const deviceToken = safeText(req.get('x-device-token'), 200);
      const client = await pool.connect();
      try {
        const deviceResult = await verifyTerminalDevice(client, deviceId, deviceToken);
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
        res.json({
          ok: true,
          serverTime: new Date().toISOString(),
          connection: 'online',
          device: {
            id: device.id,
            name: device.name,
            status: device.status,
            activationStatus: device.activation_status,
            appVersion: device.app_version,
            lastSeenAt: new Date().toISOString()
          },
          site: {
            id: device.site_id,
            name: site.rows[0]?.data?.name || device.site_id
          },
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

  router.post('/terminal/nfc/challenge', async (req, res, next) => {
    try {
      const deviceId = safeText(req.get('x-device-id'), 100);
      const deviceToken = safeText(req.get('x-device-token'), 200);
      const tagId = safeText(req.body?.tagId, 200);
      const client = await pool.connect();
      try {
        const deviceResult = await verifyTerminalDevice(client, deviceId, deviceToken);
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

  router.post('/terminal/resolve', async (req, res, next) => {
    try {
      const deviceId = safeText(req.get('x-device-id'), 100);
      const deviceToken = safeText(req.get('x-device-token'), 200);
      const tagId = safeText(req.body?.tagId, 200);
      const client = await pool.connect();
      try {
        const deviceResult = await verifyTerminalDevice(client, deviceId, deviceToken);
        if (!deviceResult.ok) return res.status(deviceResult.httpStatus).json({ error: deviceResult.error, code: deviceResult.code });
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

  async function processTerminalEvent(client, body) {
    const operationId = safeText(body?.operationId, 100);
    if (!operationId) return { httpStatus: 400, code: 'operation_required', error: 'Operation-ID ist erforderlich' };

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

    const deviceId = safeText(body?.deviceId, 100);
    const deviceToken = safeText(body?.deviceToken, 200);
    const deviceResult = await verifyTerminalDevice(client, deviceId, deviceToken);
    if (!deviceResult.ok) return { httpStatus: deviceResult.httpStatus, code: deviceResult.code, error: deviceResult.error };
    const device = deviceResult.device;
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

    if (tag.tag_type === 'secure') {
      const challengeId = safeText(body?.challengeId, 100);
      const proof = safeText(body?.secureProof, 200);
      if (!challengeId || !proof) {
        return { httpStatus: 400, code: 'secure_challenge_required', error: 'Sicherer Tag benötigt Challenge und Proof' };
      }
      const challengeRes = await client.query(
        `SELECT * FROM time_tracking_tag_challenges
         WHERE id=$1 AND device_id=$2 AND tag_id=$3
           AND consumed_at IS NULL AND expires_at>now()
         FOR UPDATE`,
        [challengeId, deviceId, tag.id]
      );
      if (!challengeRes.rows.length) {
        return { httpStatus: 409, code: 'challenge_invalid', error: 'Challenge ist ungültig, abgelaufen oder bereits verwendet' };
      }
      const secret = decryptSecret(device.registration_secret_enc, settingsSecret);
      const expected = secret
        ? crypto.createHmac('sha256', secret).update(challengeRes.rows[0].nonce).digest('base64url')
        : '';
      if (expected.length !== proof.length ||
          !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(proof))) {
        return { httpStatus: 403, code: 'secure_proof_invalid', error: 'Sicherer Tag konnte nicht authentifiziert werden' };
      }
      await client.query(
        'UPDATE time_tracking_tag_challenges SET consumed_at=now() WHERE id=$1',
        [challengeId]
      );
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
    const action = determineTerminalNextAction(previous?.state_after || null);
    const eventType = action.nextAction;
    if (!isValidTransition(previous?.state_after || null, eventType)) {
      return { httpStatus: 409, code: 'invalid_state_transition', error: 'Zeiterfassungszustand erlaubt keinen Serverübergang', state: previous?.state_after || null };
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
      allowedActions: next.allowedActions
    };
  }

  router.post('/terminal/events/book', async (req, res, next) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const body = {
        ...req.body,
        deviceId: safeText(req.get('x-device-id'), 100),
        deviceToken: safeText(req.get('x-device-token'), 200)
      };
      const result = await processTerminalEvent(client, body);
      if (result.httpStatus >= 400) {
        await client.query('ROLLBACK');
        // Write the receipt on a fresh connection: the request transaction is
        // rolled back, but rejected operations should still be observable.
        const receiptClient = await pool.connect();
        try {
          await recordTerminalReceipt(receiptClient, body, result, body.deviceId, body.tagId, null);
        } catch (error) {
          console.error('Rejected receipt could not be stored:', error.message);
        } finally {
          receiptClient.release();
        }
      } else {
        await client.query('COMMIT');
      }
      res.status(result.httpStatus).json(result);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client.release();
    }
  });

  router.post('/terminal/sync/batch', async (req, res, next) => {
    const operations = Array.isArray(req.body?.operations) ? req.body.operations : [];
    if (!operations.length) return res.status(400).json({ error: 'Mindestens eine Operation ist erforderlich' });
    if (operations.length > 500) return res.status(413).json({ error: 'Batch enthält zu viele Operationen' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const results = [];
      for (const operation of operations) {
        const body = {
          ...operation,
          deviceId: safeText(req.get('x-device-id'), 100),
          deviceToken: safeText(req.get('x-device-token'), 200)
        };
        const result = await processTerminalEvent(client, body);
        if (result.httpStatus >= 400) {
          await recordTerminalReceipt(client, body, result, body.deviceId, body.tagId, null);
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

    const deviceToken = req.get('x-device-token') || '';
    if (!deviceToken) return { httpStatus: 401, result: { error: 'Gerätefreischaltung erforderlich', code: 'device_token_required' } };
    const valid = await verifyDeviceToken(client, deviceId, deviceToken, settingsSecret);
    if (!valid) return { httpStatus: 401, result: { error: 'Gerätetoken ungültig', code: 'invalid_device_token' } };

    const clientTime = zonedTimeParts(body?.clientTime, TIMEZONE);
    if (!clientTime) return { httpStatus: 400, result: { error: 'Ungültige Client-Zeit', code: 'invalid_client_time' } };

    const deviceRes = await client.query(
      'SELECT * FROM time_tracking_devices WHERE id=$1',
      [deviceId]
    );
    if (!deviceRes.rows.length) return { httpStatus: 404, result: { error: 'Gerät nicht gefunden', code: 'device_not_found' } };
    const device = deviceRes.rows[0];
    if (device.status !== 'active') return { httpStatus: 403, result: { error: 'Gerät ist gesperrt', code: 'device_suspended' } };

    const tagRes = await client.query(
      'SELECT * FROM time_tracking_tags WHERE id=$1',
      [tagId]
    );
    if (!tagRes.rows.length) return { httpStatus: 404, result: { error: 'Tag nicht gefunden', code: 'tag_not_found' } };
    const tag = tagRes.rows[0];
    if (tag.status !== 'active') return { httpStatus: 403, result: { error: 'Tag ist gesperrt', code: 'tag_suspended' } };
    if (tag.employee_id && tag.employee_id !== employeeId) return { httpStatus: 403, result: { error: 'Tag gehört nicht zu diesem Mitarbeiter', code: 'tag_employee_mismatch' } };
    if (tag.site_id && tag.site_id !== device.site_id) return { httpStatus: 409, result: { error: 'Tag und Gerät gehören zu verschiedenen Objekten', code: 'tag_site_mismatch' } };

    if (tag.tag_type === 'secure') {
      const challengeId = safeText(body?.challengeId, 100);
      const proof = safeText(body?.secureProof, 200);
      if (!challengeId || !proof) return { httpStatus: 400, result: { error: 'Sicherer Tag benötigt Challenge und Proof', code: 'secure_challenge_required' } };
      const challengeRes = await client.query(
        `SELECT * FROM time_tracking_tag_challenges
         WHERE id=$1 AND device_id=$2 AND tag_id=$3
           AND consumed_at IS NULL AND expires_at>now()
         FOR UPDATE`,
        [challengeId, deviceId, tagId]
      );
      if (!challengeRes.rows.length) return { httpStatus: 409, result: { error: 'Challenge ist ungültig, abgelaufen oder bereits verwendet', code: 'challenge_invalid' } };
      const secret = decryptSecret(device.registration_secret_enc, settingsSecret);
      const expected = secret
        ? crypto.createHmac('sha256', secret).update(challengeRes.rows[0].nonce).digest('base64url')
        : '';
      if (expected.length !== proof.length ||
          !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(proof))) return { httpStatus: 403, result: { error: 'Sicherer Tag konnte nicht authentifiziert werden', code: 'secure_proof_invalid' } };
      await client.query(
        'UPDATE time_tracking_tag_challenges SET consumed_at=now() WHERE id=$1',
        [challengeId]
      );
    }

    const shiftRes = await client.query(
      `SELECT id,site_id,date,start_time,end_time,employee_id,label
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
    if (!isValidTransition(previous?.state_after || null, eventType)) {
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
    req.body = { ...req.body, eventType: 'check_in' };
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await processEvent(client, req, req.body);
      if (result.httpStatus >= 400) {
        await client.query('ROLLBACK');
        await recordRejectedReceipt(pool, req.body, result);
      } else await client.query('COMMIT');
      res.status(result.httpStatus).json(result.result);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      next(error);
    } finally {
      client.release();
    }
  });
  for (const [path, eventType] of [
    ['/events/break-start', 'break_start'],
    ['/events/break-end', 'break_end'],
    ['/events/check-out', 'check_out']
  ]) {
    router.post(path, authedMutation, async (req, res, next) => {
      req.body = { ...req.body, eventType };
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await processEvent(client, req, req.body);
        if (result.httpStatus >= 400) {
          await client.query('ROLLBACK');
          await recordRejectedReceipt(pool, req.body, result);
        } else await client.query('COMMIT');
        res.status(result.httpStatus).json(result.result);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        next(error);
      } finally {
        client.release();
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
      for (const operation of operations) {
        const result = await processEvent(client, req, operation);
        if (result.httpStatus >= 400) await recordRejectedReceipt(client, operation, result);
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
      const requestedTime = zonedTimeParts(req.body?.requestedTime, TIMEZONE);
      const reason = safeText(req.body?.reason, 2000);
      if (!eventId || !requestedTime || !reason) return res.status(400).json({ error: 'Event, neue Zeit und Grund sind erforderlich' });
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
      await pool.query(
        `INSERT INTO time_tracking_event_corrections
           (id,event_id,requested_time,reason,requested_by,status,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,'pending',now(),now())`,
        [id, eventId, new Date(req.body.requestedTime).toISOString(), reason, req.session.user_id]
      );
      await pool.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, 'time_tracking_correction_requested', { correctionId: id, eventId, requestedTime: req.body.requestedTime, reason }]
      );
      res.status(201).json({ ok: true, correctionId: id, status: 'pending' });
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
      const correction = await pool.query(
        `SELECT c.*,e.employee_id,e.site_id
           FROM time_tracking_event_corrections c
           JOIN time_tracking_events e ON e.id=c.event_id
          WHERE c.id=$1`,
        [id]
      );
      if (!correction.rows.length) return res.status(404).json({ error: 'Korrektur nicht gefunden' });
      if (req.session.role === 'site_lead') {
        const full = await readState(pool);
        const scope = scopedSiteAndEmployeeIds(full, req.session);
        if (!scope.siteIds.includes(correction.rows[0].site_id)) return res.status(403).json({ error: 'Korrektur liegt außerhalb des Objektbereichs' });
      }
      if (correction.rows[0].status !== 'pending') return res.status(409).json({ error: 'Korrektur wurde bereits bearbeitet' });
      const correctionRow = correction.rows[0];
      let shiftId = null;
      if (decision === 'approved') {
        const shiftResult = await pool.query(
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
          return res.status(422).json({ error: 'Der neue Zeitpunkt liegt in mehreren Schichten; bitte die Schicht vor der Freigabe prüfen' });
        }
      }
      await pool.query(
        `UPDATE time_tracking_event_corrections
           SET status=$2,decided_by=$3,decided_at=now(),updated_at=now()
         WHERE id=$1`,
        [id, decision, req.session.user_id]
      );
      if (decision === 'approved') {
        await pool.query(
          'UPDATE time_tracking_events SET effective_time=$2,shift_id=$3 WHERE id=$1',
          [correctionRow.event_id, correctionRow.requested_time, shiftId]
        );
      }
      await pool.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, 'time_tracking_correction_decided', { correctionId: id, eventId: correction.rows[0].event_id, decision }]
      );
      res.json({ ok: true, status: decision });
    } catch (error) {
      next(error);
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
      await pool.query(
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
      await pool.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, 'time_tracking_time_account_updated', { employeeId, contractMonthlyMinutes, overtimeBalanceMinutes, leaveBalanceDays, asOfDate }]
      );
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
      const id = crypto.randomUUID();
      await pool.query(
        `INSERT INTO time_tracking_time_accounts
           (employee_id,contract_monthly_minutes,overtime_balance_minutes,leave_balance_days,as_of_date,updated_by,created_at,updated_at)
         VALUES ($1,0,0,0,NULL,$2,now(),now())
         ON CONFLICT (employee_id) DO NOTHING`,
        [employeeId, req.session.user_id]
      );
      await pool.query(
        `INSERT INTO time_tracking_time_account_entries
           (id,employee_id,period_from,period_to,planned_minutes,worked_minutes,adjustment_minutes,balance_delta_minutes,reason,created_by,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())`,
        [id, employeeId, periodFrom, periodTo, plannedMinutes, workedMinutes, adjustmentMinutes, balanceDeltaMinutes,
         safeText(req.body?.reason, 2000), req.session.user_id]
      );
      await pool.query(
        `UPDATE time_tracking_time_accounts
           SET overtime_balance_minutes=overtime_balance_minutes+$2,
               updated_by=$3,
               updated_at=now()
         WHERE employee_id=$1`,
        [employeeId, balanceDeltaMinutes, req.session.user_id]
      );
      await pool.query(
        'INSERT INTO audit_log (actor_id,action,detail) VALUES ($1,$2,$3)',
        [req.session.user_id, 'time_tracking_time_account_entry_created', { entryId: id, employeeId, periodFrom, periodTo, balanceDeltaMinutes }]
      );
      res.status(201).json({ ok: true, entryId: id, balanceDeltaMinutes });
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
      let sql = `SELECT e.*,s.name AS site_name FROM time_tracking_events e JOIN sites s ON s.id=e.site_id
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
      const escape = value => `"${String(value ?? '').replace(/"/g,'""')}"`;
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
      let sql = `SELECT e.*,s.name AS site_name FROM time_tracking_events e JOIN sites s ON s.id=e.site_id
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
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="zeiterfassung-${from}-${to}.pdf"`);
      const doc = new PDFDocument({ margin: 36, size: 'A4' });
      doc.pipe(res);
      doc.fontSize(16).text('Wachtwerk – Zeiterfassung');
      doc.moveDown(0.4);
      doc.fontSize(10).text(`Zeitraum: ${from} bis ${to}`);
      doc.moveDown();
      if (!rows.length) {
        doc.text('Keine serverbestätigten Zeiterfassungsereignisse im gewählten Zeitraum.');
      } else {
        for (const row of rows) {
          doc.fontSize(9).text(
            `${new Date(row.effective_time || row.server_time).toISOString()} · ${row.event_type} · ${row.site_name || row.site_id} · ${row.employee_id} · ${row.state_after}`,
            { width: 520 }
          );
        }
        doc.moveDown();
        doc.fontSize(11).text('Soll-/Ist-Zusammenfassung');
        for (const summary of summarizeEvents(rows, full.shifts)) {
          doc.fontSize(9).text(
            `${summary.date} · ${summary.employeeId} · Soll ${summary.plannedMinutes} Min · Ist ${summary.workedMinutes} Min · Pause ${summary.breakMinutes} Min · Saldo ${summary.balanceMinutes} Min · ${summary.status}`
          );
        }
      }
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

  return router;
}

module.exports = {
  createTimeTrackingRouter,
  canonicalStringify,
  fingerprint,
  isValidTransition,
  determineTerminalNextAction,
  shiftContainsTime,
  shiftDateForEvent,
  resolveShiftForTime,
  summarizeEvents,
  timeRangeMinutes,
  zonedParts,
  zonedTimeParts,
  lockEmployee,
  verifyDeviceToken,
  encryptSecret,
  decryptSecret
};
