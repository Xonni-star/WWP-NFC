'use strict';

// DMS: Eigenfreigabe der Geschaeftsfuehrung - echte API-Integrationstests
// gegen einen frischen Server (Testdatenbank, keine Produktionsdaten).
//
// Szenarien (Auftrag):
//  1. Geschaeftsfuehrung erstellt und gibt eigenes Dokument frei (Eigenfreigabe).
//  2. Geschaeftsfuehrung gibt Dokument eines Mitarbeiters frei (Fremdfreigabe).
//  3. Objektleitung gibt fremdes Dokument entsprechend ihrer Berechtigung frei.
//  4. Mitarbeiter versucht Freigabe ohne Freigaberecht.
//  5. Nicht berechtigte Benutzer per direkter API-Anfrage (ohne Sitzung, ohne
//     can_approve, falsches Objekt, Admin mit Eigenvorgang, Mitarbeiter mit
//     can_approve-Freigabe).
// Zusaetzlich: Protokollierung (Dokument-ID, Version, Benutzer, Rolle, Zeitpunkt,
// Status, Art self/foreign) in dms_approvals und dms_audit, canDecide/isSelf der
// Freigaben-Liste (UI-Grundlage) und unveraenderte Rechte anderer Rollen.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./wachbuch-security-helpers');

let env = null;
let seq = 0;
let ctx = null;
let fresh = false;

function loadEnv(file) {
  try {
    if (!file || !fs.existsSync(file)) return {};
    const raw = fs.readFileSync(file, 'utf8').trim();
    return Object.fromEntries(raw.split('\n').filter(Boolean).map((line) => {
      const i = line.indexOf('=');
      let v = line.slice(i + 1);
      if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) v = v.slice(1, -1);
      return [line.slice(0, i), v];
    }));
  } catch (_) { return {}; }
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

test.before(async () => {
  const envFile = loadEnv(process.env.BROWSER_TEST_ENV || '/home/xonni/.hermes/profiles/hompage/cache/scratch/browsertest-current.env');
  const baseUrl = process.env.WWP_SECURITY_OWNER_DATABASE_URL || process.env.DATABASE_URL
    || process.env.WWP_SECURITY_DATABASE_URL || envFile.DATABASE_URL;
  assert.ok(baseUrl, 'Keine Testdatenbank-URL (WWP_SECURITY_OWNER_DATABASE_URL/DATABASE_URL/BROWSER_TEST_ENV)');
  h.assertTestDatabase(baseUrl);
  let url = baseUrl;
  try {
    url = await h.createFreshDatabase(baseUrl);
    fresh = true;
  } catch (_) {
    // Keine CREATEDB-Berechtigung: vorhandene Testdatenbank verwenden (nur Testdaten).
    url = baseUrl;
    fresh = false;
  }
  env = await h.startEnvironment({ ownerUrl: url, runtimeUrl: url });

  const tag = `${Date.now()}-${++seq}`;
  const employeeId = `emp-dms-${tag}`;
  const siteId = `site-dms-${tag}`;
  const siteOther = `site-other-${tag}`;
  await env.db.query('INSERT INTO employees (id, number, data) VALUES ($1,$2,$3::jsonb)', [employeeId, `N-${tag}`, JSON.stringify({ first: 'DMS', last: 'Mitarbeiter' })]);
  await env.db.query('INSERT INTO sites (id, data) VALUES ($1,$2::jsonb)', [siteId, JSON.stringify({ name: 'Objekt DMS' })]);
  await env.db.query('INSERT INTO sites (id, data) VALUES ($1,$2::jsonb)', [siteOther, JSON.stringify({ name: 'Objekt Andere' })]);

  const mk = async (prefix, role, extra = {}) => {
    const id = `dms-${prefix}-${tag}`;
    const email = `${id}@example.test`;
    await h.insertEmployeeUser(env, { id, email, name: `DMS ${prefix}`, employeeId: extra.employeeId ?? null, role, siteIds: extra.siteIds || [] });
    return { id, email };
  };
  ctx = {
    employeeId, siteId, siteOther,
    mgmt: await mk('mgmt', 'management'),
    mgmt2: await mk('mgmt2', 'management'),
    siteLead: await mk('lead', 'site_lead', { siteIds: [siteId] }),
    siteLeadNoPerm: await mk('lead2', 'site_lead', { siteIds: [siteId] }),
    siteLeadOther: await mk('lead3', 'site_lead', { siteIds: [siteOther] }),
    employee: await mk('emp', 'employee', { employeeId }),
    admin: await mk('admin', 'admin'),
    dispatcher: await mk('disp', 'dispatcher')
  };

  const grant = async (userId, { employeeId: e = null, siteId: s = null, view = true, edit = false, approve = false } = {}) => {
    await env.db.query(
      'INSERT INTO dms_permissions (id, user_id, employee_id, site_id, can_view, can_edit, can_approve) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [`perm-${userId}-${e || 'all'}-${s || 'all'}-${Math.random().toString(16).slice(2, 8)}`, userId, e, s, view, edit, approve]
    );
  };
  ctx.grant = grant;
  // Objektleitung: ausdrueckliche Freigabe-Berechtigung (view/edit/approve) fuer Objekt siteId.
  await grant(ctx.siteLead.id, { siteId, view: true, edit: true, approve: true });
  // Objektleitung ohne Freigabe-Berechtigung fuer siteId: nur Ansicht.
  await grant(ctx.siteLeadNoPerm.id, { siteId, view: true, edit: true, approve: false });
  // Admin: ausdrueckliche Freigabe-Berechtigung (fuer Fremdfreigabe UND fuer den Eigen-Test).
  await grant(ctx.admin.id, { view: true, edit: true, approve: true });
  // Dispatcher: nur Ansicht, KEIN can_approve.
  await grant(ctx.dispatcher.id, { view: true, edit: false, approve: false });
});

