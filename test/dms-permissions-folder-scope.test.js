'use strict';

// P1-5: DMS-Berechtigungen - Ordnerbereiche, vertrauliche Dokumente ohne
// stille Rollenausnahme, Versionswiederherstellung nur management/admin,
// Versionsbindung der Freigabe, keine globalen Audit-Eintraege fuer Admin.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const p = require('../server/dms/dms-permissions');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'server', 'dms', 'dms-router.js'), 'utf8');

test('vertrauliches Dokument verlangt ausdrueckliche Freigabe auch von der Geschaeftsfuehrung', () => {
  const doc = { id: 'd1', site_id: 's1', employee_id: null, vertraulichkeit: 'vertraulich' };
  const scope = { full: true, siteIds: ['s1'] };
  const management = { id: 'u-mgmt', role: 'management' };
  const admin = { id: 'u-admin', role: 'admin' };
  assert.equal(p.canAccessDocument(management, doc, scope, []).ok, false, 'ohne Freigabe kein Zugriff');
  assert.equal(p.canAccessDocument(admin, doc, scope, []).ok, false);
  const grants = [{ user_id: 'u-mgmt', employee_id: null, site_id: null, can_view: true, can_edit: false, can_approve: false }];
  assert.equal(p.canAccessDocument(management, doc, scope, grants).ok, true, 'mit ausdruecklicher Freigabe erlaubt');
  // Nicht vertrauliche Dokumente bleiben fuer die Geschaeftsfuehrung ohne Freigabe zugaenglich.
  assert.equal(p.canAccessDocument(management, { ...doc, vertraulichkeit: 'normal' }, scope, []).ok, true);
});

test('Versionswiederherstellung nur management/admin', () => {
  assert.equal(p.canRestoreVersion('management'), true);
  assert.equal(p.canRestoreVersion('admin'), true);
  for (const role of ['dispatcher', 'site_lead', 'employee', '']) assert.equal(p.canRestoreVersion(role), false, role);
});

test('Ordnerbereiche: Mitarbeiter sehen keine Ordner, Objektleitung nur eigene Bereiche', () => {
  const full = { full: true, siteIds: ['s1', 's2'] };
  const lead = { full: false, siteIds: ['s1'] };
  const employee = { id: 'u-e', role: 'employee' };
  const leadUser = { id: 'u-l', role: 'site_lead' };
  const fullUser = { id: 'u-m', role: 'management' };
  const general = { id: 'f0', scope: 'allgemein' };
  const own = { id: 'f1', scope: 's1' };
  const foreign = { id: 'f2', scope: 's2' };

  assert.equal(p.canSeeFolder(employee, { full: false, siteIds: [] }, general), false);
  assert.equal(p.canSeeFolder(fullUser, full, foreign), true);
  assert.equal(p.canSeeFolder(leadUser, lead, general), true, 'allgemeine Ordner lesbar');
  assert.equal(p.canSeeFolder(leadUser, lead, own), true);
  assert.equal(p.canSeeFolder(leadUser, lead, foreign), false, 'fremdes Objekt unsichtbar');

  assert.equal(p.canManageFolder(fullUser, full, general), true);
  assert.equal(p.canManageFolder(leadUser, lead, general), false, 'allgemeine Ordner nur Vollrollen');
  assert.equal(p.canManageFolder(leadUser, lead, own), true);
  assert.equal(p.canManageFolder(leadUser, lead, foreign), false);
  assert.equal(p.canManageFolder(employee, { full: false, siteIds: [] }, own), false);

  assert.equal(p.canAssignToFolder(fullUser, full, general), true);
  assert.equal(p.canAssignToFolder(leadUser, lead, own), true);
  assert.equal(p.canAssignToFolder(leadUser, lead, general), false);
  assert.equal(p.canAssignToFolder(leadUser, lead, foreign), false);
  assert.equal(p.canAssignToFolder(leadUser, lead, null), true, 'aus Ordner entfernen immer erlaubt');
});

