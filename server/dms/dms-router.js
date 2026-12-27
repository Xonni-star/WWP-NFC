// HTTP-Routen des DMS.
//
// Wird in server/index.js eingebunden wie die Zeiterfassung:
//   app.use('/api/dms', createDmsRouter({ pool, requireSession, requireCsrf, requireSameOrigin }));
//
// Jede Route prueft die Berechtigung serverseitig - das Ausblenden in der
// Oberflaeche ist nur Komfort (docs/DMS-PERMISSIONS.md).
'use strict';
const express = require('express');
const crypto = require('crypto');
const storage = require('./dms-storage');
const permissions = require('./dms-permissions');
const { scopedSiteIdsFor } = require('../state');
const { writeAudit, writeAuditSafe, withAuditTransaction, listAudit } = require('./dms-audit');

function createDmsRouter({ pool, requireSession, requireCsrf, requireSameOrigin }) {
  const router = express.Router();
  const authed = requireSession(true);
  const mutation = [authed, requireCsrf, requireSameOrigin];
  const id = (prefix) => `${prefix}-${crypto.randomUUID()}`;

  // Bereich des Benutzers: dieselbe gemeinsame Logik wie das Hauptsystem
  // (state.scopedSiteIdsFor) - eigene site_ids plus am Stichtag aktive
  // Vertretungen. Abgelaufene Vertretungen erzeugen keinen Zugriff.
  async function userScope(req) {
    const { rows: sites } = await pool.query('SELECT id FROM sites');
    const user = { id: req.session.user_id, role: req.session.role, siteIds: req.session.site_ids || [], employeeId: req.session.employee_id };
    if (['management', 'admin', 'dispatcher'].includes(user.role)) return { full: true, siteIds: sites.map((s) => s.id) };
    let coverages = [];
    if (user.role === 'site_lead') {
      const { rows } = await pool.query('SELECT data FROM coverages WHERE user_id=$1', [user.id]);
      coverages = rows.map((r) => r.data || {});
    }
    const scoped = scopedSiteIdsFor(user, coverages);
    return { full: false, siteIds: scoped.siteIds };
  }
  async function loadFolder(folderId) {
    if (!folderId) return null;
    return (await pool.query('SELECT id, name, parent_id, scope FROM dms_folders WHERE id=$1', [folderId])).rows[0] || null;
  }
  // Ordnername/Eltern pruefen: kein Zyklus, Zielordner muss existieren.
  async function folderMoveError(folderId, parentId) {
    if (!parentId) return null;
    if (parentId === folderId) return 'Ein Ordner kann nicht in sich selbst verschoben werden.';
    let cursor = parentId;
    const seen = new Set();
    while (cursor) {
      if (cursor === folderId) return 'Ein Ordner kann nicht in einen eigenen Unterordner verschoben werden.';
      if (seen.has(cursor)) break;
      seen.add(cursor);
      const row = (await pool.query('SELECT parent_id FROM dms_folders WHERE id=$1', [cursor])).rows[0];
      if (!row) return 'Übergeordneter Ordner existiert nicht';
      cursor = row.parent_id;
    }
    return null;
  }
  async function userPermissions(userId) {
    const { rows } = await pool.query('SELECT * FROM dms_permissions WHERE user_id=$1', [userId]);
    return rows;
  }
  // Fuehrt eine Transaktion auf EINER Verbindung aus (pool.query wuerde die
  // Anweisungen sonst auf verschiedene Verbindungen verteilen).
  async function withTransaction(work) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  function currentUser(req) {
    return { id: req.session.user_id, email: req.session.email, role: req.session.role,
      employeeId: req.session.employee_id, siteIds: req.session.site_ids || [] };
  }
  async function loadDocument(documentId) {
    return (await pool.query('SELECT * FROM dms_documents WHERE id=$1', [documentId])).rows[0] || null;
  }
  // Zentrale Berechtigungspruefung fuer genau dieses Dokument. Wird von JEDEM
  // Endpunkt mit Dokumentbezug verwendet (nie nur die ID vertrauen).
  async function authorize(req, res, documentId, action = 'view') {
    const user = currentUser(req);
    const document = await loadDocument(documentId);
    const scope = await userScope(req);
    const perms = await userPermissions(user.id);
    // Die Art (view/edit/approve) entscheidet mit - Lesen ist nicht Bearbeiten.
    const kind = ['edit', 'version', 'tags', 'folder'].includes(action) ? 'edit' : action === 'approve' ? 'approve' : 'view';
    const access = permissions.canAccessDocument(user, document, scope, perms, kind);
    if (!access.ok) {
      await writeAuditSafe(pool, { user, action: `${action}_denied`, documentId, result: 'denied', detail: { reason: access.reason } });
      res.status(404).json({ error: 'Dokument nicht gefunden' }); // keine Existenz verraten
      return null;
    }
    return { user, document, scope, perms };
  }

  // --- Uebersicht ---------------------------------------------------------
  router.get('/overview', authed, async (req, res, next) => {
    try {
      const user = currentUser(req);
      const scope = await userScope(req);
      const perms = await userPermissions(user.id);
      const counts = {};
      // Nur Dokumente zaehlen, die der Benutzer wirklich sehen darf
      // (sonst verraten die Zahlen fremde Bestaende).
      const allDocs = (await pool.query(
        `SELECT id, status, employee_id, site_id, vertraulichkeit FROM dms_documents WHERE deleted_at IS NULL`)).rows;
      const visibleDocs = allDocs.filter((d) => permissions.canAccessDocument(user, { ...d, deleted_at: null }, scope, perms).ok);
      for (const status of ['entwurf', 'pruefung', 'freigegeben', 'abgelehnt', 'archiviert']) {
        counts[status] = visibleDocs.filter((d) => d.status === status).length;
      }
      const categories = (await pool.query('SELECT * FROM dms_categories WHERE aktiv ORDER BY sortierung')).rows;
      const visibleIds = new Set(visibleDocs.map((d) => d.id));
      const openApprovals = (await pool.query(
        "SELECT a.id, a.document_id FROM dms_approvals a JOIN dms_documents d ON d.id=a.document_id WHERE a.status='offen' AND d.deleted_at IS NULL")).rows;
      const pendingApprovals = openApprovals.filter((a) => visibleIds.has(a.document_id)).length;
      const expiring = (await pool.query(
        "SELECT id FROM dms_documents WHERE deleted_at IS NULL AND LEAST(laeuft_ab, vertrag_bis) IS NOT NULL AND LEAST(laeuft_ab, vertrag_bis) <= current_date + interval '60 days'")).rows
        .filter((d) => visibleIds.has(d.id)).length;
      res.json({ counts, categories, pendingApprovals, expiring,
        role: user.role, canManage: permissions.canManageDocuments(user.role),
        canAdminister: permissions.canAdminister(user.role),
        permittedFiles: perms.length, scopeSites: scope.siteIds.length });
    } catch (err) { next(err); }
  });

  // --- Liste / Suche ------------------------------------------------------
  // Die Filterung nach dem erlaubten Bereich passiert in der SQL-Abfrage -
  // kein Suchergebnis kann fremde Dokumente enthalten.
  router.get('/documents', authed, async (req, res, next) => {
    try {
      const user = currentUser(req);
      const scope = await userScope(req);
      const perms = await userPermissions(user.id);
      const search = String(req.query.q || '').trim();
      const status = String(req.query.status || '').trim();
      const archived = String(req.query.archived || '') === '1';
      const category = String(req.query.category || '').trim();
      const employeeId = String(req.query.employeeId || '').trim();
      const siteId = String(req.query.siteId || '').trim();

      const params = [];
      const where = [archived ? "d.status='archiviert'" : "d.deleted_at IS NULL AND d.status<>'archiviert'"];
      if (search) {
        params.push(`%${search.toLowerCase()}%`);
        where.push(`(lower(d.titel) LIKE $${params.length} OR lower(d.beschreibung) LIKE $${params.length}
          OR EXISTS (SELECT 1 FROM dms_document_versions v WHERE v.document_id = d.id AND lower(v.original_name) LIKE $${params.length})
          OR EXISTS (SELECT 1 FROM dms_document_tags dt JOIN dms_tags t ON t.id=dt.tag_id WHERE dt.document_id=d.id AND lower(t.name) LIKE $${params.length}))`);
      }
      if (status) { params.push(status); where.push(`d.status = $${params.length}`); }
      if (category) { params.push(category); where.push(`d.category_id = $${params.length}`); }
      if (employeeId) { params.push(employeeId); where.push(`d.employee_id = $${params.length}`); }
      if (siteId) { params.push(siteId); where.push(`d.site_id = $${params.length}`); }
      const folderId = String(req.query.folderId || '').trim();
      if (folderId) {
        const folder = await loadFolder(folderId);
        if (!folder || !permissions.canSeeFolder(user, scope, folder)) return res.json({ documents: [], total: 0 });
        params.push(folderId);
        where.push(`d.folder_id = $${params.length}`);
      }
      // Objektbereich: Nicht-Volleinsicht sieht nur ihre Objekte.
      if (!scope.full && user.role !== 'employee') {
        params.push(scope.siteIds);
        where.push(`(d.site_id = ANY($${params.length}) OR d.employee_id IS NOT NULL AND ${user.role === 'site_lead' ? 'false' : 'true'})`);
      }
      if (user.role === 'employee') {
        params.push(user.employeeId || '');
        where.push(`d.employee_id = $${params.length}`);
      }

      const { rows } = await pool.query(
        `SELECT d.id, d.titel, d.beschreibung, d.status, d.vertraulichkeit, d.employee_id, d.site_id, d.customer_id,
                d.current_version, d.created_at::text, d.updated_at::text, d.gueltig_ab::text, d.laeuft_ab::text,
                c.name AS category_name,
                d.folder_id,
                f.name AS folder_name,
                (SELECT original_name FROM dms_document_versions v WHERE v.document_id=d.id ORDER BY version_no DESC LIMIT 1) AS file_name,
                (SELECT size_bytes FROM dms_document_versions v WHERE v.document_id=d.id ORDER BY version_no DESC LIMIT 1) AS size_bytes,
                (SELECT mime_type FROM dms_document_versions v WHERE v.document_id=d.id ORDER BY version_no DESC LIMIT 1) AS mime_type
         FROM dms_documents d LEFT JOIN dms_categories c ON c.id=d.category_id
         LEFT JOIN dms_folders f ON f.id=d.folder_id
         WHERE ${where.join(' AND ')} ORDER BY ${
           String(req.query.sort || '') === 'ablauf' ? 'LEAST(d.laeuft_ab, d.vertrag_bis) NULLS LAST, d.titel'
           : String(req.query.sort || '') === 'titel' ? 'd.titel'
           : 'd.updated_at DESC'} LIMIT 500`, params);

      // Zusaetzlich pro Dokument die genaue Berechtigung pruefen (Vertraulichkeit,
      // Mitarbeiter-Regeln) - die SQL-Filterung ist nur die grobe Grenze.
      const visible = rows.filter((row) => {
        const doc = { ...row, deleted_at: null };
        return permissions.canAccessDocument(user, doc, scope, perms).ok;
      });
      await writeAuditSafe(pool, { user, action: 'list', result: 'ok', detail: { search, count: visible.length } });
      res.json({ documents: visible, total: visible.length });
    } catch (err) { next(err); }
  });

  // --- Einzelnes Dokument -------------------------------------------------
  router.get('/documents/:id', authed, async (req, res, next) => {
    try {
      const auth = await authorize(req, res, req.params.id, 'view');
      if (!auth) return;
      const versions = (await pool.query(
        'SELECT id, version_no, original_name, mime_type, size_bytes, sha256, change_note, created_at::text, created_by FROM dms_document_versions WHERE document_id=$1 ORDER BY version_no DESC',
        [req.params.id])).rows;
      const tags = (await pool.query('SELECT t.name FROM dms_document_tags dt JOIN dms_tags t ON t.id=dt.tag_id WHERE dt.document_id=$1', [req.params.id])).rows.map((r) => r.name);
      const approvals = (await pool.query('SELECT id, version_no, status, decided_at::text, reason FROM dms_approvals WHERE document_id=$1 ORDER BY submitted_at DESC', [req.params.id])).rows;
      await writeAuditSafe(pool, { user: auth.user, action: 'view', documentId: req.params.id });
      res.json({ document: auth.document, versions, tags, approvals });
    } catch (err) { next(err); }
  });

  // --- Upload (neues Dokument) -------------------------------------------
  router.post('/documents', ...mutation, express.raw({ type: '*/*', limit: '60mb' }), async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (!permissions.canManageDocuments(user.role)) {
        await writeAuditSafe(pool, { user, action: 'upload_denied', result: 'denied' });
        return res.status(403).json({ error: 'Keine Berechtigung' });
      }
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const originalName = storage.safeOriginalName(req.query.name);
      const settings = (await pool.query('SELECT * FROM dms_settings WHERE id=1')).rows[0];
      if (!buffer.length) return res.status(400).json({ error: 'Keine Datei übermittelt' });
      if (buffer.length > Number(settings.max_upload_bytes)) {
        return res.status(413).json({ error: `Datei zu groß (max. ${Math.round(Number(settings.max_upload_bytes) / 1024 / 1024)} MB)` });
      }
      const type = storage.detectType(originalName, buffer);
      if (!type) {
        await writeAuditSafe(pool, { user, action: 'upload_denied', result: 'denied', detail: { name: originalName, reason: 'type' } });
        return res.status(415).json({ error: `Dateityp nicht erlaubt (${originalName.split('.').pop()}). Erlaubt: ${settings.allowed_types}` });
      }

      const title = String(req.query.titel || originalName.replace(/\.[^.]+$/, '')).slice(0, 200);
      const employeeId = req.query.employeeId || null;
      const siteId = req.query.siteId || null;
      const customerId = req.query.customerId || null;
      const categoryId = req.query.categoryId || null;
      const vertraulichkeit = ['normal', 'intern', 'vertraulich', 'streng-vertraulich'].includes(req.query.vertraulichkeit)
        ? req.query.vertraulichkeit : 'normal';

      // Akten-Berechtigung pruefen, bevor gespeichert wird.
      const scope = await userScope(req);
      const perms = await userPermissions(user.id);
      // Personalakte: canSeePersonalFile prueft Rolle und Freigabe. Fuer den
      // Upload genuegt eine Freigabe mit can_view - can_edit waere fuer das
      // Anlegen eines Dokuments nicht noetig, wird aber separat geprueft.
      if (employeeId && !permissions.canSeePersonalFile(user, employeeId, perms)) {
        return res.status(403).json({ error: 'Keine Berechtigung für diese Personalakte' });
      }
      if (employeeId && !permissions.hasPermission(perms, user.id, { employeeId, kind: 'edit' }) && user.role !== 'management') {
        return res.status(403).json({ error: 'Keine Bearbeitungs-Berechtigung für diese Personalakte' });
      }
      if (siteId && !permissions.canSeeSiteFile(user, siteId, scope)) {
        return res.status(403).json({ error: 'Keine Berechtigung für dieses Objekt' });
      }

      const documentId = id('doc');
      const versionId = id('ver');
      const storageName = storage.newStorageName();
      const sha = storage.sha256(buffer);
      storage.saveFile(buffer, storageName);
      try {
        // EINE Verbindung fuer die ganze Transaktion: pool.query koennte sonst
        // BEGIN und INSERT auf verschiedene Verbindungen verteilen - dann gilt
        // keine Transaktion, und das Dokument fehlt beim Insert der Version.
        const tx = await pool.connect();
        try {
          await tx.query('BEGIN');
          await tx.query(
            `INSERT INTO dms_documents (id, titel, beschreibung, category_id, employee_id, site_id, customer_id,
               vertraulichkeit, status, current_version, created_by, updated_by, gueltig_ab, laeuft_ab)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'entwurf',1,$9,$9,$10,$11)`,
            [documentId, title, String(req.query.beschreibung || '').slice(0, 2000), categoryId, employeeId, siteId, customerId,
              vertraulichkeit, user.id, req.query.gueltigAb || null, req.query.laeuftAb || null]);
          await tx.query(
            `INSERT INTO dms_document_versions (id, document_id, version_no, original_name, storage_name, mime_type, size_bytes, sha256, change_note, created_by)
             VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9)`,
            [versionId, documentId, originalName, storageName, type.mime, buffer.length, sha, 'Erstversion', user.id]);
          await writeAudit(tx, { user, action: 'upload', documentId, detail: { name: originalName, size: buffer.length, sha256: sha.slice(0, 12) } });
          await tx.query('COMMIT');
        } catch (error) {
          await tx.query('ROLLBACK').catch(() => {});
          storage.deleteFile(storageName); // keine verwaiste Datei
          throw error;
        } finally { tx.release(); }
      } catch (error) {
        storage.deleteFile(storageName); // keine verwaiste Datei
        throw error;
      }
      res.status(201).json({ id: documentId, version: 1, sha256: sha });
    } catch (err) { next(err); }
  });

  // --- Download / Anzeigen ----------------------------------------------
  // Dieselbe Berechtigungspruefung wie bei der Liste - auch bei direkter URL.
  async function sendVersion(req, res, { download }) {
    const auth = await authorize(req, res, req.params.id, download ? 'download' : 'view');
    if (!auth) return;
    const versionNo = req.params.version ? Number(req.params.version) : auth.document.current_version;
    const version = (await pool.query(
      'SELECT * FROM dms_document_versions WHERE document_id=$1 AND version_no=$2', [req.params.id, versionNo])).rows[0];
    if (!version) return res.status(404).json({ error: 'Version nicht gefunden' });
    let buffer;
    try {
      buffer = storage.readFile(version.storage_name, version.sha256);
    } catch (error) {
      await writeAuditSafe(pool, { user: auth.user, action: 'download_error', documentId: req.params.id, result: 'error', detail: { reason: error.message } });
      return res.status(500).json({ error: 'Datei beschädigt – Prüfsumme stimmt nicht' });
    }
    if (!buffer) return res.status(404).json({ error: 'Datei fehlt' });
    await writeAuditSafe(pool, { user: auth.user, action: download ? 'download' : 'view_file', documentId: req.params.id, detail: { version: versionNo } });
    res.setHeader('Content-Type', version.mime_type);
    res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${encodeURIComponent(version.original_name)}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  }
  router.get('/documents/:id/download', authed, (req, res, next) => sendVersion(req, res, { download: true }).catch(next));
  router.get('/documents/:id/preview', authed, (req, res, next) => sendVersion(req, res, { download: false }).catch(next));
  router.get('/documents/:id/versions/:version/download', authed, (req, res, next) => sendVersion(req, res, { download: true }).catch(next));

  // --- Bearbeiten (Metadaten) -------------------------------------------
  router.patch('/documents/:id', ...mutation, async (req, res, next) => {
    try {
      // authorize prueft Rolle, Akte, Vertraulichkeit UND can_edit-Freigabe.
      const auth = await authorize(req, res, req.params.id, 'edit');
      if (!auth) return;
      const allowed = ['titel', 'beschreibung', 'category_id', 'vertraulichkeit', 'gueltig_ab', 'laeuft_ab', 'vertrag_von', 'vertrag_bis', 'kuendigungsfrist', 'verantwortlich'];
      const sets = [];
      const params = [req.params.id];
      for (const key of allowed) {
        if (req.body?.[key] !== undefined) { params.push(req.body[key] === '' ? null : req.body[key]); sets.push(`${key} = $${params.length}`); }
      }
      if (!sets.length) return res.status(400).json({ error: 'Keine Änderungen übermittelt' });
      params.push(auth.user.id);
      await withAuditTransaction(pool, async (tx) => {
        await tx.query(`UPDATE dms_documents SET ${sets.join(', ')}, updated_at=now(), updated_by=$${params.length} WHERE id=$1`, params);
        await writeAudit(tx, { user: auth.user, action: 'edit', documentId: req.params.id, detail: { fields: sets.length } });
      });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // --- Neue Version ------------------------------------------------------
  router.post('/documents/:id/versions', ...mutation, express.raw({ type: '*/*', limit: '60mb' }), async (req, res, next) => {
    try {
      const auth = await authorize(req, res, req.params.id, 'version');
      if (!auth) return;
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const originalName = storage.safeOriginalName(req.query.name);
      if (!buffer.length) return res.status(400).json({ error: 'Keine Datei übermittelt' });
      const type = storage.detectType(originalName, buffer);
      if (!type) return res.status(415).json({ error: 'Dateityp nicht erlaubt' });

      const storageName = storage.newStorageName();
      const sha = storage.sha256(buffer);
      storage.saveFile(buffer, storageName);
      let nextNo = null;
      try {
        nextNo = await withTransaction(async (tx) => {
          // Zeilensperre: parallele Versionen erhalten eindeutige, aufsteigende
          // Nummern; eine laufende Freigabe bezieht sich auf die alte Version.
          const docRow = (await tx.query('SELECT current_version FROM dms_documents WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
          if (!docRow) { const err = new Error('Dokument nicht gefunden'); err.status = 404; throw err; }
          const versionNo = Number((await tx.query('SELECT COALESCE(MAX(version_no),0)+1 AS n FROM dms_document_versions WHERE document_id=$1', [req.params.id])).rows[0].n);
          await tx.query(
            `INSERT INTO dms_document_versions (id, document_id, version_no, original_name, storage_name, mime_type, size_bytes, sha256, change_note, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [id('ver'), req.params.id, versionNo, originalName, storageName, type.mime, buffer.length, sha, String(req.query.note || '').slice(0, 500), auth.user.id]);
          await tx.query('UPDATE dms_documents SET current_version=$2, updated_at=now(), updated_by=$3 WHERE id=$1', [req.params.id, versionNo, auth.user.id]);
          // Laufende Freigaben beziehen sich auf die vorherige Version und
          // werden als veraltet geschlossen - sie duerfen nie die neue Version freigeben.
          const stale = await tx.query(
            "UPDATE dms_approvals SET status='veraltet', decided_by=$2, decided_at=now(), reason=$3 WHERE document_id=$1 AND status='offen' RETURNING id, version_no",
            [req.params.id, auth.user.id, `Durch neue Version ${versionNo} abgelöst`]);
          for (const row of stale.rows) {
            await writeAudit(tx, { user: auth.user, action: 'approval_stale', documentId: req.params.id, detail: { approvalId: row.id, approvedVersion: row.version_no, newVersion: versionNo } });
          }
          await writeAudit(tx, { user: auth.user, action: 'new_version', documentId: req.params.id, detail: { version: versionNo } });
          return versionNo;
        });
      } catch (error) {
        storage.deleteFile(storageName);
        throw error;
      }
      res.status(201).json({ version: nextNo, sha256: sha });
    } catch (err) { next(err); }
  });

  // --- Version wieder zur aktuellen machen -------------------------------
  router.post('/documents/:id/versions/:version/restore', ...mutation, async (req, res, next) => {
    try {
      // docs/DMS-PERMISSIONS.md: Version wiederherstellen nur management/admin
      // (eine allgemeine Bearbeiten-Freigabe genuegt dafuer nicht).
      const user0 = currentUser(req);
      if (!permissions.canRestoreVersion(user0.role)) {
        await writeAuditSafe(pool, { user: user0, action: 'restore_version_denied', documentId: req.params.id, result: 'denied', detail: { reason: 'role' } });
        return res.status(403).json({ error: 'Keine Berechtigung für die Versionswiederherstellung' });
      }
      // can_edit-Freigabe entscheidet zusaetzlich (Geschaeftsfuehrung immer, Admin nur mit Freigabe).
      const auth = await authorize(req, res, req.params.id, 'edit');
      if (!auth) return;
      const version = (await pool.query('SELECT version_no FROM dms_document_versions WHERE document_id=$1 AND version_no=$2', [req.params.id, Number(req.params.version)])).rows[0];
      if (!version) return res.status(404).json({ error: 'Version nicht gefunden' });
      await withAuditTransaction(pool, async (tx) => {
        await tx.query('UPDATE dms_documents SET current_version=$2, updated_at=now(), updated_by=$3 WHERE id=$1', [req.params.id, version.version_no, auth.user.id]);
        await writeAudit(tx, { user: auth.user, action: 'restore_version', documentId: req.params.id, detail: { version: version.version_no } });
      });
      res.json({ ok: true, currentVersion: version.version_no });
    } catch (err) { next(err); }
  });

  // --- Archivieren / Loeschen / Wiederherstellen ------------------------
  router.post('/documents/:id/archive', ...mutation, async (req, res, next) => {
    try {
      const auth = await authorize(req, res, req.params.id, 'archive');
      if (!auth) return;
      if (!permissions.canArchiveOrDelete(auth.user.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
      await withAuditTransaction(pool, async (tx) => {
        await tx.query("UPDATE dms_documents SET status='archiviert', updated_at=now(), updated_by=$2 WHERE id=$1", [req.params.id, auth.user.id]);
        await writeAudit(tx, { user: auth.user, action: 'archive', documentId: req.params.id });
      });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  router.delete('/documents/:id', ...mutation, async (req, res, next) => {
    try {
      const auth = await authorize(req, res, req.params.id, 'delete');
      if (!auth) return;
      if (!permissions.canArchiveOrDelete(auth.user.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
      await withAuditTransaction(pool, async (tx) => {
        await tx.query('UPDATE dms_documents SET deleted_at=now(), deleted_by=$2 WHERE id=$1', [req.params.id, auth.user.id]);
        await writeAudit(tx, { user: auth.user, action: 'delete', documentId: req.params.id });
      });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  router.post('/documents/:id/restore', ...mutation, async (req, res, next) => {
    try {
      // Wiederherstellen: auch ein geloeschtes Dokument pruefen (deleted_at ist gesetzt,
      // deshalb hier die Pruefung auf Existenz statt auf Zugriff).
      const user = currentUser(req);
      if (!permissions.canArchiveOrDelete(user.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
      const document = await loadDocument(req.params.id);
      if (!document) return res.status(404).json({ error: 'Dokument nicht gefunden' });
      await withAuditTransaction(pool, async (tx) => {
        await tx.query('UPDATE dms_documents SET deleted_at=NULL, deleted_by=NULL, updated_at=now(), updated_by=$2 WHERE id=$1', [req.params.id, user.id]);
        await writeAudit(tx, { user, action: 'restore', documentId: req.params.id });
      });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // --- Ordner -------------------------------------------------------------
  // Ordner sind optional: Ein Dokument kann auch ohne Ordner existieren.
  // Loeschen ist nur moeglich, wenn weder Unterordner noch Dokumente darin sind.
  router.get('/folders', authed, async (req, res, next) => {
    try {
      const user = currentUser(req);
      // Mitarbeiter sehen keine Ordner (nur ausdruecklich freigegebene eigene Dokumente).
      if (user.role === 'employee') return res.json({ folders: [] });
      const scope = await userScope(req);
      const perms = await userPermissions(user.id);
      const allFolders = (await pool.query('SELECT id, name, parent_id, scope FROM dms_folders ORDER BY name')).rows;
      // Dokumente, die der Benutzer wirklich sehen darf - nur sie zaehlen.
      const docs = (await pool.query('SELECT id, folder_id, status, vertraulichkeit, employee_id, site_id FROM dms_documents WHERE deleted_at IS NULL')).rows
        .filter((d) => permissions.canAccessDocument(user, { ...d, deleted_at: null }, scope, perms).ok);
      // Sichtbar ist ein Ordner nur, wenn sein scope passt UND seine Kette bis
      // zur Wurzel sichtbar ist. Verborgene Ordner verraten weder Eltern- noch
      // Kinder-IDs und keine Zaehler.
      const visible = new Set();
      let changed = true;
      while (changed) {
        changed = false;
        for (const folder of allFolders) {
          if (visible.has(folder.id) || !permissions.canSeeFolder(user, scope, folder)) continue;
          if (!folder.parent_id || visible.has(folder.parent_id)) { visible.add(folder.id); changed = true; }
        }
      }
      const docCount = new Map();
      for (const doc of docs) {
        if (doc.folder_id && visible.has(doc.folder_id)) docCount.set(doc.folder_id, (docCount.get(doc.folder_id) || 0) + 1);
      }
      const childCount = new Map();
      for (const folder of allFolders) {
        if (visible.has(folder.id) && folder.parent_id && visible.has(folder.parent_id)) {
          childCount.set(folder.parent_id, (childCount.get(folder.parent_id) || 0) + 1);
        }
      }
      const folders = allFolders.filter((f) => visible.has(f.id)).map((f) => ({
        ...f,
        children: childCount.get(f.id) || 0,
        documents: docCount.get(f.id) || 0,
        canManage: permissions.canManageFolder(user, scope, f)
      }));
      res.json({ folders });
    } catch (err) { next(err); }
  });

  router.post('/folders', ...mutation, async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (!permissions.canManageDocuments(user.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
      const name = String(req.body?.name || '').trim().slice(0, 100);
      if (!name) return res.status(400).json({ error: 'Name fehlt' });
      const scope = await userScope(req);
      const parentId = req.body?.parentId || null;
      if (parentId) {
        const parent = await loadFolder(parentId);
        if (!parent) return res.status(400).json({ error: 'Übergeordneter Ordner existiert nicht' });
        if (!permissions.canManageFolder(user, scope, parent)) {
          return res.status(403).json({ error: 'Übergeordneter Ordner liegt außerhalb des eigenen Bereichs' });
        }
      }
      // Ordnerbereich: 'allgemein' (alle Mitarbeiterrollen) oder ein Objekt aus
      // dem eigenen Bereich. Objektleitung legt nur Ordner im eigenen Objekt an.
      let folderScopeValue = String(req.body?.scope || '').trim().slice(0, 60);
      if (!folderScopeValue) {
        if (scope.full) folderScopeValue = 'allgemein';
        else if (scope.siteIds.length === 1) folderScopeValue = scope.siteIds[0];
        else return res.status(400).json({ error: 'Bitte ein Objekt für den Ordner angeben' });
      }
      if (folderScopeValue === 'allgemein') {
        if (!scope.full) return res.status(403).json({ error: 'Nur Vollrollen dürfen allgemeine Ordner anlegen' });
      } else if (!scope.full && !scope.siteIds.includes(folderScopeValue)) {
        return res.status(403).json({ error: 'Ordnerbereich liegt außerhalb des eigenen Objektbereichs' });
      } else {
        const site = (await pool.query('SELECT 1 FROM sites WHERE id=$1', [folderScopeValue])).rows.length;
        if (!site) return res.status(400).json({ error: 'Objekt für den Ordner existiert nicht' });
      }
      const folderId = id('folder');
      await withAuditTransaction(pool, async (tx) => {
        await tx.query('INSERT INTO dms_folders (id, name, parent_id, scope, created_by) VALUES ($1,$2,$3,$4,$5)',
          [folderId, name, parentId, folderScopeValue, user.id]);
        await writeAudit(tx, { user, action: 'folder_create', detail: { folderId, name, scope: folderScopeValue } });
      });
      res.status(201).json({ id: folderId, name, scope: folderScopeValue });
    } catch (err) { next(err); }
  });

  router.patch('/folders/:id', ...mutation, async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (!permissions.canManageDocuments(user.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
      const folder = await loadFolder(req.params.id);
      if (!folder) return res.status(404).json({ error: 'Ordner nicht gefunden' });
      const scope = await userScope(req);
      if (!permissions.canManageFolder(user, scope, folder)) return res.status(403).json({ error: 'Ordner liegt außerhalb des eigenen Bereichs' });
      const hasName = req.body?.name !== undefined;
      const hasParent = req.body?.parentId !== undefined;
      if (!hasName && !hasParent) return res.status(400).json({ error: 'Keine Änderungen übermittelt' });
      const name = hasName ? String(req.body?.name || '').trim().slice(0, 100) : folder.name;
      if (!name) return res.status(400).json({ error: 'Name fehlt' });
      const parentId = hasParent ? (req.body?.parentId || null) : folder.parent_id;
      if (hasParent) {
        const moveError = await folderMoveError(folder.id, parentId);
        if (moveError) return res.status(400).json({ error: moveError });
        if (parentId) {
          const parent = await loadFolder(parentId);
          if (!parent || !permissions.canManageFolder(user, scope, parent)) {
            return res.status(403).json({ error: 'Zielordner liegt außerhalb des eigenen Bereichs' });
          }
        }
      }
      const changed = await withAuditTransaction(pool, async (tx) => {
        const result = await tx.query('UPDATE dms_folders SET name=$2, parent_id=$3 WHERE id=$1', [req.params.id, name, parentId]);
        if (!result.rowCount) return false;
        if (hasName && name !== folder.name) {
          await writeAudit(tx, { user, action: 'folder_rename', detail: { folderId: req.params.id, name } });
        }
        if (hasParent && parentId !== folder.parent_id) {
          await writeAudit(tx, { user, action: 'folder_move', detail: { folderId: req.params.id, fromParent: folder.parent_id, toParent: parentId } });
        }
        return true;
      });
      if (!changed) return res.status(404).json({ error: 'Ordner nicht gefunden' });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  router.delete('/folders/:id', ...mutation, async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (!permissions.canManageDocuments(user.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
      const folder = await loadFolder(req.params.id);
      if (!folder) return res.status(404).json({ error: 'Ordner nicht gefunden' });
      const scope = await userScope(req);
      if (!permissions.canManageFolder(user, scope, folder)) return res.status(403).json({ error: 'Ordner liegt außerhalb des eigenen Bereichs' });
      const children = (await pool.query('SELECT count(*)::int n FROM dms_folders WHERE parent_id=$1', [req.params.id])).rows[0].n;
      const documents = (await pool.query('SELECT count(*)::int n FROM dms_documents WHERE folder_id=$1', [req.params.id])).rows[0].n;
      if (children || documents) {
        return res.status(409).json({ error: `Ordner ist nicht leer (${children} Unterordner, ${documents} Dokumente).` });
      }
      const changed = await withAuditTransaction(pool, async (tx) => {
        const result = await tx.query('DELETE FROM dms_folders WHERE id=$1', [req.params.id]);
        if (!result.rowCount) return false;
        await writeAudit(tx, { user, action: 'folder_delete', detail: { folderId: req.params.id } });
        return true;
      });
      if (!changed) return res.status(404).json({ error: 'Ordner nicht gefunden' });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // Dokument einem Ordner zuweisen (oder aus dem Ordner nehmen).
  router.put('/documents/:id/folder', ...mutation, async (req, res, next) => {
    try {
      // authorize prueft Rolle, Akte, Vertraulichkeit UND can_edit-Freigabe.
      const auth = await authorize(req, res, req.params.id, 'edit');
      if (!auth) return;
      const folderId = req.body?.folderId || null;
      if (folderId) {
        const folder = await loadFolder(folderId);
        if (!folder) return res.status(400).json({ error: 'Ordner existiert nicht' });
        if (!permissions.canAssignToFolder(auth.user, auth.scope, folder)) {
          return res.status(403).json({ error: 'Ordner liegt außerhalb des eigenen Objektbereichs' });
        }
      }
      await withAuditTransaction(pool, async (tx) => {
        await tx.query('UPDATE dms_documents SET folder_id=$2, updated_at=now(), updated_by=$3 WHERE id=$1', [req.params.id, folderId, auth.user.id]);
        await writeAudit(tx, { user: auth.user, action: 'folder_assign', documentId: req.params.id, detail: { folderId } });
      });
      res.json({ ok: true, folderId });
    } catch (err) { next(err); }
  });

  // --- Schlagworte -------------------------------------------------------
  router.put('/documents/:id/tags', ...mutation, async (req, res, next) => {
    try {
      // authorize prueft Rolle, Akte, Vertraulichkeit UND can_edit-Freigabe.
      const auth = await authorize(req, res, req.params.id, 'edit');
      if (!auth) return;
      const names = [...new Set((Array.isArray(req.body?.tags) ? req.body.tags : [])
        .map((t) => String(t).trim().slice(0, 60)).filter(Boolean))].slice(0, 20);
      await withTransaction(async (tx) => {
        await tx.query('DELETE FROM dms_document_tags WHERE document_id=$1', [req.params.id]);
        for (const name of names) {
          const tagId = 'tag-' + crypto.createHash('sha256').update(name.toLowerCase()).digest('hex').slice(0, 16);
          await tx.query('INSERT INTO dms_tags (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', [tagId, name]);
          await tx.query('INSERT INTO dms_document_tags (document_id, tag_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.params.id, tagId]);
        }
        await writeAudit(tx, { user: auth.user, action: 'tags', documentId: req.params.id, detail: { count: names.length } });
      });
      res.json({ ok: true, tags: names });
    } catch (err) { next(err); }
  });

  // --- Kategorien --------------------------------------------------------
  router.get('/categories', authed, async (req, res, next) => {
    try { res.json({ categories: (await pool.query('SELECT * FROM dms_categories WHERE aktiv ORDER BY sortierung')).rows }); }
    catch (err) { next(err); }
  });

  // --- Freigabe-Workflow --------------------------------------------------
  // Ablauf: Entwurf -> zur Pruefung einreichen -> genehmigen/ablehnen.
  // Regeln (docs/DMS-PERMISSIONS.md): Der Einreicher darf seine eigene
  // Freigabe NICHT selbst entscheiden, wenn eine unabhaengige Pruefung
  // verlangt ist (Standard), und die Freigabe-Berechtigung wird separat geprueft.
  router.post('/documents/:id/submit', ...mutation, async (req, res, next) => {
    try {
      const auth = await authorize(req, res, req.params.id, 'edit');
      if (!auth) return;
      const approvalId = id('appr');
      // Zeilensperre auf dem Dokument: parallele Einreichungen koennen so
      // nicht beide eine offene Freigabe anlegen. Die Freigabe wird an die
      // konkrete Version gebunden, die gerade aktuell ist.
      const outcome = await withTransaction(async (tx) => {
        const doc = (await tx.query('SELECT id, status, current_version FROM dms_documents WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
        if (!doc) return { status: 404, error: 'Dokument nicht gefunden' };
        if (doc.status === 'archiviert') return { status: 409, error: 'Archivierte Dokumente können nicht eingereicht werden.' };
        const open = (await tx.query("SELECT id, version_no FROM dms_approvals WHERE document_id=$1 AND status='offen'", [req.params.id])).rows[0];
        if (open) return { status: 409, error: `Es läuft bereits ein Freigabevorgang (Version ${open.version_no}).` };
        await tx.query("INSERT INTO dms_approvals (id, document_id, version_no, status, submitted_by) VALUES ($1,$2,$3,'offen',$4)",
          [approvalId, req.params.id, doc.current_version, auth.user.id]);
        await tx.query("UPDATE dms_documents SET status='pruefung', updated_at=now(), updated_by=$2 WHERE id=$1", [req.params.id, auth.user.id]);
        await writeAudit(tx, { user: auth.user, action: 'submit', documentId: req.params.id, detail: { approvalId, version: doc.current_version } });
        return { status: 201 };
      });
      if (outcome.status !== 201) return res.status(outcome.status).json({ error: outcome.error });
      res.status(201).json({ ok: true, approvalId });
    } catch (err) { next(err); }
  });

  router.post('/approvals/:id/decision', ...mutation, async (req, res, next) => {
    try {
      const user = currentUser(req);
      const decision = String(req.body?.decision || '');
      const reason = String(req.body?.reason || '').trim().slice(0, 1000);
      if (!['genehmigt', 'abgelehnt'].includes(decision)) return res.status(400).json({ error: 'Ungültige Entscheidung' });
      if (decision === 'abgelehnt' && reason.length < 5) return res.status(400).json({ error: 'Bei Ablehnung ist eine Begründung nötig.' });
      const approval = (await pool.query('SELECT * FROM dms_approvals WHERE id=$1', [req.params.id])).rows[0];
      if (!approval) return res.status(404).json({ error: 'Freigabevorgang nicht gefunden' });
      if (approval.status !== 'offen') return res.status(409).json({ error: 'Der Vorgang ist bereits entschieden.' });
      // Berechtigung fuer genau dieses Dokument (inkl. Vertraulichkeit).
      const auth = await authorize(req, res, approval.document_id, 'approve');
      if (!auth) return;
      const perms = auth.perms;
      // Freigabe-Berechtigung wird SEPARAT von der Einsicht geprueft.
      const mayApprove = user.role === 'management' || permissions.hasPermission(perms, user.id,
        { employeeId: auth.document.employee_id, siteId: auth.document.site_id, kind: 'approve' });
      if (!mayApprove) {
        await writeAuditSafe(pool, { user, action: 'approve_denied', documentId: approval.document_id, result: 'denied' });
        return res.status(403).json({ error: 'Keine Freigabe-Berechtigung' });
      }
      // Unabhaengige Pruefung: nicht die eigene Einreichung - Ausnahme ist die
      // Geschaeftsfuehrung (management): sie darf eigene Dokumente selbst
      // freigeben (Eigenfreigabe) und wird dafuer ausdruecklich protokolliert.
      // Alle anderen Rollen (auch Admin/Dispo/Objektleitung mit can_approve)
      // duerfen die eigene Einreichung weiterhin nicht entscheiden.
      const isSelf = approval.submitted_by === user.id;
      const approvalKind = isSelf ? 'self' : 'foreign';
      if (isSelf && user.role !== 'management') {
        await writeAuditSafe(pool, { user, action: 'approve_denied', documentId: approval.document_id, result: 'denied', detail: { reason: 'self', version: approval.version_no, role: user.role, approvalKind } });
        return res.status(403).json({ error: 'Sie dürfen Ihren eigenen Freigabevorgang nicht entscheiden.' });
      }
      // Statuspruefung, Versionsbindung, Statusaenderung, Audit und die
      // Entscheidung selbst laufen in EINER Transaktion mit Zeilensperren:
      // eine Entscheidung gilt genau einmal und nur fuer die gepruefte Version.
      const outcome = await withTransaction(async (tx) => {
        const locked = (await tx.query('SELECT * FROM dms_approvals WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
        if (!locked) return { status: 404, error: 'Freigabevorgang nicht gefunden' };
        if (locked.status !== 'offen') return { status: 409, error: 'Der Vorgang ist bereits entschieden.' };
        const doc = (await tx.query('SELECT id, current_version, status FROM dms_documents WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [locked.document_id])).rows[0];
        if (!doc) return { status: 404, error: 'Dokument nicht gefunden' };
        if (Number(doc.current_version) !== Number(locked.version_no)) {
          // Es gibt eine neuere Version: die alte Freigabe darf nicht die
          // aktuelle Version freigeben. Antrag als veraltet abschliessen.
          await tx.query("UPDATE dms_approvals SET status='veraltet', decided_by=$2, decided_at=now(), reason=$3 WHERE id=$1",
            [locked.id, user.id, `Version ${locked.version_no} ist nicht mehr aktuell (aktuell Version ${doc.current_version})`]);
          await writeAudit(tx, { user, action: 'approval_stale', documentId: doc.id, detail: { approvalId: locked.id, approvedVersion: locked.version_no, currentVersion: doc.current_version } });
          return { status: 409, error: `Der Freigabevorgang bezieht sich auf Version ${locked.version_no}, aktuell ist Version ${doc.current_version}. Bitte neu zur Freigabe einreichen.`, conflict: true };
        }
        const decided = (await tx.query(
          'UPDATE dms_approvals SET status=$2, decided_by=$3, decided_at=now(), reason=$4, decided_role=$5, approval_kind=$6 WHERE id=$1 RETURNING decided_at::text AS decided_at',
          [locked.id, decision, user.id, reason || null, user.role, approvalKind])).rows[0];
        await tx.query('UPDATE dms_documents SET status=$2, updated_at=now(), updated_by=$3 WHERE id=$1',
          [locked.document_id, decision === 'genehmigt' ? 'freigegeben' : 'abgelehnt', user.id]);
        // Vollstaendige Protokollierung auch der Eigenfreigabe: Dokument-ID,
        // Version, freigebender Benutzer, Rolle, Zeitpunkt, Status, Art.
        await writeAudit(tx, { user, action: decision === 'genehmigt' ? 'approve' : 'reject', documentId: locked.document_id, detail: {
          reason, version: locked.version_no, documentId: locked.document_id,
          approverId: user.id, approverEmail: user.email || null, role: user.role,
          status: decision, approvalKind, decidedAt: decided?.decided_at || new Date().toISOString()
        } });
        return { status: 200 };
      });
      if (outcome.status !== 200) return res.status(outcome.status).json({ error: outcome.error, conflict: outcome.conflict || undefined });
      res.json({ ok: true, status: decision });
    } catch (err) { next(err); }
  });

  // Offene Freigaben, die der Benutzer entscheiden darf.
  router.get('/approvals', authed, async (req, res, next) => {
    try {
      const user = currentUser(req);
      const rows = (await pool.query(
        `SELECT a.id, a.document_id, a.version_no, a.status, a.submitted_at::text, a.submitted_by,
                d.titel, d.vertraulichkeit, d.employee_id, d.site_id,
                (SELECT email FROM users u WHERE u.id=a.submitted_by) AS submitted_email
         FROM dms_approvals a JOIN dms_documents d ON d.id=a.document_id
         WHERE d.deleted_at IS NULL ORDER BY a.submitted_at DESC LIMIT 200`)).rows;
      const scope = await userScope(req);
      const perms = await userPermissions(user.id);
      const visible = rows.filter((row) => permissions.canAccessDocument(user, { ...row, deleted_at: null }, scope, perms).ok)
        .map((row) => {
          // Dieselbe Pruefung wie im Entscheidungs-Endpunkt (authorize mit
          // kind='approve') - so zeigt die Oberflaeche nur an, was der Server
          // auch wirklich erlaubt. Geschaeftsfuehrung darf zusaetzlich die
          // eigene Einreichung entscheiden (Eigenfreigabe).
          const mayApproveDocument = permissions.canAccessDocument(user, { ...row, deleted_at: null }, scope, perms, 'approve').ok;
          return {
            ...row,
            isSelf: row.submitted_by === user.id,
            canDecide: row.status === 'offen' && mayApproveDocument
              && (row.submitted_by !== user.id || user.role === 'management')
          };
        });
      res.json({ approvals: visible });
    } catch (err) { next(err); }
  });

  // --- Personalakten / Objektakten ---------------------------------------
  // Je Mitarbeiter bzw. Objekt werden nur die Dokumente gezeigt, die der
  // Benutzer sehen darf (canAccessDocument je Dokument - dieselbe Pruefung
  // wie beim Einzelabruf).
  router.get('/personal-files', authed, async (req, res, next) => {
    try {
      const user = currentUser(req);
      const scope = await userScope(req);
      const perms = await userPermissions(user.id);
      // Namen und Personalnummer nur fuer Mitarbeiter, deren Akte der Benutzer
      // einsehen darf - sonst waere die Liste selbst ein Datenleck.
      const employees = (await pool.query('SELECT id, data FROM employees ORDER BY id')).rows
        .map((r) => ({ id: r.id, name: `${r.data?.first || ''} ${r.data?.last || ''}`.trim() || r.id, number: r.data?.number || '' }))
        .filter((e) => permissions.canSeePersonalFile(user, e.id, perms));
      const docs = (await pool.query(
        `SELECT d.id, d.titel, d.status, d.vertraulichkeit, d.employee_id, d.gueltig_ab::text, d.laeuft_ab::text, d.updated_at::text,
                (SELECT original_name FROM dms_document_versions v WHERE v.document_id=d.id ORDER BY version_no DESC LIMIT 1) AS file_name
         FROM dms_documents d WHERE d.employee_id IS NOT NULL AND d.deleted_at IS NULL ORDER BY d.updated_at DESC`)).rows;
      const visible = docs.filter((doc) => permissions.canAccessDocument(user, { ...doc, deleted_at: null }, scope, perms).ok);
      const byEmployee = {};
      for (const doc of visible) (byEmployee[doc.employee_id] ||= []).push(doc);
      res.json({
        employees: employees.map((e) => ({ ...e, documents: byEmployee[e.id] || [],
          // canSee heisst wirklich: darf die Akte eingesehen werden (nicht "hat Dokumente").
          canSee: permissions.canSeePersonalFile(user, e.id, perms) })),
        canUpload: permissions.canManageDocuments(user.role)
      });
    } catch (err) { next(err); }
  });

  router.get('/site-files', authed, async (req, res, next) => {
    try {
      const user = currentUser(req);
      const scope = await userScope(req);
      const perms = await userPermissions(user.id);
      const sites = (await pool.query('SELECT id, data FROM sites ORDER BY id')).rows
        .map((r) => ({ id: r.id, name: r.data?.name || r.id }));
      const docs = (await pool.query(
        `SELECT d.id, d.titel, d.status, d.vertraulichkeit, d.site_id, d.gueltig_ab::text, d.laeuft_ab::text, d.updated_at::text,
                (SELECT original_name FROM dms_document_versions v WHERE v.document_id=d.id ORDER BY version_no DESC LIMIT 1) AS file_name
         FROM dms_documents d WHERE d.site_id IS NOT NULL AND d.deleted_at IS NULL ORDER BY d.updated_at DESC`)).rows;
      const visible = docs.filter((doc) => permissions.canAccessDocument(user, { ...doc, deleted_at: null }, scope, perms).ok);
      const bySite = {};
      for (const doc of visible) (bySite[doc.site_id] ||= []).push(doc);
      res.json({
        sites: sites.filter((s) => permissions.canSeeSiteFile(user, s.id, scope))
          .map((s) => ({ ...s, documents: bySite[s.id] || [] })),
        canUpload: permissions.canManageDocuments(user.role)
      });
    } catch (err) { next(err); }
  });

  // Fristen: alles, was bald ablaeuft (Dokumente, Vertraege) - nur sichtbare.
  router.get('/deadlines', authed, async (req, res, next) => {
    try {
      const user = currentUser(req);
      const scope = await userScope(req);
      const perms = await userPermissions(user.id);
      const days = Math.min(Math.max(Number(req.query.days) || 60, 1), 365);
      const docs = (await pool.query(
        // Massgeblich ist die FRUEHERE der beiden Fristen (laufende Laufzeit
        // laeuft_ab und Vertragsende vertrag_bis). COALESCE nahm immer
        // laeuft_ab, auch wenn vertrag_bis frueher lag; LEAST ignoriert in
        // PostgreSQL NULL-Werte, ein fehlendes Datum stoert also nicht.
        `SELECT d.id, d.titel, d.employee_id, d.site_id, d.status, d.vertraulichkeit,
                d.gueltig_ab::text, d.laeuft_ab::text, d.vertrag_bis::text,
                LEAST(d.laeuft_ab, d.vertrag_bis)::text AS faellig_am,
                GREATEST(LEAST(d.laeuft_ab, d.vertrag_bis) - current_date, 0) AS tage
         FROM dms_documents d
         WHERE d.deleted_at IS NULL AND (d.laeuft_ab IS NOT NULL OR d.vertrag_bis IS NOT NULL)
           AND LEAST(d.laeuft_ab, d.vertrag_bis) <= current_date + ($1 || ' days')::interval
           ORDER BY LEAST(d.laeuft_ab, d.vertrag_bis)`, [days])).rows;
      const visible = docs.filter((doc) => permissions.canAccessDocument(user, { ...doc, deleted_at: null }, scope, perms).ok)
        .map((doc) => ({ ...doc, tage: Number(doc.tage), abgelaufen: doc.faellig_am < new Date().toISOString().slice(0, 10) }));
      res.json({ days, deadlines: visible });
    } catch (err) { next(err); }
  });

  // --- Kunden und Vertraege ----------------------------------------------
  router.get('/customers', authed, async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (!['management', 'admin', 'dispatcher'].includes(user.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
      const customers = (await pool.query('SELECT id, data FROM customers ORDER BY id')).rows.map((r) => ({ id: r.id, name: r.data?.name || r.id }));
      const counts = (await pool.query(
        `SELECT customer_id, count(*)::int n FROM dms_documents WHERE customer_id IS NOT NULL AND deleted_at IS NULL GROUP BY customer_id`)).rows;
      const byCustomer = Object.fromEntries(counts.map((c) => [c.customer_id, c.n]));
      res.json({ customers: customers.map((c) => ({ ...c, documents: byCustomer[c.id] || 0 })) });
    } catch (err) { next(err); }
  });

  router.get('/contracts', authed, async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (!['management', 'admin', 'dispatcher'].includes(user.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
      const scope = await userScope(req);
      const perms = await userPermissions(user.id);
      const { rows } = await pool.query(
        `SELECT id, titel, customer_id, employee_id, site_id, vertraulichkeit, vertrag_von::text, vertrag_bis::text, kuendigungsfrist, verantwortlich,
                (vertrag_bis IS NOT NULL AND vertrag_bis < current_date) AS abgelaufen,
                (vertrag_bis IS NOT NULL AND vertrag_bis BETWEEN current_date AND current_date + interval '60 days') AS laeuft_bald_ab
         FROM dms_documents WHERE deleted_at IS NULL AND (vertrag_von IS NOT NULL OR vertrag_bis IS NOT NULL)
         ORDER BY vertrag_bis NULLS LAST`);
      // Nicht jeder Vertrag ist fuer jeden sichtbar: je Dokument die Berechtigung pruefen.
      const visible = rows.filter((row) => permissions.canAccessDocument(user, { ...row, deleted_at: null }, scope, perms).ok)
        .map(({ employee_id, site_id, vertraulichkeit, ...rest }) => rest);
      res.json({ contracts: visible });
    } catch (err) { next(err); }
  });

  // --- Ausdrueckliche DMS-Berechtigungen (nur Geschaeftsfuehrung) ---------
  // docs/DMS-PERMISSIONS.md Abschnitt 4: nur management vergibt/widerruft
  // dms_permissions; jede Aenderung wird protokolliert. Die Pruefung passiert
  // ausschliesslich serverseitig.
  function permissionPayload(body) {
    const employeeId = body?.employeeId ? String(body.employeeId).trim().slice(0, 100) : null;
    const siteId = body?.siteId ? String(body.siteId).trim().slice(0, 100) : null;
    if (employeeId && siteId) return { error: 'Bitte entweder Personalakte oder Objekt angeben, nicht beides.' };
    const canView = Boolean(body?.canView);
    const canEdit = Boolean(body?.canEdit);
    const canApprove = Boolean(body?.canApprove);
    if (!canView && !canEdit && !canApprove) return { error: 'Mindestens eine Berechtigung (Ansehen/Bearbeiten/Freigeben) ist nötig.' };
    return { employeeId, siteId, canView, canEdit, canApprove };
  }
  async function permissionRow(permissionId) {
    return (await pool.query('SELECT * FROM dms_permissions WHERE id=$1', [permissionId])).rows[0] || null;
  }
  function permissionAuditDetail(row) {
    return { permissionId: row.id, userId: row.user_id, employeeId: row.employee_id, siteId: row.site_id,
      canView: row.can_view, canEdit: row.can_edit, canApprove: row.can_approve };
  }

  router.get('/permissions', authed, async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (!permissions.canAdminister(user.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
      const rows = (await pool.query(
        `SELECT p.id, p.user_id, p.employee_id, p.site_id, p.can_view, p.can_edit, p.can_approve,
                p.granted_by, p.granted_at::text,
                u.email AS user_email, u.name AS user_name, u.role AS user_role,
                s.data->>'name' AS site_name,
                e.data->>'first' AS employee_first, e.data->>'last' AS employee_last
         FROM dms_permissions p
         LEFT JOIN users u ON u.id=p.user_id
         LEFT JOIN sites s ON s.id=p.site_id
         LEFT JOIN employees e ON e.id=p.employee_id
         ORDER BY u.email NULLS LAST, p.granted_at DESC`)).rows;
      res.json({ permissions: rows });
    } catch (err) { next(err); }
  });

  router.post('/permissions', ...mutation, async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (!permissions.canAdminister(user.role)) {
        await writeAuditSafe(pool, { user, action: 'permission_denied', result: 'denied' });
        return res.status(403).json({ error: 'Nur die Geschäftsführung verwaltet DMS-Berechtigungen' });
      }
      const userId = String(req.body?.userId || '').trim().slice(0, 100);
      if (!userId) return res.status(400).json({ error: 'Benutzer fehlt' });
      const parsed = permissionPayload(req.body);
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      const target = (await pool.query('SELECT id FROM users WHERE id=$1', [userId])).rows[0];
      if (!target) return res.status(400).json({ error: 'Benutzer existiert nicht' });
      if (parsed.employeeId && !(await pool.query('SELECT 1 FROM employees WHERE id=$1', [parsed.employeeId])).rows.length) {
        return res.status(400).json({ error: 'Mitarbeiter existiert nicht' });
      }
      if (parsed.siteId && !(await pool.query('SELECT 1 FROM sites WHERE id=$1', [parsed.siteId])).rows.length) {
        return res.status(400).json({ error: 'Objekt existiert nicht' });
      }
      const permissionId = id('perm');
      const outcome = await withAuditTransaction(pool, async (tx) => {
        // Doppelte identische Freigabe verhindern (NULL-Werte vergleichen).
        const duplicate = (await tx.query(
          `SELECT id FROM dms_permissions
            WHERE user_id=$1 AND employee_id IS NOT DISTINCT FROM $2 AND site_id IS NOT DISTINCT FROM $3`,
          [userId, parsed.employeeId, parsed.siteId])).rows[0];
        if (duplicate) return { duplicate: duplicate.id };
        await tx.query(
          `INSERT INTO dms_permissions (id, user_id, employee_id, site_id, can_view, can_edit, can_approve, granted_by, granted_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
          [permissionId, userId, parsed.employeeId, parsed.siteId, parsed.canView, parsed.canEdit, parsed.canApprove, user.id]);
        await writeAudit(tx, { user, action: 'permission_grant', detail: permissionAuditDetail({
          id: permissionId, user_id: userId, employee_id: parsed.employeeId, site_id: parsed.siteId,
          can_view: parsed.canView, can_edit: parsed.canEdit, can_approve: parsed.canApprove
        }) });
        return { ok: true };
      });
      if (outcome.duplicate) return res.status(409).json({ error: 'Für diesen Bereich besteht bereits eine Freigabe – bitte ändern.', permissionId: outcome.duplicate });
      res.status(201).json({ ok: true, id: permissionId });
    } catch (err) { next(err); }
  });

  router.patch('/permissions/:id', ...mutation, async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (!permissions.canAdminister(user.role)) return res.status(403).json({ error: 'Nur die Geschäftsführung verwaltet DMS-Berechtigungen' });
      const before = await permissionRow(req.params.id);
      if (!before) return res.status(404).json({ error: 'Freigabe nicht gefunden' });
      const canView = req.body?.canView === undefined ? before.can_view : Boolean(req.body.canView);
      const canEdit = req.body?.canEdit === undefined ? before.can_edit : Boolean(req.body.canEdit);
      const canApprove = req.body?.canApprove === undefined ? before.can_approve : Boolean(req.body.canApprove);
      if (!canView && !canEdit && !canApprove) return res.status(400).json({ error: 'Mindestens eine Berechtigung ist nötig – zum Entziehen bitte widerrufen.' });
      await withAuditTransaction(pool, async (tx) => {
        await tx.query('UPDATE dms_permissions SET can_view=$2, can_edit=$3, can_approve=$4 WHERE id=$1',
          [req.params.id, canView, canEdit, canApprove]);
        await writeAudit(tx, { user, action: 'permission_change', detail: {
          ...permissionAuditDetail({ ...before, can_view: canView, can_edit: canEdit, can_approve: canApprove }),
          before: { canView: before.can_view, canEdit: before.can_edit, canApprove: before.can_approve }
        } });
      });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  router.delete('/permissions/:id', ...mutation, async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (!permissions.canAdminister(user.role)) return res.status(403).json({ error: 'Nur die Geschäftsführung verwaltet DMS-Berechtigungen' });
      const before = await permissionRow(req.params.id);
      if (!before) return res.status(404).json({ error: 'Freigabe nicht gefunden' });
      await withAuditTransaction(pool, async (tx) => {
        await tx.query('DELETE FROM dms_permissions WHERE id=$1', [req.params.id]);
        await writeAudit(tx, { user, action: 'permission_revoke', detail: permissionAuditDetail(before) });
      });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  // --- Audit ------------------------------------------------------------
  router.get('/audit', authed, async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (!['management', 'admin'].includes(user.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
      const entries = await listAudit(pool, { documentId: req.query.documentId || null, limit: req.query.limit });
      if (user.role === 'management') return res.json({ entries });
      // Administrator: nur Eintraege zu Dokumenten im eigenen Objektbereich
      // (docs/DMS-PERMISSIONS.md) - nicht das gesamte Protokoll.
      const scope = await userScope(req);
      const perms = await userPermissions(user.id);
      const ids = [...new Set(entries.map((e) => e.document_id).filter(Boolean))];
      const allowed = new Set();
      for (const docId of ids) {
        const doc = await loadDocument(docId);
        if (doc && permissions.canAccessDocument(user, doc, scope, perms).ok) allowed.add(docId);
      }
      // Administrator sieht nur Eintraege zu Dokumenten seines Bereichs.
      // Globale Eintraege ohne Dokument-ID (Berechtigungen/Einstellungen)
      // bleiben der Geschaeftsfuehrung vorbehalten.
      res.json({ entries: entries.filter((e) => e.document_id && allowed.has(e.document_id)) });
    } catch (err) { next(err); }
  });

  // Audit-Tabelle absichern (append-only) - erfolgt in server/index.js NACH den
  // Migrationen, nicht hier: dieser Router wird vor den Migrationen erzeugt,
  // dms_audit existiert dann noch nicht.

  return router;
}

module.exports = { createDmsRouter };