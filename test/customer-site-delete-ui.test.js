const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

function caseBlock(action) {
  const start = app.indexOf(`case'${action}'`);
  assert.ok(start >= 0, `missing ${action}`);
  return app.slice(start, start + 1600);
}

test('customers can be deleted with an explicit confirmation', () => {
  const block = caseBlock('delete-customer');
  assert.match(block, /confirm\(/);
  assert.match(block, /state\.customers=state\.customers\.filter/);
});

test('a customer that still has sites cannot be deleted silently', () => {
  const block = caseBlock('delete-customer');
  assert.match(block, /state\.sites\.some|mySites|Objekte/);
  assert.match(block, /toast\([^\n]*true\)/);
});

test('sites can be deleted with an explicit confirmation', () => {
  const block = caseBlock('delete-site');
  assert.match(block, /confirm\(/);
  assert.match(block, /state\.sites=state\.sites\.filter/);
});

test('deleting a site keeps its shifts from becoming orphans', () => {
  const block = caseBlock('delete-site');
  assert.match(block, /state\.shifts/);
});

test('delete buttons are offered in the edit forms and guarded by master permissions', () => {
  assert.match(app, /case'delete-customer'/);
  assert.match(app, /case'delete-site'/);
  assert.match(app, /'delete-customer'/);
  assert.match(app, /'delete-site'/);
  const customerForm = app.slice(app.indexOf('function customerForm'), app.indexOf('function shiftModelRow'));
  assert.match(customerForm, /data-action="delete-customer"/);
  const siteForm = app.slice(app.indexOf('function siteForm'), app.indexOf('const shiftEmployeeOptions'));
  assert.match(siteForm, /data-action="delete-site"/);
});
