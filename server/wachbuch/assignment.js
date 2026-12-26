// Objektzuordnung für das Online-Wachbuch.
//
// Die serverseitige Auflösung liest die bestehenden Stammdaten:
// employees.sites (Grundzuweisung), employees.tempAssignments (befristet)
// und shifts (Dienst). Der Client kann ein Objekt nicht erfinden: ohne
// eindeutige Zuordnung wird ein 422 mit den erlaubten Objekten zurückgegeben.
'use strict';

const crypto = require('crypto');

const BERLIN = 'Europe/Berlin';

function berlinDate(at = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BERLIN, year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(at);
}

function berlinTime(at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: BERLIN, hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(at);
  const get = (type) => parts.find((p) => p.type === type)?.value || '00';
  return `${get('hour')}:${get('minute')}`;
}

function dateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function timeToMinutes(value) {
  const [h, m] = String(value || '00:00').split(':').map((n) => Number(n) || 0);
  return (h || 0) * 60 + (m || 0);
}

function shiftContains(shift, at) {
  const date = berlinDate(at);
  const time = berlinTime(at);
  const start = timeToMinutes(shift.start);
  const end = timeToMinutes(shift.end);
  const current = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const shiftDate = dateOnly(shift.date);
  if (end > start) return shiftDate === date && current >= start && current < end;
  // Nachtschicht: ab Start am selben Tag bis Ende am Folgetag.
  if (current >= start) return shiftDate === date;
  const previous = new Date(`${date}T00:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  const ymd = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }).format(previous);
  return shiftDate === ymd && current < end;
}

function shiftInfo(row) {
  const data = row.data && typeof row.data === 'object' ? row.data : {};
  return {
    id: row.id,
    siteId: data.siteId || row.site_id,
    employeeId: data.employeeId || row.employee_id,
    date: dateOnly(data.date || row.date),
    start: data.start || String(row.start_time || '00:00').slice(0, 5),
    end: data.end || String(row.end_time || '00:00').slice(0, 5),
    label: data.label || ''
  };
}

function tempAssignmentInfo(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    siteId: value.siteId || value.site_id,
    from: dateOnly(value.from || value.start),
    to: dateOnly(value.to || value.end)
  };
}

async function loadEmployee(pool, employeeId) {
  const { rows } = await pool.query('SELECT data FROM employees WHERE id = $1', [employeeId]);
  return rows[0]?.data || null;
}

// Liefert die gültigen, abgelaufenen und fehlenden Zuweisungen eines
// Mitarbeiters zu einem Zeitpunkt. Basiszuweisungen sind immer gültig;
// befristete Zuweisungen und Schichten müssen den Zeitpunkt abdecken.
async function allowedSitesForEmployee(pool, employeeId, at = new Date()) {
  const employee = await loadEmployee(pool, employeeId);
  if (!employee) {
    return { employeeId, active: [], expired: [], missing: true, reason: 'Mitarbeiter nicht gefunden' };
  }

  const bySite = new Map();
  const add = (siteId, source, validFrom, validTo, status, extra = {}) => {
    if (!siteId) return;
    const current = bySite.get(siteId);
    const precedence = { base: 1, temporary: 2, shift: 3, coverage: 4, manual: 5 };
    if (!current || precedence[source] >= precedence[current.source]) {
      bySite.set(siteId, { siteId, source, validFrom, validTo, status, ...extra });
    }
  };

  const today = berlinDate(at);
  for (const siteId of (employee.sites || [])) {
    add(siteId, 'base', '1970-01-01', null, 'active');
  }
  for (const raw of (employee.tempAssignments || [])) {
    const t = tempAssignmentInfo(raw);
    if (!t?.siteId) continue;
    const status = t.from && t.to && (today < t.from || today > t.to) ? 'expired' : 'active';
    add(t.siteId, 'temporary', t.from || '1970-01-01', t.to, status);
  }

  // Schichten: nur relevante Tage laden, aber die Vergangenheit nicht
  // unbegrenzt mitladen. Für die Auflösung genügen Tage um den Zeitpunkt.
  const start = new Date(`${today}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 2);
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 2);
  const { rows } = await pool.query(
    `SELECT id, site_id, employee_id, date, start_time, end_time, data
     FROM shifts
     WHERE employee_id = $1
       AND (date::date BETWEEN $2::date - 1 AND $3::date + 1)
     ORDER BY date, start_time`,
    [employeeId, start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)]
  );
  for (const row of rows) {
    const info = shiftInfo(row);
    if (info.employeeId !== employeeId) continue;
    if (shiftContains(info, at)) add(info.siteId, 'shift', info.date, info.date, 'active');
  }

  const active = [...bySite.values()].filter((a) => a.status === 'active');
  const expired = [...bySite.values()].filter((a) => a.status === 'expired');
  const missing = active.length === 0 && expired.length === 0;
  return {
    employeeId,
    active,
    expired,
    missing,
    reason: missing ? 'Keine Objektzuweisung für diesen Zeitpunkt' : null
  };
}