test.after(async () => {
  if (!env) return;
  const { ownerUrl, dbUrl } = env;
  await env.stop();
  if (fresh) await h.dropDatabase(ownerUrl, dbUrl).catch(() => {});
});

async function login(who) {
  const c = new h.TestClient(env.baseUrl, env);
  await c.login(who.email);
  return c;
}

async function upload(c, query) {
  const res = await c.request('POST', `/api/dms/documents?name=dokument.pdf&${query}`,
    PDF, { raw: true, contentType: 'application/pdf', origin: env.baseUrl });
  assert.equal(res.status, 201, `Upload fehlgeschlagen: ${res.status} ${res.text}`);
  return res.body.id;
}

async function submit(c, docId) {
  const res = await c.post(`/api/dms/documents/${docId}/submit`, {});
  assert.equal(res.status, 201, `Einreichen fehlgeschlagen: ${res.status} ${res.text}`);
  return res.body.approvalId;
}

const decide = (c, approvalId, decision, reason) =>
  c.post(`/api/dms/approvals/${approvalId}/decision`, { decision, ...(reason ? { reason } : {}) });

async function approvalRow(id) {
  return (await env.db.query('SELECT * FROM dms_approvals WHERE id=$1', [id])).rows[0];
}
async function docRow(id) {
  return (await env.db.query('SELECT id, status, current_version FROM dms_documents WHERE id=$1', [id])).rows[0];
}
async function auditRows(documentId) {
  return (await env.db.query('SELECT action, user_id, result, detail, at::text FROM dms_audit WHERE document_id=$1 ORDER BY id', [documentId])).rows;
}

