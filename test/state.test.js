'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { filterStateForUser, scopeFor, stripSecrets } = require('../server/state');

test('employee state remains restricted to the linked employee', () => {
  const state = {
    users: [
      { id: 'u1', name: 'Worker', email: 'worker@example.com', role: 'employee', employeeId: 'e1', siteIds: [], status: 'Aktiv' },
      { id: 'u2', name: 'Other', email: 'other@example.com', role: 'employee', employeeId: 'e2', siteIds: [], status: 'Aktiv' }
    ],
    employees: [{ id: 'e1', first: 'One' }, { id: 'e2', first: 'Two' }],
    customers: [{ id: 'c1', name: 'C' }],
    sites: [{ id: 's1', customerId: 'c1' }],
    shifts: [{ id: 'sh1', employeeId: 'e1', siteId: 's1' }, { id: 'sh2', employeeId: 'e2', siteId: 's1' }],
    absences: [{ id: 'a1', employeeId: 'e1' }, { id: 'a2', employeeId: 'e2' }],
    requests: [{ id: 'r1', employeeId: 'e1', status: 'offen' }, { id: 'r2', employeeId: 'e2', status: 'offen' }],
    coverages: [{ id: 'c1', userId: 'u1', siteId: 's1' }],
    changeLog: [{ id: 'l1', employeeId: 'e1' }, { id: 'l2', employeeId: 'e2' }],
    changeSeen: { e1: '2026-12-01T00:00:00.000Z', e2: '2026-12-01T00:00:00.000Z' },
    scheduleArchives: [{ id: 'ver-1', siteId: 's1' }],
    company: { name: 'Test', smtpPass: 'secret' }
  };
  const filtered = filterStateForUser(state, { id: 'u1', name: 'Worker', email: 'worker@example.com', role: 'employee', employeeId: 'e1', siteIds: [] });
  assert.deepEqual(filtered.employees.map(e => e.id), ['e1']);
  assert.deepEqual(filtered.shifts.map(s => s.id), ['sh1']);
  assert.deepEqual(filtered.requests.map(r => r.id), ['r1']);
  assert.equal(filtered.users.length, 1);
  assert.equal(filtered.scheduleArchives.length, 0);
  assert.equal(filtered.company.smtpPass, undefined);
});

test('site lead scope includes assigned employees and coverages', () => {
  const state = {
    employees: [
      { id: 'e1', sites: ['s1'] },
      { id: 'e2', sites: ['s2'] }
    ],
    coverages: [],
    shifts: [],
    absences: [],
    requests: [],
    sites: [],
  };
  const scope = scopeFor(state, { id: 'u3', role: 'site_lead', employeeId: 'e1', siteIds: ['s1'] });
  assert.deepEqual(scope.employeeIds, ['e1']);
  assert.deepEqual(scope.siteIds, ['s1']);
});

test('stripSecrets removes SMTP and email credentials', () => {
  const clean = stripSecrets({ name: 'Test', smtpHost: 'mail.example.com', smtpUser: 'u', smtpPass: 'secret', emailApiKey: 'key' });
  assert.equal(clean.smtpPass, undefined);
  assert.equal(clean.smtpHost, undefined);
  assert.equal(clean.emailApiKey, undefined);
  assert.equal(clean.name, 'Test');
});
