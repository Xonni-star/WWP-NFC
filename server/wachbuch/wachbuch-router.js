// HTTP-Routen für das Online-Wachbuch (Phase 2).
//
// Einbindung in server/index.js:
//   app.use('/api/wachbuch', createWachbuchRouter({
//     pool, requireSession, requireCsrf, requireSameOrigin
//   }));
//
// Jede Route prüft Rolle und Objekt-/Mitarbeiter-Scope serverseitig.
'use strict';

const express = require('express');
const { getScope, allowedSitesForEmployee, resolveAssignment, assignmentIssues, rebuildAssignments } = require('./assignment');
const {
  HttpError, listEntries, getEntry, createEntry, amendEntry, cancelEntry,
  addAttachment, listAttachments, getAttachment
} = require('./entries');
const { appendAuditSafe, verifyAudit } = require('./audit');

function createWachbuchRouter({ pool, requireSession, requireCsrf, requireSameOrigin }) {
  const router = express.Router();
  const isFull = (scope) => Boolean(scope.full);
  const authed = requireSession(true);
  const mutation = [authed, requireCsrf, requireSameOrigin];

  function user(req) {
    return {
      id: req.session.user_id,
      email: req.session.email,
      role: req.session.role,
      employeeId: req.session.employee_id,
      siteIds: req.session.site_ids || []
    };
  }

  async function scopeFor(req) {
    return getScope(pool, user(req));
  }

  function asyncRoute(handler) {
    return async (req, res, next) => {
      try { await handler(req, res, next); } catch (error) { next(error); }
    };
  }

  function notFound(req, res) {
    res.status(404).json({ error: { code: 'not_found', message: 'Pfad nicht gefunden' } });
  }

  // --- Metadaten für Formulare/Listen -------------------------------------
  router.get('/meta', authed, asyncRoute(async (req, res) => {
    const user = userReq(req);
    const scope = await getScope(pool, user);
    const employeeSiteIds = user.role === 'employee'
      ? (await allowedSitesForEmployee(pool, user.employeeId, new Date())).active.map((a) => a.siteId)
      : null;
    const [{ rows: categories }, { rows: sites }, { rows: employees }, { rows: shifts }] = await Promise.all([
      pool.query(`SELECT id, code, name, sort_order FROM wachbuch_categories WHERE active = true ORDER BY sort_order, name`),
      employeeSiteIds
        ? pool.query(`SELECT id, data->>'name' AS name FROM sites WHERE id = ANY($1) ORDER BY id`, [employeeSiteIds])
        : isFull(scope)
          ? pool.query(`SELECT id, data->>'name' AS name FROM sites ORDER BY id`)
          : pool.query(`SELECT id, data->>'name' AS name FROM sites WHERE id = ANY($1) ORDER BY id`, [scope.siteIds]),
      user.role === 'employee'
        ? pool.query(`SELECT id, data->>'first' AS first, data->>'last' AS last FROM employees WHERE id = $1`, [user.employeeId])
        : isFull(scope)
          ? pool.query(`SELECT id, data->>'first' AS first, data->>'last' AS last FROM employees ORDER BY id`)
          : pool.query(`SELECT id, data->>'first' AS first, data->>'last' AS last FROM employees WHERE id = ANY($1) ORDER BY id`, [scope.employeeIds]),
      user.role === 'employee'
        ? pool.query(`SELECT id, employee_id, site_id, data->>'date' AS date, data->>'start' AS start, data->>'end' AS end, data->>'label' AS label FROM shifts WHERE employee_id = $1 ORDER BY date DESC, start_time DESC LIMIT 500`, [user.employeeId])
        : isFull(scope)
          ? pool.query(`SELECT id, employee_id, site_id, data->>'date' AS date, data->>'start' AS start, data->>'end' AS end, data->>'label' AS label FROM shifts ORDER BY date DESC, start_time DESC LIMIT 500`)
          : pool.query(`SELECT id, employee_id, site_id, data->>'date' AS date, data->>'start' AS start, data->>'end' AS end, data->>'label' AS label FROM shifts WHERE site_id = ANY($1) AND employee_id = ANY($2) ORDER BY date DESC, start_time DESC LIMIT 500`, [scope.siteIds, scope.employeeIds])
    ]);
    res.json({ employeeId: user.employeeId, role: user.role, categories, sites, employees, shifts, scope: { full: scope.full, siteIds: scope.siteIds, employeeIds: scope.employeeIds } });
  }));

  // --- Objektzuordnung ---------------------------------------------------
  router.get('/object-assignments', authed, asyncRoute(async (req, res) => {
    const user = userReq(req);
    const scope = await getScope(pool, user);
    let employeeId = String(req.query.employeeId || '');
    if (!employeeId || employeeId === 'me') {
      if (user.role !== 'employee') {
        return res.status(422).json({ error: { code: 'employee_required', message: 'Für dieses Profil ist ein Mitarbeiter erforderlich' } });
      }
      employeeId = user.employeeId;
    }
    if (!isFull(scope) && !(scope.employeeIds || []).includes(employeeId)) {
      return res.status(403).json({ error: { code: 'employee_not_in_scope', message: 'Mitarbeiter nicht im Berechtigungsbereich' } });
    }
    const at = req.query.from ? new Date(String(req.query.from).length === 10 ? `${req.query.from}T12:00:00Z` : req.query.from) : new Date();
    const allowed = await allowedSitesForEmployee(pool, employeeId, at);
    const requested = req.query.siteId ? String(req.query.siteId) : null;
    let active = allowed.active;
    let expired = allowed.expired;
    let resolved;
    if (isFull(scope) || user.role === 'employee') {
      resolved = await resolveAssignment(pool, employeeId, at, requested);
    } else {
      // Objektleitung: nur Objekte im eigenen Bereich zurückgeben. Ein
      // angefragtes Objekt außerhalb des Bereichs wird abgelehnt, nicht
      // übergangen; ohne Objekt werden nur in-scope Aktivitäten aufgelöst.
      const scopedSites = new Set(scope.siteIds || []);
      if (requested && !scopedSites.has(requested)) {
        return res.status(403).json({ error: { code: 'site_not_in_scope', message: 'Objekt nicht im Berechtigungsbereich' } });
      }
      active = allowed.active.filter((a) => scopedSites.has(a.siteId));
      expired = allowed.expired.filter((a) => scopedSites.has(a.siteId));
      if (requested) {
        const chosen = active.find((a) => a.siteId === requested);
        if (!chosen) {
          return res.status(403).json({ error: { code: 'site_not_in_scope', message: 'Objekt nicht im Berechtigungsbereich' } });
        }
        resolved = { ok: true, employeeId, siteId: chosen.siteId, assignment: chosen, multiple: active.length > 1 };
      } else if (active.length === 1) {
        resolved = { ok: true, employeeId, siteId: active[0].siteId, assignment: active[0], multiple: false };
      } else if (active.length > 1) {
        resolved = { ok: false, code: 'multiple_sites', employeeId, sites: active, reason: 'Mehrere Objektzuweisungen möglich – Objekt auswählen' };
      } else {
        resolved = { ok: false, code: 'no_assignment', employeeId, sites: [], reason: 'Kein Objekt im Berechtigungsbereich' };
      }
    }
    const employee = (await pool.query('SELECT data FROM employees WHERE id=$1', [employeeId])).rows[0]?.data || {};
    const scopedEmpty = active.length === 0 && expired.length === 0;
    res.json({
      employeeId,
      employeeName: `${employee.first || ''} ${employee.last || ''}`.trim() || employeeId,
      at: at.toISOString(),
      active,
      expired,
      missing: scopedEmpty,
      reason: scopedEmpty ? 'Kein Objekt im Berechtigungsbereich' : allowed.reason,
      multiple: active.length > 1,
      resolved: resolved.ok ? { siteId: resolved.siteId, assignment: resolved.assignment, multiple: resolved.multiple } : resolved
    });
  }));

  router.get('/object-assignment-issues', authed, asyncRoute(async (req, res) => {
    const user = userReq(req);
    const scope = await getScope(pool, user);
    let issues = await assignmentIssues(pool, scope, new Date());
    if (!isFull(scope) && user.role !== 'employee') {
      const employeeIds = new Set(scope.employeeIds || []);
      const siteIds = new Set(scope.siteIds || []);
      issues = issues
        .filter((i) => employeeIds.has(i.employeeId))
        .map((i) => ({
          ...i,
          sites: (i.sites || []).filter((s) => siteIds.has(s.siteId)),
          expiredSites: (i.expiredSites || []).filter((s) => siteIds.has(s.siteId))
        }))
        .filter((i) => i.sites.length > 0 || i.expiredSites.length > 0);
    }
    res.json({ at: new Date().toISOString(), count: issues.length, issues });
  }));

  router.post('/admin/object-assignments/sync', mutation, asyncRoute(async (req, res) => {
    const user = userReq(req);
    if (!['management', 'admin'].includes(user.role)) {
      return res.status(403).json({ error: { code: 'forbidden', message: 'Nur Führung/Administration dürfen die Zuweisungen neu aufbauen' } });
    }
    const result = await rebuildAssignments(pool, user.id, { days: 365 });
    await appendAuditSafe(pool, user, {
      action: 'wachbuch.assignments.sync',
      entity_type: 'wachbuch_object_assignments',
      entity_id: 'rebuild',
      result: 'ok',
      detail: result
    });
    res.json({ ok: true, result });
  }));

  // --- Einträge ----------------------------------------------------------
  router.get('/entries', authed, asyncRoute(async (req, res) => {
    const user = userReq(req);
    const scope = await getScope(pool, user);
    const result = await listEntries(pool, user, scope, req.query);
    res.json(result);
  }));

  router.post('/entries', mutation, asyncRoute(async (req, res) => {
    const user = userReq(req);
    const scope = await getScope(pool, user);
    const result = await createEntry(pool, user, scope, req.body || {});
    res.status(result.duplicate ? 200 : 201).json(result);
  }));

  router.get('/entries/:id', authed, asyncRoute(async (req, res) => {
    const user = userReq(req);
    const scope = await getScope(pool, user);
    const result = await getEntry(pool, user, scope, req.params.id);
    if (!result) return res.status(404).json({ error: { code: 'entry_not_found', message: 'Eintrag nicht gefunden' } });
    res.json(result);
  }));

  router.post('/entries/:id/amend', mutation, asyncRoute(async (req, res) => {
    const user = userReq(req);
    const scope = await getScope(pool, user);
    const result = await amendEntry(pool, user, scope, req.params.id, req.body || {});
    res.json(result);
  }));

  router.post('/entries/:id/cancel', mutation, asyncRoute(async (req, res) => {
    const user = userReq(req);
    const scope = await getScope(pool, user);
    const result = await cancelEntry(pool, user, scope, req.params.id, req.body || {});
    res.json(result);
  }));

  router.get('/entries/:id/attachments', authed, asyncRoute(async (req, res) => {
    const user = userReq(req);
    const scope = await getScope(pool, user);
    const attachments = await listAttachments(pool, user, scope, req.params.id);
    res.json({ attachments });
  }));

  router.post('/entries/:id/attachments', mutation,
    express.raw({ type: () => true, limit: '20mb' }),
    asyncRoute(async (req, res) => {
      const user = userReq(req);
      const scope = await getScope(pool, user);
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: { code: 'file_required', message: 'Datei fehlt' } });
      }
      const attachment = await addAttachment(pool, user, scope, req.params.id, {
        buffer: req.body,
        originalName: req.headers['x-file-name'] || 'datei',
        mimeType: req.headers['content-type'] || 'application/octet-stream',
        kind: req.headers['x-file-kind'] || 'file'
      });
      res.status(201).json({ attachment });
    }));

  router.get('/attachments/:id/download', authed, asyncRoute(async (req, res) => {
    const user = userReq(req);
    const scope = await getScope(pool, user);
    const attachment = await getAttachment(pool, user, scope, req.params.id);
    if (!attachment) {
      return res.status(404).json({ error: { code: 'attachment_not_found', message: 'Anhang nicht gefunden' } });
    }
    const storage = require('./storage');
    try {
      // sendAttachment prueft die Datei gegen die gespeicherte SHA-256-Pruefsumme.
      await storage.sendAttachment(res, attachment);
    } catch (error) {
      if (error.code === 'attachment_integrity') {
        await appendAuditSafe(pool, { user, action: 'attachment_integrity_failed', entity_type: 'attachment', entity_id: attachment.id, result: 'error', detail: { sha256: attachment.sha256 } });
        return res.status(500).json({ error: { code: 'attachment_integrity', message: 'Anhang beschädigt – Prüfsumme stimmt nicht' } });
      }
      throw error;
    }
  }));

  // --- Audit -------------------------------------------------------------
  router.get('/audit', authed, asyncRoute(async (req, res) => {
    const user = userReq(req);
    if (!['management', 'admin'].includes(user.role)) {
      return res.status(403).json({ error: { code: 'forbidden', message: 'Kein Zugriff auf das Audit-Protokoll' } });
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000);
    const where = [];
    const params = [];
    if (req.query.action) { params.push(String(req.query.action)); where.push(`action = $${params.length}`); }
    if (req.query.entityType) { params.push(String(req.query.entityType)); where.push(`entity_type = $${params.length}`); }
    params.push(limit);
    const { rows } = await pool.query(
      `SELECT id, at::text, actor_id, action, entity_type, entity_id, result, reason, detail, prev_hash, hash
       FROM wachbuch_audit ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY id DESC LIMIT $${params.length}`,
      params
    );
    res.json({ entries: rows, count: rows.length });
  }));

  router.post('/audit/verify', authed, asyncRoute(async (req, res) => {
    const user = userReq(req);
    if (!['management', 'admin'].includes(user.role)) {
      return res.status(403).json({ error: { code: 'forbidden', message: 'Keine Berechtigung für die Integritätsprüfung' } });
    }
    // Ohne limit wird die vollstaendige Kette geprueft (Standard).
    const result = await verifyAudit(pool, { limit: req.body?.limit ?? req.query?.limit ?? null });
    res.json(result);
  }));

  router.use(notFound);
  router.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    }
    console.error('Wachbuch-Fehler:', err);
    return res.status(500).json({ error: { code: 'internal_error', message: 'Interner Fehler im Online-Wachbuch' } });
  });
  return router;
}

function userReq(req) {
  return {
    id: req.session.user_id,
    email: req.session.email,
    role: req.session.role,
    employeeId: req.session.employee_id,
    siteIds: req.session.site_ids || []
  };
}

module.exports = { createWachbuchRouter };