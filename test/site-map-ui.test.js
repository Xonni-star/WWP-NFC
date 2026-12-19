const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
const index = fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');

test('the object form embeds a map to place the geofence', () => {
  assert.match(app, /id="siteMap"/);
  assert.match(app, /function siteMapHTML|siteMapHTML\(/);
  // Tiles come from our own server, never straight from a tile provider.
  assert.match(app, /\/api\/map-tile\//);
  assert.doesNotMatch(app, /src="https:\/\/tile\.openstreetmap\.org/);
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

test('the server proxies and caches map tiles so the browser is not blocked by the provider', () => {
  assert.match(index, /\/api\/map-tile/);
  assert.match(index, /a\.tile\.openstreetmap\.fr/);
  assert.doesNotMatch(index, /basemaps\.cartocdn\.com/);
  const tileRoute = index.slice(index.indexOf("'/api/map-tile"), index.indexOf("'/api/map-tile") + 2500);
  assert.match(tileRoute, /tileCache|Map\(/);
  assert.match(tileRoute, /image\/png|Content-Type/);
});
