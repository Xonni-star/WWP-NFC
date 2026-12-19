const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('a newly created customer without any site is still listed for full-scope users', () => {
  const sitesPage = app.slice(app.indexOf('function sites()'), app.indexOf('function reports()') >= 0 ? app.indexOf('function reports()') : app.indexOf('function settings()'));
  assert.ok(sitesPage.length > 0);
  // Regression: myCustomers must not be restricted to customers that already
  // own a site, otherwise a fresh customer disappears right after saving.
  assert.doesNotMatch(sitesPage, /myCustomers=state\.customers\.filter\(c=>mySites\.some/);
  assert.match(sitesPage, /myCustomers=isFullScope\(\)\?state\.customers/);
});