test('Ordnerliste filtert nach Bereich und zaehlt nur sichtbare Dokumente/Kinder', () => {
  const block = SOURCE.slice(SOURCE.indexOf("router.get('/folders'"), SOURCE.indexOf("router.post('/folders'"));
  assert.match(block, /canSeeFolder\(user, scope, folder\)/);
  assert.match(block, /canAccessDocument\(user/);
  assert.match(block, /canManage: permissions\.canManageFolder/);
  assert.doesNotMatch(block, /SELECT count\(\*\)::int FROM dms_folders c/);
});

test('Ordner aendern/loeschen und Zuordnung pruefen den Ordnerbereich', () => {
  const patchBlock = SOURCE.slice(SOURCE.indexOf("router.patch('/folders/:id'"), SOURCE.indexOf("router.delete('/folders/:id'"));
  assert.match(patchBlock, /canManageFolder\(user, scope, folder\)/);
  assert.match(patchBlock, /folderMoveError/);
  const deleteBlock = SOURCE.slice(SOURCE.indexOf("router.delete('/folders/:id'"), SOURCE.indexOf("router.put('/documents/:id/folder'"));
  assert.match(deleteBlock, /canManageFolder\(user, scope, folder\)/);
  const assignBlock = SOURCE.slice(SOURCE.indexOf("router.put('/documents/:id/folder'"), SOURCE.indexOf("router.put('/documents/:id/tags'"));
  assert.match(assignBlock, /canAssignToFolder\(auth\.user, auth\.scope, folder\)/);
});

test('Dokumentliste unterstuetzt Ordnerfilter nur fuer sichtbare Ordner', () => {
  assert.match(SOURCE, /const folderId = String\(req\.query\.folderId \|\| ''\)\.trim\(\);/);
  assert.match(SOURCE, /if \(!folder \|\| !permissions\.canSeeFolder\(user, scope, folder\)\) return res\.json\(\{ documents: \[\], total: 0 \}\);/);
});

test('Objektbereich des DMS nutzt die gemeinsame Logik (inkl. aktiver Vertretungen)', () => {
  const block = SOURCE.slice(SOURCE.indexOf('async function userScope'), SOURCE.indexOf('async function loadFolder'));
  assert.match(block, /scopedSiteIdsFor\(user, coverages\)/);
  assert.match(block, /FROM coverages WHERE user_id=\$1/);
});

test('Freigabe ist an die geprueffte Version gebunden und atomar', () => {
  const decision = SOURCE.slice(SOURCE.indexOf("router.post('/approvals/:id/decision'"), SOURCE.indexOf('// Offene Freigaben'));
  assert.match(decision, /FROM dms_approvals WHERE id=\$1 FOR UPDATE/);
  assert.match(decision, /Number\(doc\.current_version\) !== Number\(locked\.version_no\)/);
  assert.match(decision, /status='veraltet'/);
  assert.match(decision, /status\(outcome\.status\)\.json\(\{ error: outcome\.error/);
  const submit = SOURCE.slice(SOURCE.indexOf("router.post('/documents/:id/submit'"), SOURCE.indexOf("router.post('/approvals/:id/decision'"));
  assert.match(submit, /FROM dms_documents WHERE id=\$1 FOR UPDATE/);
  assert.match(submit, /status='offen'/);
  const versions = SOURCE.slice(SOURCE.indexOf("router.post('/documents/:id/versions'"), SOURCE.indexOf("router.post('/documents/:id/versions/:version/restore'"));
  assert.match(versions, /FOR UPDATE/);
  assert.match(versions, /status='veraltet'/);
  assert.match(versions, /INSERT INTO dms_document_versions/);
});

test('Versionswiederherstellung prueft die Rolle serverseitig', () => {
  const block = SOURCE.slice(SOURCE.indexOf("router.post('/documents/:id/versions/:version/restore'"), SOURCE.indexOf("router.post('/documents/:id/archive'"));
  assert.match(block, /canRestoreVersion\(user0\.role\)/);
  assert.match(block, /status\(403\)/);
});

test('Deadlines nutzen die fruehere der beiden Fristen (LEAST statt COALESCE)', () => {
  const block = SOURCE.slice(SOURCE.indexOf("router.get('/deadlines'"), SOURCE.indexOf("router.get('/customers'"));
  assert.doesNotMatch(block, /COALESCE\(d\.laeuft_ab, d\.vertrag_bis\)/);
  assert.match(block, /LEAST\(d\.laeuft_ab, d\.vertrag_bis\)::text AS faellig_am/);
  assert.match(block, /LEAST\(d\.laeuft_ab, d\.vertrag_bis\) <= current_date/);
});

test('Administrator sieht im Audit keine globalen Eintraege ohne Dokument-ID', () => {
  const block = SOURCE.slice(SOURCE.indexOf("router.get('/audit'"), SOURCE.indexOf('return router;'));
  assert.match(block, /entries\.filter\(\(e\) => e\.document_id && allowed\.has\(e\.document_id\)\)/);
});

test('Berechtigungsverwaltung: Endpunkte nur fuer die Geschaeftsfuehrung, protokolliert', () => {
  for (const route of ["router.get('/permissions'", "router.post('/permissions'", "router.patch('/permissions/:id'", "router.delete('/permissions/:id'"]) {
    assert.ok(SOURCE.includes(route), route);
  }
  const block = SOURCE.slice(SOURCE.indexOf("router.get('/permissions'"), SOURCE.indexOf('// --- Audit'));
  const checks = block.match(/canAdminister\(user\.role\)/g) || [];
  assert.ok(checks.length >= 4, 'jede Berechtigungsroute prueft canAdminister');
  assert.match(block, /action: 'permission_grant'/);
  assert.match(block, /action: 'permission_change'/);
  assert.match(block, /action: 'permission_revoke'/);
});