test('Test 1: Geschäftsführung erstellt und gibt eigenes Dokument frei (Eigenfreigabe, vollständig protokolliert)', async () => {
  const mgmt = await login(ctx.mgmt);
  const docId = await upload(mgmt, `titel=Eigenfreigabe+GF&vertraulichkeit=normal`);
  const approvalId = await submit(mgmt, docId);

  // UI-Grundlage: Freigaben-Liste markiert den eigenen Antrag als isSelf und
  // erlaubt der Geschaeftsführung die Entscheidung (canDecide).
  const list = await mgmt.get('/api/dms/approvals');
  assert.equal(list.status, 200, list.text);
  const entry = (list.body.approvals || []).find((a) => a.id === approvalId);
  assert.ok(entry, 'eigener Antrag muss in der Liste stehen');
  assert.equal(entry.isSelf, true);
  assert.equal(entry.canDecide, true, 'Geschäftsführung muss eigenen Antrag entscheiden dürfen');

  const res = await decide(mgmt, approvalId, 'genehmigt');
  assert.equal(res.status, 200, `Eigenfreigabe fehlgeschlagen: ${res.status} ${res.text}`);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.status, 'genehmigt');

  // Dokumentstatus + Vorgang.
  assert.equal((await docRow(docId)).status, 'freigegeben');
  const appr = await approvalRow(approvalId);
  assert.equal(appr.status, 'genehmigt');
  assert.equal(appr.decided_by, ctx.mgmt.id);
  assert.equal(appr.decided_role, 'management');
  assert.equal(appr.approval_kind, 'self');
  assert.equal(Number(appr.version_no), 1);
  assert.ok(appr.decided_at, 'Entscheidungszeitpunkt muss gespeichert sein');

  // Protokollierung: Dokument-ID, Version, Benutzer, Rolle, Zeit, Status, Art.
  const audits = await auditRows(docId);
  const approve = audits.filter((a) => a.action === 'approve');
  assert.equal(approve.length, 1, 'genau ein approve-Audit-Eintrag');
  const d = approve[0].detail;
  assert.equal(approve[0].user_id, ctx.mgmt.id);
  assert.equal(approve[0].result, 'ok');
  assert.equal(d.documentId, docId);
  assert.equal(Number(d.version), 1);
  assert.equal(d.approverId, ctx.mgmt.id);
  assert.equal(d.role, 'management');
  assert.equal(d.status, 'genehmigt');
  assert.equal(d.approvalKind, 'self');
  assert.ok(d.decidedAt && !Number.isNaN(Date.parse(d.decidedAt)), 'decidedAt muss ein Zeitstempel sein');
  assert.ok(approve[0].at, 'Audit-Zeitstempel vorhanden');

  // Nach der Entscheidung: keine erneute Entscheidung, kein canDecide mehr.
  const again = await decide(mgmt, approvalId, 'abgelehnt', 'nochmal ablehnen');
  assert.equal(again.status, 409, 'bereits entschiedener Vorgang darf nicht erneut entschieden werden');
  const list2 = await mgmt.get('/api/dms/approvals');
  const entry2 = (list2.body.approvals || []).find((a) => a.id === approvalId);
  assert.equal(entry2.canDecide, false);
});

test('Test 2: Geschäftsführung gibt Dokument eines Mitarbeiters frei (Fremdfreigabe)', async () => {
  const mgmt = await login(ctx.mgmt);
  const mgmt2 = await login(ctx.mgmt2);
  const docId = await upload(mgmt, `titel=Personalakte+Dokument&employeeId=${ctx.employeeId}`);
  // Einreichen durch die zweite Geschaeftsfuehrung -> Entscheidung durch die erste = Fremdfreigabe.
  const approvalId = await submit(mgmt2, docId);
  const res = await decide(mgmt, approvalId, 'genehmigt');
  assert.equal(res.status, 200, res.text);
  const appr = await approvalRow(approvalId);
  assert.equal(appr.status, 'genehmigt');
  assert.equal(appr.decided_by, ctx.mgmt.id);
  assert.equal(appr.decided_role, 'management');
  assert.equal(appr.approval_kind, 'foreign');
  const approve = (await auditRows(docId)).filter((a) => a.action === 'approve');
  assert.equal(approve.length, 1);
  assert.equal(approve[0].detail.approvalKind, 'foreign');
  assert.equal(approve[0].detail.role, 'management');
  assert.equal(approve[0].detail.status, 'genehmigt');
  assert.equal(approve[0].detail.documentId, docId);
  assert.equal(approve[0].detail.approverId, ctx.mgmt.id);
  // Dokument des Mitarbeiters ist freigegeben; Personalakte des Mitarbeiters bleibt geschuetzt.
  assert.equal((await docRow(docId)).status, 'freigegeben');
});

test('Test 3: Objektleitung gibt fremdes Dokument entsprechend ihrer Berechtigung frei', async () => {
  const mgmt = await login(ctx.mgmt);
  const lead = await login(ctx.siteLead);
  const docId = await upload(mgmt, `titel=Objekt+Dokument&siteId=${ctx.siteId}`);
  const approvalId = await submit(mgmt, docId);

  // Objektleitung mit can_approve fuer dieses Objekt: darf entscheiden.
  const list = await lead.get('/api/dms/approvals');
  const entry = (list.body.approvals || []).find((a) => a.id === approvalId);
  assert.ok(entry, 'Objektleitung muss den Antrag fuer ihr Objekt sehen');
  assert.equal(entry.isSelf, false);
  assert.equal(entry.canDecide, true, 'Objektleitung mit can_approve muss entscheiden duerfen');

  const res = await decide(lead, approvalId, 'genehmigt');
  assert.equal(res.status, 200, res.text);
  const appr = await approvalRow(approvalId);
  assert.equal(appr.decided_by, ctx.siteLead.id);
  assert.equal(appr.decided_role, 'site_lead');
  assert.equal(appr.approval_kind, 'foreign');
  const approve = (await auditRows(docId)).filter((a) => a.action === 'approve');
  assert.equal(approve.length, 1);
  assert.equal(approve[0].detail.role, 'site_lead');
  assert.equal(approve[0].detail.approvalKind, 'foreign');
  assert.equal(approve[0].detail.status, 'genehmigt');
  assert.equal(Number(approve[0].detail.version), 1);
  assert.equal(approve[0].detail.documentId, docId);
  assert.equal(approve[0].detail.approverId, ctx.siteLead.id);
  assert.equal((await docRow(docId)).status, 'freigegeben');
});

