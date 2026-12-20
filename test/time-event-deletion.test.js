'use strict';

// Löschen einzelner Buchungen durch Vorgesetzte.
//
// Regeln, die der Server einhalten muss:
//  - Berechtigung: nur Objektleitung/Verwaltung/Admin/Dispatcher (nicht jeder).
//  - Begründung ist Pflicht – nichts verschwindet spurlos.
//  - Die Buchung, aus der der aktuelle Zustand folgt, darf nicht gelöscht werden.
//  - Abhängige Korrekturen/Quittungen führen zu einer klaren Meldung.
//  - Löschung wird im Audit-Log mit dem vollständigen Datensatz festgehalten.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const router = fs.readFileSync(path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('Server bietet eine Löschroute für Buchungen mit Berechtigungsprüfung', () => {
  const start = router.indexOf("router.delete('/events/:id'");
  assert.ok(start > 0, 'Löschroute fehlt');
  const code = router.slice(start, start + 4000);
  assert.match(code, /authedMutation/);
  for (const role of ['management', 'admin', 'dispatcher', 'site_lead']) {
    assert.ok(code.includes(role), `Rolle ${role} fehlt in der Berechtigung`);
  }
  assert.match(code, /Grund für das Löschen ist erforderlich/);
});

test('Löschen schützt den aktuellen Mitarbeiterzustand', () => {
  const start = router.indexOf("router.delete('/events/:id'");
  const code = router.slice(start, start + 4000);
  assert.match(code, /event_is_latest_state/);
  assert.match(code, /latestEvent\(client, event\.employee_id\)/);
});

test('Löschen meldet abhängige Korrekturen und Quittungen statt eines DB-Fehlers', () => {
  const start = router.indexOf("router.delete('/events/:id'");
  const code = router.slice(start, start + 4000);
  assert.match(code, /time_tracking_event_corrections WHERE event_id=\$1/);
  assert.match(code, /time_tracking_sync_receipts WHERE event_id=\$1/);
  assert.match(code, /event_in_use/);
});

test('Löschen wird mit vollständigem Datensatz und Grund protokolliert', () => {
  const start = router.indexOf("router.delete('/events/:id'");
  const code = router.slice(start, start + 4000);
  assert.match(code, /time_tracking_event_deleted/);
  for (const field of ['employeeId', 'siteId', 'eventType', 'serverTime', 'effectiveTime', 'reason']) {
    assert.ok(code.includes(field), `${field} fehlt im Audit-Eintrag`);
  }
});

test('letzter Zustand kann gelöscht werden: latestEvent liefert die ID', () => {
  // Ohne id wäre die Schutzprüfung wirkungslos, weil latest.id immer undefined ist.
  const start = router.indexOf('async function latestEvent');
  const code = router.slice(start, start + 400);
  assert.match(code, /SELECT id, event_type/);
});

test('die Mitarbeiterkartei bietet je Buchung Speichern und Löschen mit Pflicht-Grund', () => {
  assert.match(ui, /data-action=\\"delete-event\\"/);
  assert.match(ui, /data-action=\\"save-event-correction\\"/);
  const start = ui.indexOf("case'delete-event'");
  assert.ok(start > 0, 'Lösch-Aktion in der Oberfläche fehlt');
  const code = ui.slice(start, start + 1600);
  assert.match(code, /Bitte zuerst einen Grund/);
  assert.match(code, /method:'DELETE'/);
  assert.match(code, /body:JSON\.stringify\(\{reason\}\)/);
});
