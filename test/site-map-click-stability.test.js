const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('clicking the map does not re-render (and re-centre) the map under the finger', () => {
  const handler = app.slice(
    app.indexOf("const map=e.target.closest('#siteMap')"),
    app.indexOf("const map=e.target.closest('#siteMap')") + 1400
  );
  assert.doesNotMatch(handler, /replaceWith/);
  assert.doesNotMatch(handler, /siteMapHTML\(/);
});

test('clicking the map still updates latitude/longitude and moves the marker', () => {
  const handler = app.slice(
    app.indexOf("const map=e.target.closest('#siteMap')"),
    app.indexOf("const map=e.target.closest('#siteMap')") + 1400
  );
  assert.match(handler, /#f-latitude/);
  assert.match(handler, /#f-longitude/);
  assert.match(handler, /site-map-marker/);
});
