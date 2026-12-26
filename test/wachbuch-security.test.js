'use strict';
// Sicherheitstests für das Online-Wachbuch (serverseitige Berechtigungen).
//
// Ausführung mit einer frischen, isolierten Testdatenbank:
//   WWP_SECURITY_OWNER_DATABASE_URL=postgres://... node --test test/wachbuch-security.test.js
// Der Test erzeugt eine neue Datenbank, startet eine frische Serverinstanz,
// seedet die Demo-Daten und setzt zusätzliche Faktoren (e3 außerhalb des
// Mitarbeiterbereichs, e1 an einem fremden Objekt, nicht-Entität-Anhang).
// Produktivdaten werden nicht verwendet; die Owner-URL muss als Testdatenbank
// erkennbar sein (oder WWP_SECURITY_ALLOW_NON_TEST_DB=1 explizit setzen).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const h = require('./wachbuch-security-helpers');

const ADMIN_EMAIL = 'admin@nordwacht.example';
const MGMT_EMAIL = 'gf@nordwacht.example';
const DISPATCHER_EMAIL = 'anna.krueger@nordwacht.example';
const LEAD_EMAIL = 'l.hoffmann@nordwacht.example';
const EMPLOYEE_EMAIL = 'm.yilmaz@nordwacht.example';
const E3_EMAIL = 'e3.secure@example.test';
const EMPTY_LEAD_EMAIL = 'lead.empty@example.test';

const LEAD_SITE = 's1';
const LEAD_EMPLOYEES = ['e1', 'e2', 'e4'];

let env;
let C;
let fx;

const runId = process.env.WWP_SECURITY_RUN_ID || String(Date.now());
const T = (name) => `SEC-${name}-${runId}`;

async function ids(where, params = []) {
  const { rows } = await env.db.query(`SELECT id FROM wachbuch_entries e WHERE ${where}`, params);
  return new Set(rows.map((r) => r.id));
}

const leadScopeIds = () => ids(
  'e.site_id = ANY($1) AND e.employee_id = ANY($2)',
  [[LEAD_SITE], LEAD_EMPLOYEES]
);
const ownIds = (employeeId) => ids('e.employee_id = $1', [employeeId]);
const allIds = () => ids('true');

function expectIds(actual, expected, label) {
  assert.deepEqual([...actual].sort(), [...expected].sort(), label);
}

function idsFromResponse(body) {
  return new Set((body?.entries || []).map((e) => e.id));
}