async function getScope(pool, user) {
  const fullRoles = ['management', 'admin', 'dispatcher'];
  if (fullRoles.includes(user.role)) return { full: true, siteIds: null, employeeIds: null };

  if (user.role === 'employee') {
    return { full: false, siteIds: [], employeeIds: user.employeeId ? [user.employeeId] : [] };
  }

  // site_lead: eigene/belegte Objekte und die darin zugewiesenen Mitarbeiter.
  const siteIds = [...new Set([
    ...(user.siteIds || []),
    ...((await pool.query(
      `SELECT site_id FROM coverages WHERE user_id = $1 AND from_date <= current_date AND to_date >= current_date`,
      [user.id]
    )).rows.map((r) => r.site_id))
  ])];
  if (!siteIds.length) return { full: false, siteIds: [], employeeIds: [] };

  const { rows: employees } = await pool.query('SELECT id, data FROM employees ORDER BY id');
  const employeeIds = [];
  for (const row of employees) {
    const allowed = await allowedSitesForEmployee(pool, row.id, new Date());
    if (allowed.active.some((a) => siteIds.includes(a.siteId))) employeeIds.push(row.id);
  }
  return { full: false, siteIds, employeeIds };
}

function ensureDates(validFrom, validTo) {
  return {
    validFrom: dateOnly(validFrom) || '1970-01-01',
    validTo: validTo ? dateOnly(validTo) : null
  };
}

