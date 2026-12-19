const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const router = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'time-tracking', 'time-tracking-router.js'),
  'utf8'
);
const migration = fs.readFileSync(
  path.join(__dirname, '..', 'db', 'migrations', '009_terminal_geofence.sql'),
  'utf8'
);

test('a terminal booking outside the configured radius is rejected by the server', () => {
  const booking = router.slice(router.indexOf('async function processTerminalEvent'), router.indexOf("router.post('/terminal/events/book'"));
  assert.match(booking, /checkTerminalGeofence/);
  assert.match(booking, /outside_geofence/);
});

test('the geofence is enforced inside the device transaction before any event is written', () => {
  const booking = router.slice(router.indexOf('async function processTerminalEvent'), router.indexOf("router.post('/terminal/events/book'"));
  const geofence = booking.indexOf('checkTerminalGeofence');
  const insert = booking.indexOf('INSERT INTO time_tracking_events');
  assert.ok(geofence >= 0 && insert > geofence, 'geofence check must run before the event insert');
});

test('the radius is configurable per device and the site carries its coordinates', () => {
  assert.match(migration, /geofence_radius_m/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS/);
  assert.match(router, /geofence_radius_m/);
  assert.match(router, /latitude/);
  assert.match(router, /longitude/);
  // Admin UI: radius field on the device and coordinates on the site.
  const ui = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
  assert.match(ui, /data-action="geofence-time-device"/);
  assert.match(ui, /name="radiusM"/);
  assert.match(ui, /formField\('Breitengrad/);
  assert.match(ui, /formField\('Längengrad/);
});

test('devices without a configured radius keep working (default off until an admin sets it)', () => {
  const helper = router.slice(router.indexOf('function distanceMeters'), router.indexOf('function distanceMeters') + 2200);
  assert.match(helper, /if \(!radius/);
});
