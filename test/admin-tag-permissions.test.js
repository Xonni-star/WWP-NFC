'use strict';

// Admin-Ausweise dürfen ausschließlich von Administratoren vergeben oder
// geändert werden. Die Prüfung muss auf dem Server erfolgen – ein Ausblenden
// in der Oberfläche allein wäre kein Schutz.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const router = fs.readFileSync(path.join(repo, 'server', 'time-tracking', 'time-tracking-router.js'), 'utf8');
const ui = fs.readFileSync(path.join(repo, 'public', 'main-app.js'), 'utf8');

test('Server: Admin-Felder beim Ausweis-Speichern nur für Administratoren', () => {
  const start = router.indexOf("router.patch('/tags/:id'");
  const code = router.slice(start, start + 1200);
  assert.match(code, /touchesAdmin/);
  assert.match(code, /req\.session\.role !== 'admin'/);
  assert.match(code, /Nur ein Administrator darf Admin-Ausweise vergeben/);
});

test('Server: Admin-Ausweise auch in der Terminal-Verwaltung nur durch Administrator', () => {
  const start = router.indexOf("router.post('/terminal/admin/action'");
  const code = router.slice(start, start + 2500);
  assert.match(code, /is_admin && session\.role !== 'admin'/);
});

test('Oberfläche: Admin-Felder werden nur einem Administrator angezeigt', () => {
  const start = ui.indexOf('function adminTagFields');
  const code = ui.slice(start, start + 400);
  assert.match(code, /currentRole\(\)!==.admin./);
});
