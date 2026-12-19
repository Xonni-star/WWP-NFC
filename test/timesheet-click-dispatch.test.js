const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// The action() switch is the single click dispatcher of the web UI. This test
// runs only the dispatcher (no DOM) and asserts that clicking the Stundenzettel
// button actually navigates to the PDF export for the selected employee.
const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
const start = app.indexOf('function action(el)');
const end = app.indexOf('document.addEventListener', start);
const dispatcher = app.slice(start, end);

test('clicking the timesheet button opens the employee PDF export', () => {
  const opened = [];
  const sandbox = {
    el: { dataset: { action: 'print-employee-timesheet', id: 'e-001' } },
    monthRange: () => ({ from: '2026-12-01', to: '2026-12-31' }),
    window: { open(url, target) { opened.push({ url, target }); return {}; }, addEventListener: () => {}, print: () => {} },
    location: { href: '' },
    // Stubs for unrelated branches the dispatcher may reference.
    canEditMaster: () => true, canManageUsers: () => true, toast: () => {},
    employeeBy: () => null, siteBy: () => null, state: { sites: [], employees: [], timeTracking: {} },
    scopedSiteIds: () => [], scopedEmployees: () => [], scopedSites: () => [], currentRole: () => 'admin',
    document: { querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {} },
    confirm: () => true, prompt: () => '', alert: () => {},
    render: () => {}, save: () => {}, closeModal: () => {}, refreshMyTimeReport: async () => null,
    month: new Date('2026-12-01'), today: new Date('2026-12-19'), ymd: (d) => d.toISOString().slice(0, 10),
    fmtChangeTime: () => '', fmtDate: () => '', dateObj: (d) => new Date(d), fullName: (e) => e?.first || '', id: (p) => p + '-x'
  };
  vm.createContext(sandbox);
  vm.runInContext(dispatcher + '\naction(el);', sandbox);
  assert.equal(opened.length, 1, 'click must open exactly one PDF view');
  assert.equal(opened[0].target, '_blank');
  assert.match(opened[0].url, /^\/api\/time-tracking\/reports\/export\.pdf\?/);
  assert.match(opened[0].url, /employeeId=e-001/);
  assert.match(opened[0].url, /from=2026-12-01/);
});