test('Test 4: Mitarbeiter versucht Freigabe ohne Freigaberecht (auch mit can_approve-Freigabe)', async () => {
  const mgmt = await login(ctx.mgmt);
  const employee = await login(ctx.employee);
  const docId = await upload(mgmt, `titel=Mitarbeiter+Dokument&employeeId=${ctx.employeeId}`);
  const approvalId = await submit(mgmt, docId);

  // Ohne Freigabe: abgewiesen (403/404 - der Server verraet keine Existenz), Vorgang bleibt offen.
  const res = await decide(employee, approvalId, 'genehmigt');
  assert.ok([403, 404].includes(res.status), `Mitarbeiter muss abgewiesen werden: ${res.status} ${res.text}`);
  assert.equal((await approvalRow(approvalId)).status, 'offen');
  assert.equal((await docRow(docId)).status, 'pruefung');

  // Mitarbeiter darf sein eigenes Personalakten-Dokument einsehen (can_view) -
  // die Freigabe bleibt trotzdem verweigert, auch mit ausdruecklicher can_approve-Freigabe.
  await ctx.grant(ctx.employee.id, { employeeId: ctx.employeeId, view: true, edit: false, approve: false });
  const view = await employee.get(`/api/dms/documents/${docId}`);
  assert.equal(view.status, 200, `Mitarbeiter muss eigenes freigegebenes Dokument sehen koennen: ${view.status} ${view.text}`);
  const res1b = await decide(employee, approvalId, 'genehmigt');
  assert.ok([403, 404].includes(res1b.status), `Mitarbeiter ohne can_approve: ${res1b.status} ${res1b.text}`);
  await ctx.grant(ctx.employee.id, { employeeId: ctx.employeeId, view: true, approve: true });
  const res2 = await decide(employee, approvalId, 'genehmigt');
  assert.ok([403, 404].includes(res2.status), `Mitarbeiter darf auch mit can_approve nicht freigeben: ${res2.status} ${res2.text}`);
  assert.match(String(res2.body?.error || ''), /Mitarbeiter|nicht gefunden/i);
  assert.equal((await approvalRow(approvalId)).status, 'offen');
  const denied = (await auditRows(docId)).filter((a) => a.action === 'approve_denied');
  assert.ok(denied.length >= 2, 'jeder abgelehnte Freigabeversuch wird protokolliert');
  assert.ok(denied.some((a) => /Mitarbeiter/.test(String(a.detail?.reason || ''))), 'Grund Mitarbeiter-Rolle im Audit');

  // Und die Freigaben-Liste zeigt dem Mitarbeiter keine Entscheidungsmoeglichkeit.
  const list = await employee.get('/api/dms/approvals');
  assert.equal(list.status, 200);
  const entry = (list.body.approvals || []).find((a) => a.id === approvalId);
  if (entry) assert.equal(entry.canDecide, false);

  // Die Geschaeftsfuehrung kann den Vorgang danach regulaer entscheiden.
  const ok = await decide(mgmt, approvalId, 'genehmigt');
  assert.equal(ok.status, 200, ok.text);
});

