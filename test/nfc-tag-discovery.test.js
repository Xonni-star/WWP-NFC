const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repo = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(repo, 'public', 'main-app.js'), 'utf8');
const activity = fs.readFileSync(
  path.join(repo, 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking', 'MainActivity.kt'),
  'utf8'
);
const api = fs.readFileSync(
  path.join(repo, 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking', 'api', 'TimeTrackingApi.kt'),
  'utf8'
);

test('Android reports only unregistered or unassigned NFC UIDs to the authenticated discovery route without exposing the UID on screen', () => {
  assert.match(activity, /tag_not_found/);
  assert.match(activity, /tag_employee_required/);
  assert.match(activity, /logNfcDiscovery\(tagId\)/);
  assert.match(api, /terminal\/nfc\/discover/);
  assert.doesNotMatch(activity, /UID: \$tagId/);
});

test('every NFC scan is reported to the discovery log before the booking flow runs', () => {
  const scanHandler = activity.slice(activity.indexOf('private fun handleTag'), activity.indexOf('private fun terminalActionLabel'));
  const logCall = scanHandler.indexOf('logNfcDiscovery(tagId)');
  const resolveCall = scanHandler.indexOf('resolveTag(tagId)');
  assert.ok(logCall >= 0 && resolveCall >= 0 && logCall < resolveCall, 'discovery must be logged before resolve');
  assert.match(scanHandler, /tag_already_assigned/);
  assert.match(scanHandler, /tag_site_mismatch/);
});

test('shift queries select the label from the JSONB data column that actually stores it', () => {
  const router = fs.readFileSync(path.join(repo, 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  const shiftSelects = router.match(/SELECT id,site_id,date,start_time,end_time,employee_id[^\n]*/g) || [];
  assert.ok(shiftSelects.length >= 2);
  for (const select of shiftSelects) {
    assert.match(select, /data->>\$\$label\$\$ AS label/);
    assert.doesNotMatch(select, /employee_id,label$/);
  }
});

test('the discovery endpoint aggregates every badge sighting through one helper', () => {
  const router = fs.readFileSync(path.join(repo, 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  const discover = router.slice(router.indexOf("router.post('/terminal/nfc/discover'"), router.indexOf("router.post('/terminal/resolve'"));
  assert.doesNotMatch(discover, /tag_already_assigned/);
  assert.match(discover, /recordTagSighting\(client, tagId, device\)/);
  assert.match(discover, /employeeAssigned: Boolean\(registered\.rows\[0\]\?\.employee_id\)/);
});

test('admin time-tracking view renders the NFC UID discovery log with registration state', () => {
  assert.match(app, /tagDiscoveries/);
  assert.match(app, /NFC-Ausweis-Scan-Log/);
  assert.match(app, /tag_id/);
  assert.match(app, /scan_count/);
  assert.match(app, /register-discovered-tag/);
});

test('the employee list itself shows the NFC badge UID next to each employee', () => {
  const employeesPage = app.slice(app.indexOf('function employees()'), app.indexOf('function users()'));
  assert.match(employeesPage, /<th>NFC-AUSWEIS<\/th>/);
  assert.match(employeesPage, /state\.timeTracking\?\.tags/);
  assert.match(employeesPage, /badge\.id/);
});

test('Android terminal offers explicit Kommen/Gehen selection before scanning', () => {
  const layout = fs.readFileSync(
    path.join(repo, 'android', 'app', 'src', 'main', 'res', 'layout', 'activity_main.xml'),
    'utf8'
  );
  assert.match(layout, /android:id="@\+id\/checkInButton"[\s\S]*?android:text="Kommen"/);
  assert.match(layout, /android:id="@\+id\/checkOutButton"[\s\S]*?android:text="Gehen"/);
  assert.match(activity, /pendingRequestedAction/);
  assert.match(activity, /val requestedAction = pendingRequestedAction/);
  assert.match(activity, /submitTerminalEvent\(payload, requestedAction\)/);
  assert.match(api, /requestedAction/);
});

test('the terminal offers separate Pause start/end buttons and never books without an explicit choice', () => {
  const layout = fs.readFileSync(
    path.join(repo, 'android', 'app', 'src', 'main', 'res', 'layout', 'activity_main.xml'),
    'utf8'
  );
  // Zwei getrennte Knöpfe nebeneinander, mehrzeilig beschriftet.
  assert.match(layout, /android:id="@\+id\/breakStartButton"[\s\S]*?android:text="Pause gehen"/);
  assert.match(layout, /android:id="@\+id\/breakEndButton"[\s\S]*?android:text="Aus Pause kommen"/);
  const scanHandler = activity.slice(activity.indexOf('private fun handleTag'), activity.indexOf('private fun terminalActionLabel'));
  // The scan must abort before submitting when no action was selected.
  const guard = scanHandler.indexOf('pendingRequestedAction == null');
  const submit = scanHandler.indexOf('submitTerminalEvent');
  assert.ok(guard >= 0, 'handleTag must check for a missing selection');
  assert.ok(guard < submit, 'the guard must run before the booking is submitted');
  assert.match(scanHandler, /Bitte zuerst/);
});

test('a discovery whose tag is registered under any letter case is never shown as unregistered', () => {
  assert.match(app, /!d\.registered\?'Noch nicht registriert'/);
  assert.match(app, /String\(t\.id\)\.toUpperCase\(\)===String\(d\.tag_id\)\.toUpperCase\(\)/);
});

test('the scan log marks an assigned UID as done instead of leaving it pending forever', () => {
  assert.match(app, /const decided=Boolean\(d\.employee_id\)/);
  assert.match(app, /decided\?pill\('Erledigt','green'\):pill\('Offen','orange'\)/);
  assert.match(app, /Zuordnung ändern/);
});

test('employee form accepts a typed NFC UID and persists it through the tag API', () => {
  assert.match(app, /<input id="f-nfcTagId" name="nfcTagId"/);
  assert.doesNotMatch(app, /<input id="f-nfcTagId" name="nfcTagId" type="hidden"/);
  const employeeSave = app.slice(app.indexOf("modalMode?.type==='employee'"), app.indexOf("modalMode?.type==='user'"));
  assert.match(employeeSave, /method:'PATCH'[\s\S]*?employeeId:obj\.id/);
  assert.match(employeeSave, /method:'POST'[\s\S]*?id:requestedTagId/);
  assert.match(employeeSave, /#nfcAssignmentStatus/);
  assert.match(app, /await submitForm\(e\.target\)/);
});

test('NFC UID input is canonicalised to upper case before registration', () => {
  assert.match(app, /String\(v\.id\|\|''\)\.trim\(\)\.toUpperCase\(\)/);
  const router = fs.readFileSync(path.join(repo, 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
  assert.match(router, /const id = safeText\(req\.body\?\.id, 200\)\.toUpperCase\(\)/);
});

test('custom shift codes like NT and NN are kept verbatim in the matrix rows', () => {
  // shiftCode used to ignore s.code and derive F/S/N/T from the label/start,
  // so both NT and NN collapsed to "N" and one of them disappeared in the
  // deduplicated coverage rows.
  const source = app.slice(app.indexOf('const shiftCode='), app.indexOf('const shiftCode=') + 400);
  assert.match(source, /const custom=String\(s\.code\|\|''\)\.trim\(\)\.toUpperCase\(\)/);
  assert.match(source, /if\(custom\)return custom\.slice\(0,3\)/);
});

test('NFC UID discovery migration is additive and retains first/last scan metadata', () => {
  const migration = fs.readFileSync(path.join(repo, 'db', 'migrations', '008_nfc_tag_discoveries.sql'), 'utf8');
  assert.doesNotMatch(migration, /\b(DROP TABLE|DROP COLUMN|TRUNCATE|DELETE\s+FROM)\b/i);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS time_tracking_tag_discoveries/i);
  assert.match(migration, /tag_id TEXT PRIMARY KEY/i);
  assert.match(migration, /first_seen_at/i);
  assert.match(migration, /last_seen_at/i);
  assert.match(migration, /scan_count/i);
});
