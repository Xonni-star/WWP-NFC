// Fachlogik des Online-Wachbuchs: Einträge, Revisionen, Stornierungen,
// Anhänge und Berechtigungen. Alle Prüfungen sind serverseitig; der Client
// liefert nur Daten, keine Berechtigungen.
'use strict';

const crypto = require('crypto');
const { appendAudit } = require('./audit');
const { ensureAssignment, resolveAssignment } = require('./assignment');
const storage = require('./storage');
const { stableStringify } = require('./audit');

class HttpError extends Error {
  constructor(status, code, message, details = null) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function fail(status, code, message, details = null) {
  throw new HttpError(status, code, message, details);
}

const ENTRY_TYPES = new Set(['vorfall', 'hinweis', 'notiz', 'mangel', 'besuch', 'post', 'sonstiges']);
const SOURCES = new Set(['web', 'android', 'api', 'offline']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isFull(scope) { return Boolean(scope.full); }

function entryScopeAllowed(user, scope, entry) {
  if (isFull(scope)) return true;
  if (user.role === 'employee') return entry.employee_id === user.employeeId;
  const employeeIds = scope.employeeIds || [];
  // Objektleitung: Objekt- UND Mitarbeiterbereich müssen zutreffen. Ein
  // leerer Mitarbeiterbereich ist kein "alle", sondern keine Berechtigung.
  if (employeeIds.length === 0) return false;
  return (scope.siteIds || []).includes(entry.site_id)
    && employeeIds.includes(entry.employee_id);
}

function parseDate(value, field = 'occurredAt') {
  if (!value) fail(422, 'invalid_date', `${field} ist erforderlich`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) fail(422, 'invalid_date', `${field} ist kein gültiges Datum/Zeitpunkt`);
  return date;
}

function parseIsoDate(value, field = 'date') {
  if (!value) return null;
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) fail(422, 'invalid_date', `${field} ist ungültig`);
  return date;
}

function entryHash(entry) {
  return require('./audit').sha256(stableStringify({
    id: entry.id,
    entry_no: entry.entry_no,
    site_id: entry.site_id,
    employee_id: entry.employee_id,
    shift_id: entry.shift_id || null,
    category_id: entry.category_id,
    entry_type: entry.entry_type,
    title: entry.title,
    text: entry.text,
    occurred_at: new Date(entry.occurred_at).toISOString(),
    created_by: entry.created_by,
    status: entry.status,
    revision: entry.revision,
    source: entry.source,
    client_operation_id: entry.client_operation_id || null,
    assignment_source: entry.assignment_source || null,
    assignment_valid_from: entry.assignment_valid_from || null,
    assignment_valid_to: entry.assignment_valid_to || null,
    cancelled_reason: entry.cancelled_reason || null
  }));
}

function employeeName(row) {
  const first = row.first_name || '';
  const last = row.last_name || '';
  return `${first} ${last}`.trim() || row.employee_id;
}

const ENTRY_SELECT = `
  SELECT e.id, e.entry_no, e.site_id, s.data->>'name' AS site_name,
         e.employee_id,
         COALESCE(e2.data->>'first', '') || ' ' || COALESCE(e2.data->>'last', '') AS employee_name,
         e.category_id, c.name AS category_name, c.code AS category_code,
         e.entry_type, e.title, e."text", e.occurred_at, e.recorded_at,
         e.created_by, e.status, e.revision, e.supersedes_id, e.cancelled_reason,
         e.source, e.client_operation_id, e.device_id, e.tag_id,
         e.assignment_source, e.assignment_valid_from, e.assignment_valid_to,
         e.schema_version, e.integrity_hash, e.created_at, e.updated_at,
         (SELECT count(*)::int FROM wachbuch_attachments a
           WHERE a.entity_type = 'entry' AND a.entity_id = e.id) AS attachment_count
  FROM wachbuch_entries e
  JOIN sites s ON s.id = e.site_id
  JOIN employees e2 ON e2.id = e.employee_id
  JOIN wachbuch_categories c ON c.id = e.category_id`;

function serializeEntry(entry, user, scope, now = new Date()) {
  if (!entry) return null;
  // Fail-closed: ein Eintrag wird nicht aus einer vorherigen Abfrage
  // heraus ausgeliefert, nur weil er dort enthalten war. Die
  // Berechtigungsprüfung ist hier die verbindliche Zugriffskontrolle;
  // permissions.canView ist nur Anzeigehinweis für die Oberfläche.
  if (!entryScopeAllowed(user, scope, entry)) {
    fail(404, 'entry_not_found', 'Eintrag nicht gefunden');
  }
  const own = true; // durch die Prüfung oben erzwungen
  const within24h = (now.getTime() - new Date(entry.occurred_at).getTime()) <= 24 * 60 * 60 * 1000;
  const editable = Boolean(own) && entry.status !== 'cancelled';
  return {
    ...entry,
    occurred_at: new Date(entry.occurred_at).toISOString(),
    recorded_at: new Date(entry.recorded_at).toISOString(),
    created_at: new Date(entry.created_at).toISOString(),
    updated_at: new Date(entry.updated_at).toISOString(),
    assignment_valid_from: entry.assignment_valid_from ? String(entry.assignment_valid_from) : null,
    assignment_valid_to: entry.assignment_valid_to ? String(entry.assignment_valid_to) : null,
    permissions: {
      canEdit: editable && within24h,
      canCancel: editable,
      canUpload: own && entry.status !== 'cancelled',
      canView: own
    }
  };
}

async function loadEntry(pool, entryId) {
  const { rows } = await pool.query(`${ENTRY_SELECT} WHERE e.id = $1`, [entryId]);
  return rows[0] || null;
}

async function loadEntryScoped(pool, user, scope, entryId) {
  const entry = await loadEntry(pool, entryId);
  return entry && entryScopeAllowed(user, scope, entry) ? entry : null;
}

async function listEntries(pool, user, scope, query = {}) {
  const params = [];
  const where = [];
  const push = (value) => { params.push(value); return `$${params.length}`; };

  if (isFull(scope)) {
    if (query.employeeId) where.push(`e.employee_id = ${push(String(query.employeeId))}`);
  } else if (user.role === 'employee') {
    where.push(`e.employee_id = ${push(user.employeeId)}`);
    if (query.employeeId && String(query.employeeId) !== user.employeeId) {
      // Ein Mitarbeiter kann nicht auf fremde Mitarbeiter filtern.
      where.push(`e.id = NULL`);
    }
  } else {
    // Objekt- UND Mitarbeiterbereich sind beide verbindlich. Leere
    // Bereiche erzeugen ANY('{}') == false und damit eine leere
    // Ergebnismenge – es gibt keinen Rückfall auf unbegrenzten Zugriff.
    params.push(scope.siteIds || []);
    where.push(`e.site_id = ANY($${params.length}::text[])`);
    params.push(scope.employeeIds || []);
    where.push(`e.employee_id = ANY($${params.length}::text[])`);
    if (query.employeeId) {
      const employeeId = String(query.employeeId);
      if (!(scope.employeeIds || []).includes(employeeId)) {
        // Explizit außerhalb des Mitarbeiterbereichs: leere Ergebnismenge,
        // keine Daten, kein 500er-Fehler.
        where.push(`e.id = NULL`);
      } else {
        // Der explizite Filter muss zwingend auch dann greifen, wenn der
        // Mitarbeiter im Bereich liegt (sonst würde er ignoriert).
        where.push(`e.employee_id = ${push(employeeId)}`);
      }
    }
  }

  if (query.siteId) {
    const siteId = String(query.siteId);
    where.push(`e.site_id = ${push(siteId)}`);
  }
  if (query.categoryId) where.push(`e.category_id = ${push(String(query.categoryId))}`);
  if (query.status) where.push(`e.status = ${push(String(query.status))}`);
  if (query.entryType) where.push(`e.entry_type = ${push(String(query.entryType))}`);
  if (query.from) {
    const from = parseIsoDate(query.from, 'from');
    where.push(`e.occurred_at >= ${push(from.toISOString())}`);
  }
  if (query.to) {
    const to = parseIsoDate(query.to, 'to');
    const toExclusive = new Date(to.getTime() + 24 * 60 * 60 * 1000).toISOString();
    where.push(`e.occurred_at < ${push(toExclusive)}`);
  }
  if (query.q) {
    const term = `%${String(query.q).trim()}%`;
    where.push(`(e.title ILIKE ${push(term)} OR e."text" ILIKE ${push(term)} OR e.entry_no ILIKE ${push(term)})`);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200);
  const offset = Math.max(Number(query.offset) || 0, 0);
  const [{ rows: entries }, { rows: countRows }] = await Promise.all([
    pool.query(`${ENTRY_SELECT} ${whereSql} ORDER BY e.occurred_at DESC, e.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]),
    pool.query(`SELECT count(*)::int AS total FROM wachbuch_entries e ${whereSql}`, params)
  ]);
  return {
    entries: entries.map((entry) => serializeEntry(entry, user, scope)),
    total: countRows[0].total,
    limit,
    offset
  };
}

async function getEntry(pool, user, scope, entryId) {
  const entry = await loadEntryScoped(pool, user, scope, entryId);
  if (!entry) return null;
  const [{ rows: revisions }, { rows: attachments }] = await Promise.all([
    pool.query(
      `SELECT id, revision, action, reason, before, after, before_hash, after_hash, actor_id, created_at::text
       FROM wachbuch_entry_revisions WHERE entry_id = $1 ORDER BY revision DESC`,
      [entryId]
    ),
    pool.query(
      `SELECT id, entity_type, entity_id, storage_name, original_name, mime_type, size_bytes, sha256, kind, uploaded_by, created_at::text
       FROM wachbuch_attachments WHERE entity_type = 'entry' AND entity_id = $1 ORDER BY created_at DESC`,
      [entryId]
    )
  ]);
  const serialized = serializeEntry(entry, user, scope);
  return {
    entry: serialized,
    revisions: revisions.map((r) => ({
      ...r,
      before: r.before || {},
      after: r.after || {},
      created_at: new Date(r.created_at).toISOString()
    })),
    attachments: attachments.map((a) => ({
      ...a,
      created_at: new Date(a.created_at).toISOString(),
      downloadUrl: `/api/wachbuch/attachments/${a.id}/download`
    }))
  };
}

async function createEntry(pool, user, scope, body = {}) {
  const occurredAt = parseDate(body.occurredAt, 'occurredAt');
  const now = new Date();
  if (occurredAt.getTime() > now.getTime() + 5 * 60 * 1000) fail(422, 'occurred_at_future', 'Die Ereigniszeit darf nicht in der Zukunft liegen');
  if (occurredAt.getTime() < Date.UTC(2000, 0, 1)) fail(422, 'occurred_at_too_old', 'Die Ereigniszeit ist zu alt');

  const employeeId = user.role === 'employee' ? user.employeeId : String(body.employeeId || '');
  if (user.role === 'employee' && body.employeeId && body.employeeId !== user.employeeId) {
    fail(403, 'employee_forbidden', 'Mitarbeiter dürfen nur eigene Einträge erstellen');
  }
  if (!employeeId) fail(422, 'employee_required', 'Mitarbeiter ist erforderlich');
  if (!isFull(scope) && !(scope.employeeIds || []).includes(employeeId)) {
    fail(403, 'employee_not_in_scope', 'Mitarbeiter nicht im Objektberechtigungsbereich');
  }

  const site = await resolveAssignment(pool, employeeId, occurredAt, body.siteId ? String(body.siteId) : null);
  if (!site.ok) fail(422, site.code, site.reason, { sites: site.sites || [], expiredSites: site.expiredSites || [] });
  // Objektleitung: das Zielobjekt muss im Objektbereich liegen. Der
  // Mitarbeiterbereich allein reicht nicht – ein Mitarbeiter kann mehreren
  // Objekten zugeordnet sein.
  if (!isFull(scope) && user.role !== 'employee' && !(scope.siteIds || []).includes(site.siteId)) {
    fail(403, 'site_not_in_scope', 'Objekt nicht im Objektberechtigungsbereich');
  }

  let shiftId = body.shiftId ? String(body.shiftId) : null;
  if (shiftId) {
    const { rows } = await pool.query(
      `SELECT id, site_id, employee_id, data FROM shifts WHERE id = $1`,
      [shiftId]
    );
    const shift = rows[0];
    if (!shift) fail(422, 'shift_not_found', 'Schicht nicht gefunden');
    const data = shift.data || {};
    const shiftEmployee = data.employeeId || shift.employee_id;
    const shiftSite = data.siteId || shift.site_id;
    if (shiftEmployee !== employeeId || shiftSite !== site.siteId) fail(422, 'shift_not_allowed', 'Schicht gehört nicht zu Mitarbeiter/Objekt');
    const shiftDate = new Date(String(data.date || shift.date).slice(0, 10));
    const occurredDate = new Date(occurredAt.toISOString().slice(0, 10));
    const sameOrAfter = shiftDate.getTime() <= occurredDate.getTime();
    // Ein späterer Nachtragen ist erlaubt, eine frühere Zuordnung zu einer
    // anderen Schicht nicht.
    if (!sameOrAfter) fail(422, 'shift_not_allowed', 'Schicht liegt nach der Ereigniszeit');
  }

  const categoryId = String(body.categoryId || '');
  if (!categoryId) fail(422, 'category_required', 'Kategorie ist erforderlich');
  const { rows: categories } = await pool.query(
    `SELECT id, code, name FROM wachbuch_categories WHERE id = $1 AND active = true`,
    [categoryId]
  );
  if (!categories[0]) fail(422, 'category_invalid', 'Kategorie ist ungültig oder inaktiv');

  const entryType = ENTRY_TYPES.has(body.entryType) ? body.entryType : 'vorfall';
  const rawText = body.text == null ? '' : String(body.text);
  const text = rawText.trim();
  if (!text) fail(422, 'text_required', 'Freitext ist erforderlich');
  if (text.length > 20000) fail(422, 'text_too_long', 'Freitext ist zu lang (max. 20.000 Zeichen)');
  const title = String(body.title || text.split('\n')[0] || 'Eintrag').trim().slice(0, 240);
  if (!title) fail(422, 'title_required', 'Titel ist erforderlich');

  const source = SOURCES.has(body.source) ? body.source : 'web';
  const clientOperationId = body.clientOperationId ? String(body.clientOperationId).slice(0, 120) : null;
  if (clientOperationId && !UUID_RE.test(clientOperationId) && !/^[A-Za-z0-9._:-]{8,120}$/.test(clientOperationId)) {
    fail(422, 'client_operation_invalid', 'clientOperationId ist ungültig');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (clientOperationId) {
      const { rows: existing } = await client.query(
        `SELECT id FROM wachbuch_entries WHERE created_by = $1 AND client_operation_id = $2`,
        [user.id, clientOperationId]
      );
      if (existing[0]) {
        const current = await loadEntry(pool, existing[0].id);
        const payload = {
          employeeId, siteId: site.siteId, categoryId, entryType, title, text,
          occurredAt: occurredAt.toISOString(), shiftId
        };
        const existingPayload = {
          employeeId: current.employee_id, siteId: current.site_id, categoryId: current.category_id,
          entryType: current.entry_type, title: current.title, text: current.text,
          occurredAt: new Date(current.occurred_at).toISOString(), shiftId: current.shift_id
        };
        if (stableStringify(payload) !== stableStringify(existingPayload)) {
          await client.query('ROLLBACK');
          fail(409, 'operation_conflict', 'Client-Operation wurde bereits mit anderen Daten ausgeführt');
        }
        await client.query('COMMIT');
        return { entry: serializeEntry(current, user, scope), duplicate: true };
      }
    }

    const id = `wb-${crypto.randomUUID()}`;
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(occurredAt);
    const entryNo = `WB-${day.replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const assignmentSource = site.assignment.source;
    const assignmentValidFrom = site.assignment.validFrom || '1970-01-01';
    const assignmentValidTo = site.assignment.validTo || null;
    const draft = {
      id, entry_no: entryNo, site_id: site.siteId, employee_id: employeeId, shift_id: shiftId,
      category_id: categoryId, entry_type: entryType, title, text,
      occurred_at: occurredAt.toISOString(), created_by: user.id, status: 'active',
      revision: 1, source, client_operation_id: clientOperationId,
      assignment_source: assignmentSource,
      assignment_valid_from: assignmentValidFrom,
      assignment_valid_to: assignmentValidTo
    };
    const integrityHash = entryHash(draft);

    await client.query(
      `INSERT INTO wachbuch_entries
        (id, entry_no, site_id, employee_id, shift_id, category_id, entry_type, title, "text",
         occurred_at, recorded_at, created_by, status, revision, supersedes_id, cancelled_reason,
         source, client_operation_id, device_id, tag_id, assignment_source, assignment_valid_from,
         assignment_valid_to, schema_version, integrity_hash, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now(), $11,'active',1,NULL,NULL,
         $12,$13,NULL,NULL,$14,$15,$16,1,$17, now(), now())`,
      [id, entryNo, site.siteId, employeeId, shiftId, categoryId, entryType, title, text,
        occurredAt, user.id, source, clientOperationId, assignmentSource, assignmentValidFrom, assignmentValidTo,
        integrityHash]
    );

    await ensureAssignment(pool, {
      employeeId, siteId: site.siteId, source: assignmentSource,
      validFrom: assignmentValidFrom, validTo: assignmentValidTo, actorId: user.id
    });

    await appendAudit(client, user, {
      action: 'wachbuch.entry.create',
      entity_type: 'wachbuch_entry',
      entity_id: id,
      result: 'ok',
      detail: {
        entry_no: entryNo, site_id: site.siteId, employee_id: employeeId,
        category_id: categoryId, entry_type: entryType, source,
        client_operation_id: clientOperationId, assignment_source: assignmentSource
      },
      after_hash: integrityHash
    });

    await client.query('COMMIT');
    const created = await loadEntry(pool, id);
    return { entry: serializeEntry(created, user, scope), duplicate: false };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function amendEntry(pool, user, scope, entryId, body = {}) {
  const entry = await loadEntryScoped(pool, user, scope, entryId);
  if (!entry) fail(404, 'entry_not_found', 'Eintrag nicht gefunden');
  if (entry.status === 'cancelled') fail(409, 'entry_cancelled', 'Stornierte Einträge können nicht nachträg geändert werden');
  const own = user.role === 'employee' ? entry.employee_id === user.employeeId : entryScopeAllowed(user, scope, entry);
  if (!own) fail(403, 'entry_forbidden', 'Keine Berechtigung für diesen Eintrag');
  if (user.role === 'employee' && Date.now() - new Date(entry.occurred_at).getTime() > 24 * 60 * 60 * 1000) {
    fail(403, 'amend_window_expired', 'Als Mitarbeiter ist das Nachtragen nur innerhalb von 24 Stunden möglich');
  }
  const reason = String(body.reason || '').trim();
  if (reason.length < 3) fail(422, 'reason_required', 'Begründung ist erforderlich (min. 3 Zeichen)');

  const nextTitle = body.title == null ? entry.title : String(body.title).trim().slice(0, 240);
  const nextText = body.text == null ? entry.text : String(body.text).trim();
  const nextOccurredAt = body.occurredAt ? parseDate(body.occurredAt, 'occurredAt') : new Date(entry.occurred_at);
  if (!nextTitle) fail(422, 'title_required', 'Titel ist erforderlich');
  if (!nextText) fail(422, 'text_required', 'Freitext ist erforderlich');
  if (nextText.length > 20000) fail(422, 'text_too_long', 'Freitext ist zu lang');
  if (nextOccurredAt.getTime() > Date.now() + 5 * 60 * 1000) fail(422, 'occurred_at_future', 'Die Ereigniszeit darf nicht in der Zukunft liegen');

  const changed = {
    title: nextTitle !== entry.title,
    text: nextText !== entry.text,
    occurredAt: nextOccurredAt.toISOString() !== new Date(entry.occurred_at).toISOString()
  };
  if (!changed.title && !changed.text && !changed.occurredAt) fail(422, 'no_change', 'Es sind keine Änderungen enthalten');

  // Bei Zeitänderung muss die Objektzuordnung auch für den neuen Zeitpunkt gelten.
  if (changed.occurredAt) {
    const site = await resolveAssignment(pool, entry.employee_id, nextOccurredAt, entry.site_id);
    if (!site.ok) fail(422, site.code, site.reason, { sites: site.sites || [] });
  }

  const before = {
    title: entry.title, text: entry.text, occurred_at: new Date(entry.occurred_at).toISOString(),
    status: entry.status, revision: entry.revision
  };
  const after = {
    title: nextTitle, text: nextText, occurred_at: nextOccurredAt.toISOString(),
    status: 'amended', revision: entry.revision + 1
  };
  const beforeHash = entry.integrity_hash;
  const afterDraft = {
    id: entry.id, entry_no: entry.entry_no, site_id: entry.site_id, employee_id: entry.employee_id,
    shift_id: entry.shift_id || null, category_id: entry.category_id, entry_type: entry.entry_type,
    title: nextTitle, text: nextText, occurred_at: after.occurred_at, created_by: entry.created_by,
    status: 'amended', revision: after.revision, source: entry.source,
    client_operation_id: entry.client_operation_id || null,
    assignment_source: entry.assignment_source || null,
    assignment_valid_from: entry.assignment_valid_from || null,
    assignment_valid_to: entry.assignment_valid_to || null,
    cancelled_reason: entry.cancelled_reason || null
  };
  const afterHash = entryHash(afterDraft);
  const revisionId = `wbr-${crypto.randomUUID()}`;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO wachbuch_entry_revisions
        (id, entry_id, revision, action, reason, before, after, before_hash, after_hash, actor_id)
       VALUES ($1,$2,$3,'amend',$4,$5,$6,$7,$8,$9)`,
      [revisionId, entry.id, entry.revision + 1, reason, before, after, beforeHash, afterHash, user.id]
    );
    await client.query(
      `UPDATE wachbuch_entries
       SET title = $2, "text" = $3, occurred_at = $4, revision = $5, status = 'amended',
           updated_at = now(), integrity_hash = $6
       WHERE id = $1`,
      [entry.id, nextTitle, nextText, nextOccurredAt, entry.revision + 1, afterHash]
    );
    await appendAudit(client, user, {
      action: 'wachbuch.entry.amend',
      entity_type: 'wachbuch_entry',
      entity_id: entry.id,
      result: 'ok',
      reason,
      detail: { revision: after.revision, changed, entry_no: entry.entry_no },
      before_hash: beforeHash,
      after_hash: afterHash
    });
    await client.query('COMMIT');
    const updated = await loadEntry(pool, entryId);
    return { entry: serializeEntry(updated, user, scope), revision: after.revision };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function cancelEntry(pool, user, scope, entryId, body = {}) {
  const entry = await loadEntryScoped(pool, user, scope, entryId);
  if (!entry) fail(404, 'entry_not_found', 'Eintrag nicht gefunden');
  if (entry.status === 'cancelled') fail(409, 'entry_cancelled', 'Eintrag ist bereits storniert');
  const own = user.role === 'employee' ? entry.employee_id === user.employeeId : entryScopeAllowed(user, scope, entry);
  if (!own) fail(403, 'entry_forbidden', 'Keine Berechtigung für diesen Eintrag');
  if (user.role === 'employee' && Date.now() - new Date(entry.occurred_at).getTime() > 24 * 60 * 60 * 1000) {
    fail(403, 'cancel_window_expired', 'Als Mitarbeiter ist die Stornierung nur innerhalb von 24 Stunden möglich');
  }
  const reason = String(body.reason || '').trim();
  if (reason.length < 3) fail(422, 'reason_required', 'Begründung ist erforderlich (min. 3 Zeichen)');

  const before = { status: entry.status, revision: entry.revision, title: entry.title, text: entry.text };
  const after = { status: 'cancelled', revision: entry.revision + 1, cancelled_reason: reason };
  const afterDraft = {
    id: entry.id, entry_no: entry.entry_no, site_id: entry.site_id, employee_id: entry.employee_id,
    shift_id: entry.shift_id || null, category_id: entry.category_id, entry_type: entry.entry_type,
    title: entry.title, text: entry.text, occurred_at: new Date(entry.occurred_at).toISOString(),
    created_by: entry.created_by, status: 'cancelled', revision: after.revision, source: entry.source,
    client_operation_id: entry.client_operation_id || null,
    assignment_source: entry.assignment_source || null,
    assignment_valid_from: entry.assignment_valid_from || null,
    assignment_valid_to: entry.assignment_valid_to || null,
    cancelled_reason: reason
  };
  const afterHash = entryHash(afterDraft);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO wachbuch_entry_revisions
        (id, entry_id, revision, action, reason, before, after, before_hash, after_hash, actor_id)
       VALUES ($1,$2,$3,'cancel',$4,$5,$6,$7,$8,$9)`,
      [`wbr-${crypto.randomUUID()}`, entry.id, entry.revision + 1, reason, before, after, entry.integrity_hash, afterHash, user.id]
    );
    await client.query(
      `UPDATE wachbuch_entries
       SET status = 'cancelled', cancelled_reason = $2, revision = $3, updated_at = now(), integrity_hash = $4
       WHERE id = $1`,
      [entry.id, reason, entry.revision + 1, afterHash]
    );
    await appendAudit(client, user, {
      action: 'wachbuch.entry.cancel',
      entity_type: 'wachbuch_entry',
      entity_id: entry.id,
      result: 'ok',
      reason,
      detail: { revision: after.revision, entry_no: entry.entry_no },
      before_hash: entry.integrity_hash,
      after_hash: afterHash
    });
    await client.query('COMMIT');
    const updated = await loadEntry(pool, entryId);
    return { entry: serializeEntry(updated, user, scope), revision: after.revision };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function addAttachment(pool, user, scope, entryId, { buffer, originalName, mimeType, kind = 'file' }) {
  const entry = await loadEntryScoped(pool, user, scope, entryId);
  if (!entry) fail(404, 'entry_not_found', 'Eintrag nicht gefunden');
  if (entry.status === 'cancelled') fail(409, 'entry_cancelled', 'Stornierte Einträge können keine Anhänge erhalten');
  let meta;
  try {
    meta = await storage.storeAttachment({
      buffer, originalName, mimeType, kind,
      entityType: 'entry', entityId: entryId, uploadedBy: user.id
    });
  } catch (error) {
    fail(415, error.code || 'invalid_file', error.message);
  }
  const client = await pool.connect();
  let attachmentId = null;
  try {
    await client.query('BEGIN');
    attachmentId = `wba-${crypto.randomUUID()}`;
    await client.query(
      `INSERT INTO wachbuch_attachments
        (id, entity_type, entity_id, storage_name, original_name, mime_type, size_bytes, sha256, kind, uploaded_by)
       VALUES ($1,'entry',$2,$3,$4,$5,$6,$7,$8,$9)`,
      [attachmentId, entryId, meta.storageName, meta.originalName, meta.mimeType, meta.sizeBytes, meta.sha256, meta.kind, user.id]
    );
    await appendAudit(client, user, {
      action: 'wachbuch.attachment.add',
      entity_type: 'wachbuch_attachment',
      entity_id: attachmentId,
      result: 'ok',
      detail: { entry_id: entryId, storage_name: meta.storageName, sha256: meta.sha256, size_bytes: meta.sizeBytes, mime_type: meta.mimeType },
      after_hash: meta.sha256
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    await storage.removeAttachment(meta.storageName).catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  return {
    id: attachmentId,
    entity_type: 'entry',
    entity_id: entryId,
    storage_name: meta.storageName,
    original_name: meta.originalName,
    mime_type: meta.mimeType,
    size_bytes: meta.sizeBytes,
    sha256: meta.sha256,
    kind: meta.kind,
    uploaded_by: user.id,
    download_url: `/api/wachbuch/attachments/${attachmentId}/download`
  };
}

async function listAttachments(pool, user, scope, entryId) {
  const entry = await loadEntryScoped(pool, user, scope, entryId);
  if (!entry) fail(404, 'entry_not_found', 'Eintrag nicht gefunden');
  const { rows } = await pool.query(
    `SELECT id, entity_type, entity_id, storage_name, original_name, mime_type, size_bytes, sha256, kind, uploaded_by, created_at::text
     FROM wachbuch_attachments WHERE entity_type = 'entry' AND entity_id = $1 ORDER BY created_at DESC`,
    [entryId]
  );
  return rows.map((a) => ({
    ...a,
    created_at: new Date(a.created_at).toISOString(),
    download_url: `/api/wachbuch/attachments/${a.id}/download`
  }));
}

async function getAttachment(pool, user, scope, attachmentId) {
  const { rows } = await pool.query(
    `SELECT id, entity_type, entity_id, storage_name, original_name, mime_type, size_bytes, sha256, kind, uploaded_by, created_at::text
     FROM wachbuch_attachments WHERE id = $1`,
    [attachmentId]
  );
  const row = rows[0];
  if (!row) return null;
  // Das Wachbuch-Endpunkt liefert ausschließlich Anhänge von Einträgen.
  // Anhänge anderer Entity-Typen (z. B. Zeit-/Patrolobjekte) sind nicht
  // über diesen Endpunkt abrufbar, auch nicht über bekannte IDs.
  if (row.entity_type !== 'entry') return null;
  if (row.entity_type === 'entry') {
    const entry = await loadEntryScoped(pool, user, scope, row.entity_id);
    if (!entry) return null;
  }
  return {
    ...row,
    created_at: new Date(row.created_at).toISOString(),
    download_url: `/api/wachbuch/attachments/${row.id}/download`
  };
}

module.exports = {
  HttpError, fail, listEntries, getEntry, createEntry, amendEntry, cancelEntry,
  addAttachment, listAttachments, getAttachment, entryHash, serializeEntry
};