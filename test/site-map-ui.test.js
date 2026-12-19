const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
const index = fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');

test('the object form embeds a map to place the geofence', () => {
  assert.match(app, /id="siteMap"/);
  assert.match(app, /function siteMapHTML|siteMapHTML\(/);
  assert.match(app, /tile\.openstreetmap\.org/);
});

test('the map shows the configured radius as a circle', () => {
  assert.match(app, /radiusM|geofenceRadius|f-radius/);
  const map = app.slice(app.indexOf('function siteMapHTML'), app.indexOf('function siteMapHTML') + 4000);
  assert.match(map, /radius/);
});

test('clicking the map sets latitude and longitude of the form', () => {
  const map = app.slice(app.indexOf("const map=e.target.closest('#siteMap')"), app.indexOf("const map=e.target.closest('#siteMap')") + 1200);
  assert.match(map, /#f-latitude/);
  assert.match(map, /#f-longitude/);
});

test('address lookup goes through the server, not directly to a third party from the browser', () => {
  assert.match(index, /\/api\/geocode/);
  assert.match(index, /nominatim\.openstreetmap\.org/);
});
