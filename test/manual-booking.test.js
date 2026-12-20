const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const router = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'),
  'utf8'
);
const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('management, admin, dispatcher and site lead can book an event manually', () => {
  const start = router.indexOf("router.post('/events/manual'");
  const route = router.slice(start, router.indexOf("router.post('/terminal/sync/batch'", start));
  assert.match(route, /\[\x27management\x27, \x27admin\x27, \x27dispatcher\x27, \x27site_lead\x27\]/);
  assert.match(route, /manual_entry/);
});

test('a manual booking records who did it and why', () => {
  const start = router.indexOf("router.post('/events/manual'");
  const route = router.slice(start, router.indexOf("router.post('/terminal/sync/batch'", start));
  assert.match(route, /manualReason/);
  // The acting user is written to the audit log with the reason.
  assert.match(route, /time_tracking_event_manual/);
  assert.match(route, /req\.session\.user_id/);
  // The reason must be mandatory.
  assert.match(route, /!manualReason[\s\S]{0,160}status\(400\)/);
});

test('a manual booking is scoped to the site lead object area', () => {
  const start = router.indexOf("router.post('/events/manual'");
  const route = router.slice(start, router.indexOf("router.post('/terminal/sync/batch'", start));
  assert.match(route, /site_lead/);
  assert.match(route, /siteIds/);
  assert.match(route, /403/);
});

test('the reason is never printed on the timesheet', () => {
  // The PDF only prints summary fields; manual reasons stay in the system.
  const pdf = router.slice(router.indexOf("router.get('/reports/export.pdf'"), router.indexOf("router.get('/reports/export.csv'"));
  assert.doesNotMatch(pdf, /manualReason|manual_reason|created_by/);
});

test('the admin UI offers the manual booking form', () => {
  assert.match(app, /data-action="manual-time-event"/);
  assert.match(app, /f-manual-reason/);
  assert.match(app, /f-manual-employee/);
  // The object must be selectable and is sent to the server.
  assert.match(app, /f-manual-site/);
  assert.match(app, /siteId:v\.siteId/);
});