async function ensureAssignment(pool, { employeeId, siteId, source, validFrom, validTo, actorId = null, reason = null }) {
  const { validFrom: from, validTo: to } = ensureDates(validFrom, validTo);
  const { rows: existing } = await pool.query(
    `SELECT * FROM wachbuch_object_assignments
     WHERE employee_id = $1 AND site_id = $2 AND source = $3 AND status = 'active'
       AND valid_from <= $4 AND (valid_to IS NULL OR valid_to >= $5)
     ORDER BY valid_from DESC LIMIT 1`,
    [employeeId, siteId, source, from, to]
  );
  const current = existing[0] || null;
  if (current && dateOnly(current.valid_from) === from && (current.valid_to ? dateOnly(current.valid_to) : null) === to) {
    return { assignment: current, created: false, superseded: null };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let superseded = null;
    if (current) {
      await client.query(`UPDATE wachbuch_object_assignments SET status = 'superseded' WHERE id = $1`, [current.id]);
      await client.query(
        `INSERT INTO wachbuch_assignment_changes
           (id, assignment_id, employee_id, site_id, action, reason, actor_id)
         VALUES ($1,$2,$3,$4,'superseded',$5,$6)`,
        [`wac-${crypto.randomUUID()}`, current.id, employeeId, siteId, reason || 'Durch neue Zuweisung ersetzt', actorId]
      );
      superseded = current;
    }
    const id = `wa-${crypto.randomUUID()}`;
    // Eine bereits abgelaufene Zuweisung (valid_to vor heute) wird sofort als
    // 'expired' angelegt und erscheint nicht erneut als aktiver Snapshot.
    // Der Datensatz bleibt historisch erhalten (Status expired, nicht geloescht).
    const initialStatus = to && to < berlinDate(new Date()) ? 'expired' : 'active';
    await client.query(
      `INSERT INTO wachbuch_object_assignments
        (id, employee_id, site_id, source, valid_from, valid_to, status, reason, created_by, supersedes_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, employeeId, siteId, source, from, to, initialStatus, reason, actorId, superseded?.id || null]
    );
    await client.query(
      `INSERT INTO wachbuch_assignment_changes
        (id, assignment_id, employee_id, site_id, action, reason, actor_id)
       VALUES ($1,$2,$3,$4,'created',$5,$6)`,
      [`wac-${crypto.randomUUID()}`, id, employeeId, siteId, reason, actorId]
    );
    await client.query('COMMIT');
    return { assignment: (await pool.query('SELECT * FROM wachbuch_object_assignments WHERE id=$1', [id])).rows[0], created: true, superseded };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function rebuildAssignments(pool, actorId = null, { days = 365 } = {}) {
  const today = berlinDate(new Date());
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + days);

  let expired = 0;
  const { rows: expiredRows } = await pool.query(
    `SELECT id, employee_id, site_id, source, reason FROM wachbuch_object_assignments
     WHERE status = 'active' AND valid_to IS NOT NULL AND valid_to < $1`,
    [today]
  );
  for (const row of expiredRows) {
    await pool.query(`UPDATE wachbuch_object_assignments SET status = 'expired' WHERE id = $1`, [row.id]);
    await pool.query(
      `INSERT INTO wachbuch_assignment_changes
        (id, assignment_id, employee_id, site_id, action, reason, actor_id)
       VALUES ($1,$2,$3,$4,'expired',$5,$6)`,
      [`wac-${crypto.randomUUID()}`, row.id, row.employee_id, row.site_id, 'Frist abgelaufen', actorId]
    );
    expired += 1;
  }

  const { rows: employees } = await pool.query('SELECT id FROM employees ORDER BY id');
  let created = 0;
  let reused = 0;
  for (const employee of employees) {
    const data = (await loadEmployee(pool, employee.id)) || {};
    for (const siteId of (data.sites || [])) {
      const result = await ensureAssignment(pool, {
        employeeId: employee.id, siteId, source: 'base',
        validFrom: '1970-01-01', validTo: null, actorId
      });
      result.created ? created += 1 : reused += 1;
    }
    for (const raw of (data.tempAssignments || [])) {
      const t = tempAssignmentInfo(raw);
      if (!t?.siteId) continue;
      const result = await ensureAssignment(pool, {
        employeeId: employee.id, siteId: t.siteId, source: 'temporary',
        validFrom: t.from || '1970-01-01', validTo: t.to, actorId
      });
      result.created ? created += 1 : reused += 1;
    }
  }

  const { rows: shifts } = await pool.query(
    `SELECT id, site_id, employee_id, date, start_time, end_time, data
     FROM shifts
     WHERE employee_id IS NOT NULL
       AND date::date BETWEEN $1::date - 1 AND $2::date + 1
     ORDER BY date, start_time`,
    [today, end.toISOString().slice(0, 10)]
  );
  for (const row of shifts) {
    const info = shiftInfo(row);
    if (!info.employeeId || !info.siteId) continue;
    const result = await ensureAssignment(pool, {
      employeeId: info.employeeId, siteId: info.siteId, source: 'shift',
      validFrom: info.date, validTo: info.date, actorId
    });
    result.created ? created += 1 : reused += 1;
  }

  return { today, end: end.toISOString().slice(0, 10), expired, created, reused, employees: employees.length, shifts: shifts.length };
}

async function resolveAssignment(pool, employeeId, at, requestedSiteId = null) {
  const resolved = await allowedSitesForEmployee(pool, employeeId, at);
  const active = resolved.active;
  if (!active.length) {
    return {
      ok: false,
      code: resolved.expired.length ? 'expired_assignment' : 'no_assignment',
      employeeId,
      sites: resolved.active,
      expiredSites: resolved.expired,
      reason: resolved.reason
    };
  }
  if (requestedSiteId) {
    const chosen = active.find((a) => a.siteId === requestedSiteId);
    if (!chosen) {
      return { ok: false, code: 'site_not_authorized', employeeId, sites: active, reason: 'Objekt nicht für diesen Mitarbeiter/zu diesem Zeitpunkt zugewiesen' };
    }
    return { ok: true, employeeId, siteId: chosen.siteId, assignment: chosen, multiple: active.length > 1 };
  }
  if (active.length > 1) {
    return { ok: false, code: 'multiple_sites', employeeId, sites: active, reason: 'Mehrere Objektzuweisungen möglich – Objekt auswählen' };
  }
  return { ok: true, employeeId, siteId: active[0].siteId, assignment: active[0], multiple: false };
}

async function assignmentIssues(pool, scope, at = new Date()) {
  const employeeIds = scope.full ? (await pool.query('SELECT id FROM employees ORDER BY id')).rows.map((r) => r.id)
    : scope.employeeIds || [];
  const issues = [];
  for (const employeeId of employeeIds) {
    const allowed = await allowedSitesForEmployee(pool, employeeId, at);
    if (allowed.active.length === 0) {
      issues.push({ employeeId, status: allowed.expired.length ? 'expired' : 'missing', sites: allowed.active, expiredSites: allowed.expired, reason: allowed.reason });
    } else if (allowed.active.length > 1) {
      issues.push({ employeeId, status: 'multiple', sites: allowed.active, expiredSites: allowed.expired, reason: 'Mehrere Objektzuweisungen – Objekt muss bei der Eingabe gewählt werden' });
    }
  }
  return issues;
}

module.exports = {
  berlinDate, berlinTime, dateOnly, allowedSitesForEmployee, getScope,
  ensureAssignment, rebuildAssignments, resolveAssignment, assignmentIssues
};