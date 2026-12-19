const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');

test('the submit handler identifies forms by their attribute, not by form.id', () => {
  // The tag registration form contains an input named "id". For a form
  // element, form.id then resolves to that input, so e.target.id is never
  // "entity-form" and the form was submitted as a GET with the fields in the URL.
  const handler = app.slice(app.indexOf("document.addEventListener('submit'"), app.indexOf("document.addEventListener('submit'") + 500);
  assert.match(handler, /getAttribute\?\.\('id'\)/);
  assert.doesNotMatch(handler, /\.id==='entity-form'/);
});

test('the tag registration form still has the UID field named id', () => {
  // Renaming the field would break the server payload; the handler must adapt.
  assert.match(app, /formField\('Tag-ID \/ UID \*','id'/);
});
