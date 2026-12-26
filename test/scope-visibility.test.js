'use strict';

// P1-4A / P2-8: Aktueller Mitarbeiterbereich einer Objektleitung und
// Empfaengerauswahl der Monatsmatrix beruecksichtigen nur aktuelle
// Zugehoerigkeit bzw. eine im Zeitraum gueltige befristete Zuweisung.
// Historische Dienste und abgelaufene befristete Zuweisungen begruenden
// keine aktuelle Sichtbarkeit / keinen Versand.

const test = require('node:test');
const assert = require('node:assert/strict');
const { scopeFor, filterStateForUser } = require('../server/state');
const { recipientsFor } = require('../server/mail');

const TODAY = '2026-12-26';

function fixture() {
  const employees = [
    { id: 'e1', first: 'Anna', last: 'Basis', email: 'anna@example.test', status: 'Aktiv', sites: ['s1'] },
    { id: 'e2', first: 'Bert', last: 'Temp', email: 'bert@example.test', status: 'Aktiv', sites: [], tempAssignments: [{ siteId: 's1', from: '2026-12-01', to: '2026-12-31' }] },
    { id: 'e3', first: 'Carla', last: 'Abgelaufen', email: 'carla@example.test', status: 'Aktiv', sites: [], tempAssignments: [{ siteId: 's1', from: '2026-11-01', to: '2026-11-30' }] },
    { id: 'e4', first: 'Dora', last: 'Zukunft', email: 'dora@example.test', status: 'Aktiv', sites: [], tempAssignments: [{ siteId: 's1', from: '2027-01-01', to: '2027-01-31' }] },
    { id: 'e5', first: 'Emil', last: 'NurDienst', email: 'emil@example.test', status: 'Aktiv', sites: [], shifts: [] },
    { id: 'e6', first: 'Frida', last: 'Fremd', email: 'frida@example.test', status: 'Aktiv', sites: ['s2'] }
  ];
  const shifts = [
    // Historischer Dienst von e5 (Nov 2026) am Objekt s1 -> kein aktueller Mitarbeiterbereich
    { id: 'sh1', employeeId: 'e5', siteId: 's1', date: '2026-11-15', start: '08:00', end: '16:00' }
  ];
  return {
    employees, shifts, absences: [], requests: [], sites: [{ id: 's1', customerId: 'c1' }, { id: 's2', customerId: 'c1' }],
    customers: [{ id: 'c1' }], coverages: [], changeLog: [], scheduleArchives: [], users: [], changeSeen: {}
  };
}

test('Objektleitung sieht abgelaufene/kuenftige befristete Zuweisungen und historische Dienste nicht als aktuellen Mitarbeiterbereich', () => {
  const state = fixture();
  const lead = { id: 'u1', role: 'site_lead', siteIds: ['s1'] };
  const scope = scopeFor(state, lead, TODAY);
  assert.deepEqual([...scope.siteIds].sort(), ['s1']);
  assert.deepEqual([...scope.employeeIds].sort(), ['e1', 'e2']);
  assert.ok(!scope.employeeIds.includes('e3'), 'abgelaufene befristete Zuweisung darf keinen Zugriff begruenden');
  assert.ok(!scope.employeeIds.includes('e4'), 'kuenftige befristete Zuweisung darf keinen Zugriff begruenden');
  assert.ok(!scope.employeeIds.includes('e5'), 'historischer Dienst darf keinen aktuellen Mitarbeiterbereich begruenden');
});

test('Objektleitung sieht in der gefilterten Sicht nur aktuelle Mitarbeiter, aber die Dienste des Objekts', () => {
  const state = fixture();
  state.absences = [
    { id: 'a1', employeeId: 'e1', date: '2026-12-27' },
    { id: 'a3', employeeId: 'e3', date: '2026-12-27' }
  ];
  const lead = { id: 'u1', name: 'Lena', email: 'l@example.test', role: 'site_lead', siteIds: ['s1'] };
  const view = filterStateForUser(state, lead);
  const ids = view.employees.map((e) => e.id).sort();
  assert.deepEqual(ids, ['e1', 'e2']);
  // Abwesenheit von e3 (abgelaufen) bleibt verborgen, die von e1 sichtbar.
  assert.deepEqual(view.absences.map((a) => a.id), ['a1']);
  // Der historische Dienst am Objekt s1 bleibt (objektbezogene Historie) sichtbar.
  assert.deepEqual(view.shifts.map((s) => s.id), ['sh1']);
});

test('aktive Vertretung (coverage) erweitert den Objektbereich weiterhin', () => {
  const state = fixture();
  state.coverages = [{ id: 'c1', userId: 'u1', siteId: 's2', from: '2026-12-20', to: '2026-12-31' }];
  const lead = { id: 'u1', role: 'site_lead', siteIds: ['s1'] };
  const scope = scopeFor(state, lead, TODAY);
  assert.ok(scope.siteIds.includes('s1') && scope.siteIds.includes('s2'));
  assert.ok(scope.employeeIds.includes('e6'));
});

test('Empfaengerauswahl: abgelaufene befristete Zuweisung zaehlt nicht, aktive schon', () => {
  const state = fixture();
  const recipients = recipientsFor(state, ['s1'], '2027-01');
  // e1 Basis, e2 (12/2026, ueberlappt Januar nicht mehr), e5 Dienst im November -> nein.
  const ids = recipients.map((e) => e.id);
  assert.ok(ids.includes('e1'));
  assert.ok(!ids.includes('e3'), 'abgelaufene befristete Zuweisung (Nov) darf im Januar keinen Versand ausloesen');
  assert.ok(!ids.includes('e5'), 'historischer Dienst im November darf keinen Versand im Januar ausloesen');
});

test('Empfaengerauswahl: befristete Zuweisung zaehlt fuer den Monat, den sie beruehrt', () => {
  const state = fixture();
  const dez = recipientsFor(state, ['s1'], '2026-12').map((e) => e.id);
  assert.ok(dez.includes('e2'));
  assert.ok(!dez.includes('e3'));
  assert.ok(!dez.includes('e4'));
});

test('Empfaengerauswahl: jede E-Mail-Adresse wird nur einmal angeschrieben', () => {
  const state = fixture();
  state.employees.push({ id: 'e7', first: 'Kopie', last: 'Basis', email: 'ANNA@example.test', status: 'Aktiv', sites: ['s1'] });
  const recipients = recipientsFor(state, ['s1'], '2026-12');
  const addresses = recipients.map((e) => e.email.toLowerCase());
  assert.equal(addresses.length, new Set(addresses).size);
  assert.ok(addresses.includes('anna@example.test'));
});