async function mkEntry(client, { employeeId, siteId, title, text, occurredAt, entryType = 'vorfall' }) {
  const res = await client.post('/api/wachbuch/entries', {
    employeeId, siteId, categoryId: 'cat-vorfall', entryType,
    title, text: text || 'Testtext', occurredAt, source: 'web'
  });
  assert.equal(res.status, 201, `Eintrag anlegen failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.entry.id;
}

async function attachAs(client, entryId, name) {
  const res = await client.attach(entryId, h.PNG_1PX, name);
  assert.equal(res.status, 201, `Anhang hochladen failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.attachment.id;
}

test.before(async () => {
  const ownerUrl = process.env.WWP_SECURITY_OWNER_DATABASE_URL
    || process.env.DATABASE_URL
    || process.env.WWP_SECURITY_DATABASE_URL;
  assert.ok(ownerUrl, 'WWP_SECURITY_OWNER_DATABASE_URL (oder DATABASE_URL) fehlt');
  if (process.env.WWP_SECURITY_ALLOW_NON_TEST_DB !== '1') h.assertTestDatabase(ownerUrl);

  const freshUrl = await h.createFreshDatabase(ownerUrl);
  env = await h.startEnvironment({ ownerUrl: freshUrl, runtimeUrl: freshUrl });

  C = {
    admin: new h.TestClient(env.baseUrl, env),
    management: new h.TestClient(env.baseUrl, env),
    dispatcher: new h.TestClient(env.baseUrl, env),
    lead: new h.TestClient(env.baseUrl, env),
    employee: new h.TestClient(env.baseUrl, env),
    employee3: new h.TestClient(env.baseUrl, env),
    emptyLead: new h.TestClient(env.baseUrl, env)
  };

  await h.insertEmployeeUser(env, { id: 'u6', email: E3_EMAIL, name: 'E3 Secure', employeeId: 'e3' });
  await h.insertEmployeeUser(env, { id: 'u7', email: EMPTY_LEAD_EMAIL, name: 'Leere Objektleitung', employeeId: null, role: 'site_lead', siteIds: [] });

  const logins = [
    [C.admin, ADMIN_EMAIL], [C.management, MGMT_EMAIL], [C.dispatcher, DISPATCHER_EMAIL],
    [C.lead, LEAD_EMAIL], [C.employee, EMPLOYEE_EMAIL], [C.employee3, E3_EMAIL],
    [C.emptyLead, EMPTY_LEAD_EMAIL]
  ];
  for (const [client, email] of logins) await client.login(email);

  // --- Fixture: e3 ist zeitweise auf s1 zugeordnet, Eintrag wird angelegt,
  // danach wird die Zuordnung entfernt. Der Eintrag bleibt, e3 ist für die
  // Objektleitung außerhalb des Mitarbeiterbereichs.
  fx = {};
  const now = Date.now();
  const at = (hoursAgo) => new Date(now - hoursAgo * 3600000).toISOString();
  await h.setTempAssignment(env, 'e3', 's1', '2020-01-01', '2035-12-31');
  fx.e3Id = await mkEntry(C.admin, {
    employeeId: 'e3', siteId: 's1', title: T('e3-out'),
    text: 'Eintrag außerhalb des aktuellen Mitarbeiterbereichs.', occurredAt: at(1)
  });
  await h.clearTempAssignments(env, 'e3');

  // Zukünftige Schicht von e3 an s1: darf nicht in die Meta-Daten der
  // Objektleitung gelangen (Schichtfilter auf Mitarbeiter + Objekt).
  await h.insertShift(env, {
    id: 'sh-sec-e3-future', siteId: 's1', date: '2027-01-15',
    start: '06:00', end: '14:00', employeeId: 'e3', label: 'Leak-Schicht'
  });

  // e1 ist im Mitarbeiterbereich der Objektleitung, aber s2 ist kein
  // Objekt der Objektleitung: muss über den Objektfilter verschwinden.
  fx.e1s2Id = await mkEntry(C.admin, {
    employeeId: 'e1', siteId: 's2', title: T('e1-out-site'),
    text: 'Eintrag an einem Objekt außerhalb des Bereichs.', occurredAt: at(2)
  });
  fx.e2Id = await mkEntry(C.admin, {
    employeeId: 'e2', siteId: 's1', title: T('e2-in'),
    text: 'Berechtigter Eintrag im Objekt und bei berechtigtem Mitarbeiter.', occurredAt: at(3)
  });
  fx.e4Id = await mkEntry(C.admin, {
    employeeId: 'e4', siteId: 's1', title: T('e4-in'),
    text: 'Berechtigter Eintrag im Objekt und bei berechtigtem Mitarbeiter.', occurredAt: at(4)
  });
  fx.e1s1Id = await mkEntry(C.admin, {
    employeeId: 'e1', siteId: 's1', title: T('e1-own'),
    text: 'Eigener Eintrag des Mitarbeiters im Objekt.', occurredAt: at(5)
  });

  fx.e3Attach = await attachAs(C.admin, fx.e3Id, 'e3.png');
  fx.e1s2Attach = await attachAs(C.admin, fx.e1s2Id, 'e1s2.png');
  fx.e2Attach = await attachAs(C.admin, fx.e2Id, 'e2.png');
  fx.e4Attach = await attachAs(C.admin, fx.e4Id, 'e4.png');
  fx.e1Attach = await attachAs(C.admin, fx.e1s1Id, 'e1.png');

  // Anhänge anderer Entity-Typen sind nicht über den Wachbuch-Endpunkt abrufbar.
  fx.eventAttach = await h.insertEventAttachment(
    env, path.join(env.storage, 'wachbuch'), 'event', 'ev-1'
  );
});

test.after(async () => {
  if (!env) return;
  await env.stop();
  await h.dropDatabase(env.ownerUrl, env.dbUrl).catch(() => {});
});

// ---------------------------------------------------------------------------
// Objektleitung
// ---------------------------------------------------------------------------

test('Objektleitung: Liste respektiert Objekt- und Mitarbeiterbereich', async () => {
  const res = await C.lead.get('/api/wachbuch/entries?limit=200');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const expected = await leadScopeIds();
  expectIds(idsFromResponse(res.body), expected, 'Listeninhalt weicht vom Berechtigungsbereich ab');
  assert.equal(res.body.total, expected.size, 'total weicht vom Berechtigungsbereich ab');
  assert.ok(!idsFromResponse(res.body).has(fx.e3Id), 'Eintrag fremden Mitarbeiters ist sichtbar');
  assert.ok(!idsFromResponse(res.body).has(fx.e1s2Id), 'Eintrag außerhalb des Objektbereichs ist sichtbar');
  assert.ok(!res.text.includes(T('e3-out')), 'Titel fremden Eintrags im Antworttext');
  assert.ok(!res.text.includes(T('e1-out-site')), 'Titel fremden Objektbereichs im Antworttext');
});

test('Objektleitung: Filter und Pagination umgehen die Berechtigungen nicht', async () => {
  const expected = await leadScopeIds();

  // Pagination: Seiten sind disjunkt und zusammen vollständig; total bleibt
  // die Gesamtzahl berechtigter Einträge, nicht die Seitengröße.
  const seen = new Set();
  let offset = 0;
  let pages = 0;
  while (offset < expected.size) {
    const res = await C.lead.get(`/api/wachbuch/entries?limit=2&offset=${offset}&siteId=${LEAD_SITE}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.total, expected.size, 'total unterscheidet sich bei Pagination');
    const pageIds = idsFromResponse(res.body);
    for (const id of pageIds) assert.ok(expected.has(id), `Seiteninhalt enthält unerlaubten Eintrag ${id}`);
    for (const id of pageIds) assert.ok(!seen.has(id), 'Eintrag mehrfach in der Pagination');
    for (const id of pageIds) seen.add(id);
    pages += 1;
    if (pageIds.size < 2) break;
    offset += 2;
  }
  expectIds(seen, expected, 'Pagination deckt den berechtigten Bereich nicht vollständig ab');
  assert.ok(pages >= 1);

  // Mitarbeiterfilter außerhalb des Bereichs: leere Ergebnismenge, kein 500er.
  const foreignEmployee = await C.lead.get('/api/wachbuch/entries?employeeId=e3&limit=200');
  assert.equal(foreignEmployee.status, 200);
  assert.equal(foreignEmployee.body.total, 0);
  assert.equal(foreignEmployee.body.entries.length, 0);

  // Objekttfilter außerhalb des Bereichs: auch mit in-scope Mitarbeiter.
  const foreignSite = await C.lead.get('/api/wachbuch/entries?siteId=s2&limit=200');
  assert.equal(foreignSite.status, 200);
  assert.equal(foreignSite.body.total, 0);
  assert.equal(foreignSite.body.entries.length, 0);

  // Kombination aus fremdem Mitarbeiter und eigenem Objekt.
  const both = await C.lead.get('/api/wachbuch/entries?siteId=s1&employeeId=e3&limit=200');
  assert.equal(both.status, 200);
  assert.equal(both.body.total, 0);

  // In-scope Mitarbeiterfilter funktioniert weiterhin.
  const e1Scoped = await C.lead.get('/api/wachbuch/entries?employeeId=e1&siteId=s1&limit=200');
  assert.equal(e1Scoped.status, 200);
  expectIds(idsFromResponse(e1Scoped.body), await ids('e.employee_id = $1 AND e.site_id = $2', ['e1', LEAD_SITE]),
    'Filter employeeId=e1&siteId=s1');

  // Suche nach fremden Titeln liefert nichts; bekannter eigener Titel trifft.
  const searchForeign = await C.lead.get(`/api/wachbuch/entries?q=${encodeURIComponent(T('e3-out'))}&limit=200`);
  assert.equal(searchForeign.status, 200);
  assert.equal(searchForeign.body.total, 0, 'Suche findet fremden Eintrag');
  const searchOwn = await C.lead.get(`/api/wachbuch/entries?q=${encodeURIComponent(T('e2-in'))}&limit=200`);
  assert.equal(searchOwn.status, 200);
  assert.ok(searchOwn.body.entries.some((e) => e.id === fx.e2Id), 'Suche findet eigenen Eintrag nicht');

  // Statusfilter: die Teilmengen bilden den berechtigten Bereich partitioniert.
  for (const status of ['active', 'amended', 'cancelled']) {
    const res = await C.lead.get(`/api/wachbuch/entries?status=${status}&limit=200`);
    assert.equal(res.status, 200);
    const expectedStatus = new Set((await env.db.query(
      'SELECT id FROM wachbuch_entries e WHERE e.site_id = ANY($1) AND e.employee_id = ANY($2) AND e.status = $3',
      [[LEAD_SITE], LEAD_EMPLOYEES, status]
    )).rows.map((r) => r.id));
    expectIds(idsFromResponse(res.body), expectedStatus, `Statusfilter ${status}`);
  }
});

test('Objektleitung: Direkter Zugriff fremder Einträge/Anhänge/Revisionen verweigert', async () => {
  const foreign = await C.lead.get(`/api/wachbuch/entries/${fx.e3Id}`);
  assert.equal(foreign.status, 404, `Fremder Eintrag war lesbar (${foreign.status})`);
  assert.ok(!foreign.text.includes(T('e3-out')), 'Titel fremden Eintrags in der Fehlerantwort');
  assert.ok(!foreign.text.includes('Jonas Richter'), 'Mitarbeitername fremden Eintrags in der Fehlerantwort');
  assert.ok(!foreign.text.includes(fx.e3Attach), 'Anhangs-ID fremden Eintrags in der Fehlerantwort');

  const foreignAttachments = await C.lead.get(`/api/wachbuch/entries/${fx.e3Id}/attachments`);
  assert.equal(foreignAttachments.status, 404, 'Fremde Anhänge wurden aufgelistet');

  const downloadForeign = await C.lead.get(`/api/wachbuch/attachments/${fx.e3Attach}/download`);
  assert.equal(downloadForeign.status, 404, 'Fremder Anhang wurde heruntergeladen');

  const amend = await C.lead.post(`/api/wachbuch/entries/${fx.e3Id}/amend`, {
    reason: 'Unberechtigtes Nachtragen', title: 'Hijack', text: 'Hijack'
  });
  assert.equal(amend.status, 404, 'Fremder Eintrag war nachträg bearbeitbar');
  const cancel = await C.lead.post(`/api/wachbuch/entries/${fx.e3Id}/cancel`, { reason: 'Unberechtigte Stornierung' });
  assert.equal(cancel.status, 404, 'Fremder Eintrag war stornierbar');
  const upload = await C.lead.attach(fx.e3Id, h.PNG_1PX, 'hack.png');
  assert.equal(upload.status, 404, 'Fremdem Eintrag konnte ein Anhang angehängt werden');

  // Objekt außerhalb des Bereichs, Mitarbeiter innerhalb des Bereichs.
  const foreignSiteEntry = await C.lead.get(`/api/wachbuch/entries/${fx.e1s2Id}`);
  assert.equal(foreignSiteEntry.status, 404, 'Eintrag außerhalb des Objektbereichs war lesbar');
  const foreignSiteDownload = await C.lead.get(`/api/wachbuch/attachments/${fx.e1s2Attach}/download`);
  assert.equal(foreignSiteDownload.status, 404, 'Anhang außerhalb des Objektbereichs wurde heruntergeladen');

  // Nicht-Entität-Anhang ist über diesen Endpunkt nicht abrufbar.
  const eventAttachment = await C.lead.get(`/api/wachbuch/attachments/${fx.eventAttach}/download`);
  assert.equal(eventAttachment.status, 404, 'Nicht-Entität-Anhang war über den Wachbuch-Endpunkt abrufbar');

  // Fehlende/Manipulierte IDs und SQL-Injection im Filter.
  const malformed = await C.lead.get('/api/wachbuch/entries/not-a-uuid');
  assert.equal(malformed.status, 404);
  assert.ok(!malformed.text.includes(T('e3-out')));
  const injectionEmployee = await C.lead.get("/api/wachbuch/entries?employeeId=e3' OR '1'='1&limit=200");
  assert.equal(injectionEmployee.status, 200);
  assert.equal(injectionEmployee.body.total, 0, 'SQL-Injection im Mitarbeiterfilter umging die Berechtigungen');
  const injectionSite = await C.lead.get("/api/wachbuch/entries?siteId=s1' OR '1'='1&limit=200");
  assert.equal(injectionSite.status, 200);
  assert.equal(injectionSite.body.total, 0, 'SQL-Injection im Objektfilter umging die Berechtigungen');
  const injectionQ = await C.lead.get("/api/wachbuch/entries?q=' OR 1=1--&limit=200");
  assert.equal(injectionQ.status, 200);
  assert.equal(injectionQ.body.total, 0, 'SQL-Injection in der Suche lieferte alle Einträge');
});

test('Objektleitung: Meta-Daten nur im Bereich (Mitarbeiter, Schichten, Objekte)', async () => {
  const res = await C.lead.get('/api/wachbuch/meta');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const meta = res.body;

  assert.deepEqual(meta.employees.map((e) => e.id).sort(), [...LEAD_EMPLOYEES].sort(),
    'Meta-Mitarbeiter weichen vom Bereich ab');
  assert.deepEqual(meta.sites.map((s) => s.id), [LEAD_SITE], 'Meta-Objekte weichen vom Bereich ab');
  assert.ok(meta.shifts.length > 0, 'Meta-Schichten sind leer');
  for (const shift of meta.shifts) {
    assert.ok(LEAD_EMPLOYEES.includes(shift.employee_id), `Schicht von fremdem Mitarbeiter in Meta: ${shift.employee_id}`);
    assert.equal(shift.site_id, LEAD_SITE, `Schicht außerhalb des Objektbereichs in Meta: ${shift.site_id}`);
  }
  assert.ok(!meta.shifts.some((s) => s.employee_id === 'e3' && s.date === '2027-01-15'),
    'Zukünftige Schicht fremden Mitarbeiters in Meta');
  assert.ok(!meta.employees.some((e) => ['e3', 'e5', 'e6'].includes(e.id)),
    'Fremde Mitarbeiter in Meta');
  assert.deepEqual(meta.scope.siteIds, [LEAD_SITE]);
  assert.deepEqual([...meta.scope.employeeIds].sort(), [...LEAD_EMPLOYEES].sort());
});

test('Objektleitung: Objektzuordnungen und Issues bleiben im Bereich', async () => {
  // In-scope Mitarbeiter, aber Objekt außerhalb: abgelehnt, nicht aufgelöst.
  const crossSite = await C.lead.get('/api/wachbuch/object-assignments?employeeId=e1&siteId=s2');
  assert.equal(crossSite.status, 403, 'Objektzuordnung außerhalb des Objektbereichs war abrufbar');

  // Ohne Objektfilter dürfen nur in-scope Objekte angezeigt werden.
  const ownSites = await C.lead.get('/api/wachbuch/object-assignments?employeeId=e1');
  assert.equal(ownSites.status, 200);
  assert.ok(ownSites.body.active.every((a) => a.siteId === LEAD_SITE), 'Objektzuordnung außerhalb des Bereichs in active');
  assert.equal(ownSites.body.resolved.siteId, LEAD_SITE, 'Auflösung außerhalb des Objektbereichs');
  assert.ok(!JSON.stringify(ownSites.body).includes('"s2"'), 's2 in der Objektzuordnungs-Antwort');

  // Fremder Mitarbeiter: abgelehnt.
  const foreignEmployee = await C.lead.get('/api/wachbuch/object-assignments?employeeId=e3');
  assert.equal(foreignEmployee.status, 403, 'Objektzuordnung fremden Mitarbeiters war abrufbar');

  // In-scope Mitarbeiter/Objekt: funktioniert.
  const ownEmployee = await C.lead.get('/api/wachbuch/object-assignments?employeeId=e2&siteId=s1');
  assert.equal(ownEmployee.status, 200);
  assert.equal(ownEmployee.body.resolved.siteId, LEAD_SITE);

  // Issues: nur in-scope Mitarbeiter und Objekte; s2 nicht im Ergebnis.
  const issues = await C.lead.get('/api/wachbuch/object-assignment-issues');
  assert.equal(issues.status, 200);
  for (const issue of issues.body.issues) {
    assert.ok(LEAD_EMPLOYEES.includes(issue.employeeId), `Issue für fremden Mitarbeiter: ${issue.employeeId}`);
    for (const site of [...(issue.sites || []), ...(issue.expiredSites || [])]) {
      assert.equal(site.siteId, LEAD_SITE, `Issue mit Objekt außerhalb: ${site.siteId}`);
    }
  }
  assert.ok(!issues.body.issues.some((i) => ['e3', 'e5', 'e6'].includes(i.employeeId)), 'Issue für fremden Mitarbeiter');
  const e1Issue = issues.body.issues.find((i) => i.employeeId === 'e1');
  if (e1Issue) assert.ok(e1Issue.sites.every((s) => s.siteId === LEAD_SITE), 's2 im Issue von e1');

  // Mitarbeiter: fremder Mitarbeiter verweigert, eigenes funktioniert.
  const empForeign = await C.employee.get('/api/wachbuch/object-assignments?employeeId=e3');
  assert.equal(empForeign.status, 403);
  const empOwn = await C.employee.get('/api/wachbuch/object-assignments?employeeId=e1');
  assert.equal(empOwn.status, 200);
  assert.deepEqual(empOwn.body.active.map((a) => a.siteId).sort(), ['s1', 's2']);

  // Administratoren/Geschäftsführung: vollständiger Zugriff.
  const adminCross = await C.admin.get('/api/wachbuch/object-assignments?employeeId=e1&siteId=s2');
  assert.equal(adminCross.status, 200);
  assert.equal(adminCross.body.resolved.siteId, 's2');
  const mgmtCross = await C.management.get('/api/wachbuch/object-assignments?employeeId=e1&siteId=s2');
  assert.equal(mgmtCross.status, 200);
  assert.equal(mgmtCross.body.resolved.siteId, 's2');
});

test('Objektleitung: Anlegen/Ändern im Bereich, Fremdes verweigert', async () => {
  // Positiv: eigenes Objekt und berechtigter Mitarbeiter.
  const created = await mkEntry(C.lead, {
    employeeId: 'e2', siteId: 's1', title: T('e2-lead-created'),
    text: 'Vom Objekt verantwortlicher Eintrag.', occurredAt: new Date(Date.now() - 10 * 60000).toISOString()
  });
  assert.ok(created.startsWith('wb-'));

  // Negativ: Mitarbeiter im Bereich, Objekt außerhalb.
  const crossSite = await C.lead.post('/api/wachbuch/entries', {
    employeeId: 'e1', siteId: 's2', categoryId: 'cat-vorfall', entryType: 'vorfall',
    title: T('lead-cross-site'), text: 'Sollte abgelehnt werden.',
    occurredAt: new Date(Date.now() - 12 * 60000).toISOString(), source: 'web'
  });
  assert.equal(crossSite.status, 403, 'Objektleitung konnte an fremdem Objekt anlegen');
  assert.equal(crossSite.body.error.code, 'site_not_in_scope');

  // Negativ: Objekt im Bereich, Mitarbeiter außerhalb (Zuordnung entfernt).
  const crossEmployee = await C.lead.post('/api/wachbuch/entries', {
    employeeId: 'e3', siteId: 's1', categoryId: 'cat-vorfall', entryType: 'vorfall',
    title: T('lead-cross-employee'), text: 'Sollte abgelehnt werden.',
    occurredAt: new Date(Date.now() - 13 * 60000).toISOString(), source: 'web'
  });
  assert.equal(crossEmployee.status, 403, 'Objektleitung konnte für fremden Mitarbeiter anlegen');

  // Positiv: Nachtragen/Stornieren im Bereich.
  const amended = await C.lead.post(`/api/wachbuch/entries/${fx.e2Id}/amend`, {
    reason: 'Nachtragen durch Objektleitung', title: T('e2-amended'), text: 'Geänderter Text.'
  });
  assert.equal(amended.status, 200, `Nachtragen im Bereich fehlgeschlagen: ${amended.status}`);
  assert.equal(amended.body.entry.revision, 2);
  assert.equal(amended.body.entry.title, T('e2-amended'));
  const e2After = await C.lead.get(`/api/wachbuch/entries/${fx.e2Id}`);
  assert.equal(e2After.status, 200);
  assert.equal(e2After.body.entry.revision, 2);
  assert.ok(e2After.body.revisions.length >= 1, 'Revision im Nachtragen-Ergebnis nicht abrufbar');

  const cancelled = await C.lead.post(`/api/wachbuch/entries/${fx.e4Id}/cancel`, {
    reason: 'Stornierung durch Objektleitung'
  });
  assert.equal(cancelled.status, 200, `Stornierung im Bereich fehlgeschlagen: ${cancelled.status}`);
  assert.equal(cancelled.body.entry.status, 'cancelled');

  // Negativ: fremde Einträge sind auch für Nachtragen/Stornieren gesperrt.
  const amendForeign = await C.lead.post(`/api/wachbuch/entries/${fx.e3Id}/amend`, {
    reason: 'Unberechtigt', title: 'X', text: 'Y'
  });
  assert.equal(amendForeign.status, 404);
  const cancelForeign = await C.lead.post(`/api/wachbuch/entries/${fx.e1s2Id}/cancel`, { reason: 'Unberechtigt' });
  assert.equal(cancelForeign.status, 404);

  // Der neue Eintrag ist für die Objektleitung sichtbar und für niemanden sonst surreptitios.
  const list = await C.lead.get('/api/wachbuch/entries?limit=200');
  assert.ok(list.body.entries.some((e) => e.id === created), 'Eintrag der Objektleitung nicht in der Liste');
});

// ---------------------------------------------------------------------------
// Mitarbeiter
// ---------------------------------------------------------------------------

test('Mitarbeiter: eigene Einträge nutzbar, fremde gesperrt', async () => {
  const res = await C.employee.get('/api/wachbuch/entries?limit=200');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const expected = await ownIds('e1');
  expectIds(idsFromResponse(res.body), expected, 'Mitarbeiter-Liste weicht vom eigenen Bereich ab');
  const ids = idsFromResponse(res.body);
  assert.ok(!ids.has(fx.e3Id), 'Mitarbeiter sieht fremden Eintrag');
  assert.ok(!ids.has(fx.e2Id), 'Mitarbeiter sieht fremden Eintrag');
  assert.ok(!ids.has(fx.e4Id), 'Mitarbeiter sieht fremden Eintrag');
  // Der E1-Eintrag an s2 ist eigener Daten: muss sichtbar bleiben.
  assert.ok(ids.has(fx.e1s2Id), 'Eigener Eintrag an s2 nicht sichtbar');

  // Direktfremde Einträge/Anhänge/Ändern.
  for (const id of [fx.e3Id, fx.e2Id, fx.e4Id]) {
    const get = await C.employee.get(`/api/wachbuch/entries/${id}`);
    assert.equal(get.status, 404, `Fremder Eintrag ${id} war lesbar`);
    const attachments = await C.employee.get(`/api/wachbuch/entries/${id}/attachments`);
    assert.equal(attachments.status, 404, `Fremde Anhänge zu ${id} waren aufgelistet`);
    const amend = await C.employee.post(`/api/wachbuch/entries/${id}/amend`, { reason: 'Unrecht', title: 'X', text: 'Y' });
    assert.equal(amend.status, 404, `Fremder Eintrag ${id} war nachtragbar`);
    const cancel = await C.employee.post(`/api/wachbuch/entries/${id}/cancel`, { reason: 'Unrecht' });
    assert.equal(cancel.status, 404, `Fremder Eintrag ${id} war stornierbar`);
    const upload = await C.employee.attach(id, h.PNG_1PX, 'hack.png');
    assert.equal(upload.status, 404, `Anhang zu fremdem Eintrag ${id} wurde erlaubt`);
  }

  // Eigenes Eintrag an s2 bleibt vollständig nutzbar.
  const ownForeignSite = await C.employee.get(`/api/wachbuch/entries/${fx.e1s2Id}`);
  assert.equal(ownForeignSite.status, 200, 'Eigener Eintrag an s2 nicht lesbar');
  const ownForeignSiteDownload = await C.employee.get(`/api/wachbuch/attachments/${fx.e1s2Attach}/download`);
  assert.equal(ownForeignSiteDownload.status, 200, 'Eigener Anhang an s2 nicht herunterladbar');

  // Anlegen: fremde Mitarbeiter/Objekte verweigert, eigenes erlaubt.
  const createForeignEmployee = await C.employee.post('/api/wachbuch/entries', {
    employeeId: 'e3', siteId: 's1', categoryId: 'cat-vorfall', entryType: 'vorfall',
    title: T('emp-cross-employee'), text: 'Sollte abgelehnt werden.',
    occurredAt: new Date(Date.now() - 20 * 60000).toISOString(), source: 'web'
  });
  assert.ok([403, 422].includes(createForeignEmployee.status), 'Mitarbeiter konnte für fremden Mitarbeiter anlegen');
  const createForeignSite = await C.employee.post('/api/wachbuch/entries', {
    employeeId: 'e1', siteId: 's3', categoryId: 'cat-vorfall', entryType: 'vorfall',
    title: T('emp-cross-site'), text: 'Sollte abgelehnt werden.',
    occurredAt: new Date(Date.now() - 21 * 60000).toISOString(), source: 'web'
  });
  assert.ok([403, 422].includes(createForeignSite.status), 'Mitarbeiter konnte an einem nicht zugeordneten Objekt anlegen');

  const ownCreated = await mkEntry(C.employee, {
    employeeId: 'e1', siteId: 's1', title: T('e1-own-created'),
    text: 'Eigenen Eintrag angelegt.', occurredAt: new Date(Date.now() - 22 * 60000).toISOString()
  });
  assert.ok(ownCreated.startsWith('wb-'));

  // Meta: nur eigene Mitarbeiter/Objekte/Schichten.
  const meta = await C.employee.get('/api/wachbuch/meta');
  assert.equal(meta.status, 200);
  assert.deepEqual(meta.body.employees.map((e) => e.id), ['e1']);
  assert.deepEqual(meta.body.sites.map((s) => s.id).sort(), ['s1', 's2']);
  assert.ok(meta.body.shifts.length > 0);
  assert.ok(meta.body.shifts.every((s) => s.employee_id === 'e1'), 'Meta-Schicht eines fremden Mitarbeiters');
  assert.ok(!meta.body.shifts.some((s) => ['e2', 'e3', 'e4'].includes(s.employee_id)), 'Fremde Schichten in Meta');
});

test('Mitarbeiter: Revisionen/Anhänge nur für eigene Einträge', async () => {
  // e3 (anderer Mitarbeiter) besitzt seinen Eintrag trotz Objektleitung-Sperre.
  const own3 = await C.employee3.get(`/api/wachbuch/entries/${fx.e3Id}`);
  assert.equal(own3.status, 200, 'Eigener Eintrag von e3 nicht lesbar');
  assert.equal(own3.body.entry.employee_id, 'e3');
  const amend3 = await C.employee3.post(`/api/wachbuch/entries/${fx.e3Id}/amend`, {
    reason: 'Eigenes Nachtragen', title: T('e3-own-amended'), text: 'Von e3 geändert.'
  });
  assert.equal(amend3.status, 200, 'Eigener Eintrag von e3 nicht nachtragbar');
  assert.ok(amend3.body.entry.revision >= 2);
  const own3After = await C.employee3.get(`/api/wachbuch/entries/${fx.e3Id}`);
  assert.equal(own3After.status, 200);
  assert.ok(own3After.body.revisions.length >= 1, 'Revisionen eigener Eintrag nicht abrufbar');
  assert.ok(own3After.body.revisions.some((r) => (r.after || {}).title === T('e3-own-amended')),
    'Änderung in den Revisionen nicht sichtbar');

  // e3 kann fremde Einträge/Anhänge nicht erreichen.
  for (const id of [fx.e1s1Id, fx.e2Id, fx.e4Id, fx.e1s2Id]) {
    const get = await C.employee3.get(`/api/wachbuch/entries/${id}`);
    assert.equal(get.status, 404, `e3 konnte fremden Eintrag ${id} lesen`);
  }
  for (const attachmentId of [fx.e1s2Attach, fx.e2Attach, fx.e4Attach, fx.e1Attach]) {
    const download = await C.employee3.get(`/api/wachbuch/attachments/${attachmentId}/download`);
    assert.equal(download.status, 404, 'e3 konnte fremden Anhang herunterladen');
  }
  const own3Download = await C.employee3.get(`/api/wachbuch/attachments/${fx.e3Attach}/download`);
  assert.equal(own3Download.status, 200, 'Eigener Anhang von e3 nicht herunterladbar');
  const own3List = await C.employee3.get(`/api/wachbuch/entries/${fx.e3Id}/attachments`);
  assert.equal(own3List.status, 200);
  assert.ok(own3List.body.attachments.some((a) => a.id === fx.e3Attach), 'Eigene Anhänge nicht aufgelistet');

  // Die Objektleitung sieht den nachträg geänderten e3-Eintrag weiterhin nicht.
  const leadStill = await C.lead.get(`/api/wachbuch/entries/${fx.e3Id}`);
  assert.equal(leadStill.status, 404, 'Objektleitung konnte nachgeänderte fremde Revision lesen');

  // e3 kann eigene Einträge an s2 anlegen (e3 hat s2).
  const created3 = await mkEntry(C.employee3, {
    employeeId: 'e3', siteId: 's2', title: T('e3-own-created'),
    text: 'Eigener Eintrag von e3.', occurredAt: new Date(Date.now() - 30 * 60000).toISOString()
  });
  assert.ok(created3.startsWith('wb-'));
  const list3 = await C.employee3.get('/api/wachbuch/entries?limit=200');
  assert.ok(list3.body.entries.some((e) => e.id === created3), 'Eigener Eintrag von e3 nicht in der Liste');
});

// ---------------------------------------------------------------------------
// Administrator / Geschäftsführung
// ---------------------------------------------------------------------------

test('Administrator und Geschäftsführung: vollständiger Zugriff und Audit', async () => {
  for (const [client, label] of [[C.admin, 'admin'], [C.management, 'gf']]) {
    const res = await client.get('/api/wachbuch/entries?limit=200');
    assert.equal(res.status, 200, `${label}: Liste nicht abrufbar`);
    assert.equal(res.body.total, (await allIds()).size, `${label}: total weicht von allen Einträgen ab`);
    const ids = idsFromResponse(res.body);
    assert.ok(ids.has(fx.e3Id), `${label}: fremder (für Objektleitung) Eintrag nicht sichtbar`);
    assert.ok(ids.has(fx.e1s2Id), `${label}: Eintrag an fremdem Objekt nicht sichtbar`);
    assert.ok(ids.has(fx.e2Id) && ids.has(fx.e4Id) && ids.has(fx.e1s1Id), `${label}: berechtigte Einträge fehlen`);

    const attachByEntry = {
      [fx.e3Id]: fx.e3Attach, [fx.e1s2Id]: fx.e1s2Attach, [fx.e2Id]: fx.e2Attach,
      [fx.e4Id]: fx.e4Attach, [fx.e1s1Id]: fx.e1Attach
    };
    for (const [id, attachmentId] of Object.entries(attachByEntry)) {
      const get = await client.get(`/api/wachbuch/entries/${id}`);
      assert.equal(get.status, 200, `${label}: Eintrag ${id} nicht lesbar`);
      const download = await client.get(`/api/wachbuch/attachments/${attachmentId}/download`);
      assert.equal(download.status, 200, `${label}: Anhang ${id} nicht herunterladbar`);
    }
    // Nicht-Entität-Anhang ist nicht Teil des Wachbuch-Endpunkts (IDOR-Fix).
    const eventDownload = await client.get(`/api/wachbuch/attachments/${fx.eventAttach}/download`);
    assert.equal(eventDownload.status, 404, `${label}: Nicht-Entität-Anhang über den Wachbuch-Endpunkt abrufbar`);

    // Anlegen für beliebige zugeordnete Mitarbeiter/Objekte.
    const created = await mkEntry(client, {
      employeeId: 'e3', siteId: 's2', title: T(`${label}-e3-s2-created`),
      text: 'Vollzugriff von Admin/Geschäftsführung.', occurredAt: new Date(Date.now() - 40 * 60000).toISOString()
    });
    const getCreated = await client.get(`/api/wachbuch/entries/${created}`);
    assert.equal(getCreated.status, 200, `${label}: eigener Vollzugriff-Eintrag nicht lesbar`);

    // Audit abrufbar und Kette gültig.
    const audit = await client.get('/api/wachbuch/audit?limit=200');
    assert.equal(audit.status, 200, `${label}: Audit nicht abrufbar`);
    assert.ok(audit.body.count > 0, `${label}: Audit leer`);
    const verify = await client.post('/api/wachbuch/audit/verify', { limit: 1000 });
    assert.equal(verify.status, 200, `${label}: Audit-Verifikation nicht abrufbar`);
    assert.equal(verify.body.ok, true, `${label}: Audit-Kette ungültig`);
    assert.ok(verify.body.checked > 0, `${label}: Audit nicht geprüft`);
  }

  // Dispatcher ist im Wachbuch vollständig, aber nicht auf das Audit berechtigt.
  const dispatcherEntries = await C.dispatcher.get('/api/wachbuch/entries?limit=200');
  assert.equal(dispatcherEntries.status, 200);
  assert.ok(dispatcherEntries.body.total >= (await allIds()).size, 'Dispatcher-Liste unvollständig');
  assert.equal((await C.dispatcher.get('/api/wachbuch/audit')).status, 403, 'Dispatcher hatte Audit-Zugriff');
  assert.equal((await C.dispatcher.post('/api/wachbuch/audit/verify', { limit: 100 })).status, 403, 'Dispatcher hatte Audit-Verifikationszugriff');
});

// ---------------------------------------------------------------------------
// Leerer Bereich / Änderungen während der Sitzung / Nebenläufigkeit
// ---------------------------------------------------------------------------

test('Leerer Berechtigungsbereich: keine leere Fallback-Ausgabe', async () => {
  const list = await C.emptyLead.get('/api/wachbuch/entries?limit=200');
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 0);
  assert.equal(list.body.entries.length, 0);

  const meta = await C.emptyLead.get('/api/wachbuch/meta');
  assert.equal(meta.status, 200);
  assert.equal(meta.body.employees.length, 0);
  assert.equal(meta.body.sites.length, 0);
  assert.equal(meta.body.shifts.length, 0);
  assert.deepEqual(meta.body.scope.siteIds, []);
  assert.deepEqual(meta.body.scope.employeeIds, []);

  for (const id of [fx.e2Id, fx.e3Id, fx.e1s2Id]) {
    assert.equal((await C.emptyLead.get(`/api/wachbuch/entries/${id}`)).status, 404);
    assert.equal((await C.emptyLead.get(`/api/wachbuch/entries/${id}/attachments`)).status, 404);
    assert.equal((await C.emptyLead.get(`/api/wachbuch/attachments/${id === fx.e2Id ? fx.e2Attach : id === fx.e3Id ? fx.e3Attach : fx.e1s2Attach}/download`)).status, 404);
    assert.equal((await C.emptyLead.post(`/api/wachbuch/entries/${id}/amend`, { reason: 'Unrecht', title: 'X', text: 'Y' })).status, 404);
    assert.equal((await C.emptyLead.post(`/api/wachbuch/entries/${id}/cancel`, { reason: 'Unrecht' })).status, 404);
    assert.equal((await C.emptyLead.attach(id, h.PNG_1PX, 'hack.png')).status, 404);
  }

  assert.equal((await C.emptyLead.get('/api/wachbuch/object-assignments?employeeId=e1')).status, 403);
  assert.equal((await C.emptyLead.get('/api/wachbuch/object-assignment-issues')).status, 200);
  assert.equal((await C.emptyLead.get('/api/wachbuch/object-assignment-issues')).body.count, 0);
  const create = await C.emptyLead.post('/api/wachbuch/entries', {
    employeeId: 'e2', siteId: 's1', categoryId: 'cat-vorfall', entryType: 'vorfall',
    title: T('empty-create'), text: 'Sollte abgelehnt werden.',
    occurredAt: new Date(Date.now() - 45 * 60000).toISOString(), source: 'web'
  });
  assert.equal(create.status, 403, 'Leerer Bereich konnte Eintrag anlegen');
});

test('Berechtigungsänderung während einer Sitzung wird sofort wirksam', async () => {
  const before = await C.lead.get('/api/wachbuch/entries?limit=200');
  assert.equal(before.status, 200);
  assert.ok(before.body.total > 0, 'Vor der Änderung war die Objektleitung nicht bemächtigt');

  try {
    await env.db.query("UPDATE users SET site_ids = '[]'::jsonb WHERE id = 'u3'");
    const after = await C.lead.get('/api/wachbuch/entries?limit=200');
    assert.equal(after.status, 200);
    assert.equal(after.body.total, 0, 'Nach Entzug des Objekts war weiterhin ein Zugriff möglich');
    assert.equal(after.body.entries.length, 0);
    const meta = await C.lead.get('/api/wachbuch/meta');
    assert.equal(meta.body.sites.length, 0);
    assert.equal(meta.body.employees.length, 0);
    assert.equal(meta.body.shifts.length, 0);
    assert.equal((await C.lead.get(`/api/wachbuch/entries/${fx.e2Id}`)).status, 404);
    assert.equal((await C.lead.post('/api/wachbuch/entries', {
      employeeId: 'e2', siteId: 's1', categoryId: 'cat-vorfall', entryType: 'vorfall',
      title: T('changed-scope'), text: 'Sollte abgelehnt werden.',
      occurredAt: new Date(Date.now() - 50 * 60000).toISOString(), source: 'web'
    })).status, 403);
  } finally {
    await env.db.query("UPDATE users SET site_ids = '[\"s1\"]'::jsonb WHERE id = 'u3'");
  }
  const restored = await C.lead.get('/api/wachbuch/entries?limit=200');
  assert.equal(restored.status, 200);
  assert.ok(restored.body.total > 0, 'Nach Wiederherstellung war der Zugriff nicht möglich');
});

test('Nebenläufige Zugriffe: fremde Einträge erscheinen nie', async () => {
  for (let i = 0; i < 10; i += 1) {
    const title = T(`concurrent-${i}`);
    const create = C.admin.post('/api/wachbuch/entries', {
      employeeId: 'e1', siteId: 's2', categoryId: 'cat-vorfall', entryType: 'vorfall',
      title, text: 'Nebenläufiger fremder Eintrag.',
      occurredAt: new Date(Date.now() - (60 + i) * 60000).toISOString(), source: 'web'
    });
    const list = C.lead.get('/api/wachbuch/entries?siteId=s1&limit=200');
    const [createRes, listRes] = await Promise.all([create, list]);
    assert.equal(createRes.status, 201, 'Nebenläufiger Anlegen fehlgeschlagen');
    assert.equal(listRes.status, 200);
    assert.ok(!listRes.body.entries.some((e) => e.id === createRes.body.entry.id),
      `Fremder Eintrag in nebenläufiger Liste sichtbar (Runde ${i})`);
    const expected = await leadScopeIds();
    assert.equal(listRes.body.total, expected.size, 'total bei nebenläufiger Anlage inkonsistent');
  }
});