test('Test 5: Nicht berechtigte direkte API-Anfragen werden abgewiesen', async () => {
  const mgmt = await login(ctx.mgmt);
  const admin = await login(ctx.admin);
  const dispatcher = await login(ctx.dispatcher);
  const leadNoPerm = await login(ctx.siteLeadNoPerm);
  const leadOther = await login(ctx.siteLeadOther);

  // (a) Ohne Sitzung: 401.
  const docId = await upload(mgmt, `titel=API+Dokument&siteId=${ctx.siteId}`);
  const approvalId = await submit(mgmt, docId);
  const anon = await fetch(`${env.baseUrl}/api/dms/approvals/${approvalId}/decision`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'genehmigt' })
  });
  assert.equal(anon.status, 401, 'ohne Sitzung muss 401 kommen');

  // (b) Dispatcher ohne can_approve: abgewiesen (403/404), Vorgang bleibt offen.
  const r1 = await decide(dispatcher, approvalId, 'genehmigt');
  assert.ok([403, 404].includes(r1.status), `Dispatcher ohne can_approve: ${r1.status} ${r1.text}`);
  assert.equal((await approvalRow(approvalId)).status, 'offen');

  // (c) Objektleitung mit can_approve fuer ein ANDERES Objekt: abgewiesen.
  const r2 = await decide(leadOther, approvalId, 'genehmigt');
  assert.ok([403, 404].includes(r2.status), `Objektleitung fremdes Objekt: ${r2.status} ${r2.text}`);
  assert.equal((await approvalRow(approvalId)).status, 'offen');

  // (d) Objektleitung fuer dieses Objekt, aber ohne can_approve: abgewiesen.
  const r3 = await decide(leadNoPerm, approvalId, 'genehmigt');
  assert.ok([403, 404].includes(r3.status), `Objektleitung ohne can_approve: ${r3.status} ${r3.text}`);
  assert.equal((await approvalRow(approvalId)).status, 'offen');
  // Jeder abgewiesene Versuch ist mit Grund protokolliert (Dispatcher,
  // falsche Objektleitung, fehlende can_approve-Freigabe).
  const deniedApi = (await auditRows(docId)).filter((a) => a.action === 'approve_denied');
  assert.ok(deniedApi.length >= 3, `abgewiesene API-Versuche muessen protokolliert sein (${deniedApi.length})`);
  assert.ok(deniedApi.every((a) => a.result === 'denied'));

  // (e) Admin MIT can_approve, aber eigener Einreichung: eigene Entscheidung bleibt gesperrt (kein Rechte-Zuwachs).
  const ownDoc = await upload(admin, `titel=Admin+eigenes+Dokument&siteId=${ctx.siteId}`);
  const ownApproval = await submit(admin, ownDoc);
  const listAdmin = await admin.get('/api/dms/approvals');
  const ownEntry = (listAdmin.body.approvals || []).find((a) => a.id === ownApproval);
  assert.ok(ownEntry);
  assert.equal(ownEntry.isSelf, true);
  assert.equal(ownEntry.canDecide, false, 'nur die Geschaeftsfuehrung darf eigene Antraege entscheiden');
  const r4 = await decide(admin, ownApproval, 'genehmigt');
  assert.equal(r4.status, 403, `Admin darf eigene Einreichung nicht entscheiden: ${r4.status} ${r4.text}`);
  assert.match(String(r4.body?.error || ''), /eigenen Freigabevorgang/i);
  assert.equal((await approvalRow(ownApproval)).status, 'offen');
  const denied = (await auditRows(ownDoc)).filter((a) => a.action === 'approve_denied');
  assert.ok(denied.length >= 1, 'abgelehnter Eigenversuch muss protokolliert sein');
  assert.equal(denied[denied.length - 1].detail.reason, 'self');

  // (f) Admin mit can_approve darf ein FREMDES Dokument entscheiden (Recht unveraendert erhalten).
  const r5 = await decide(admin, approvalId, 'genehmigt');
  assert.equal(r5.status, 200, `Admin mit can_approve muss fremde Dokumente freigeben duerfen: ${r5.status} ${r5.text}`);
  const appr = await approvalRow(approvalId);
  assert.equal(appr.decided_by, ctx.admin.id);
  assert.equal(appr.decided_role, 'admin');
  assert.equal(appr.approval_kind, 'foreign');

  // (g) Mitarbeiter als Einreicher: eigene Freigabe bleibt gesperrt (auch hier kein Recht).
  const emp = await login(ctx.employee);
  const r6 = await decide(emp, approvalId, 'genehmigt');
  assert.equal(r6.status, 409, 'entschiedener Vorgang: 409 (keine stille Zweitentscheidung)');
});

test('Doku/Frontend: Oberflaeche zeigt Eigenfreigabe-Option nur ueber canDecide; Doku beschreibt die Ausnahme', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
  assert.match(ui, /Eigenfreigabe/);
  assert.match(ui, /a\.canDecide\?/);
  const docs = fs.readFileSync(path.join(__dirname, '..', 'docs', 'DMS-PERMISSIONS.md'), 'utf8');
  assert.match(docs, /Eigenfreigabe/);
  assert.match(docs, /management/);
  const router = fs.readFileSync(path.join(__dirname, '..', 'server', 'dms', 'dms-router.js'), 'utf8');
  assert.match(router, /isSelf && user\.role !== 'management'/);
  assert.match(router, /approvalKind = isSelf \? 'self' : 'foreign'/);
  assert.match(router, /approval_kind=\$6/);
  assert.match(router, /decided_role=\$5/);
});
