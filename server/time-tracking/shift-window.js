// Vorlaufzeit für Buchungen am Terminal.
//
// Bestimmte Buchungsarten dürfen schon kurz vor dem eigentlichen Zeitpunkt
// erfolgen – z. B. das Einbuchen bis zu 30 Minuten vor Schichtbeginn.
// Die Regel liegt hier pur und getestet vor, damit Server und Tests
// dieselbe Grenze verwenden und die Handy-Uhr keine Rolle spielt.

const CHECK_IN_LEAD_MINUTES = 30;

// Vergleicht die Buchungszeit mit dem Schichtbeginn.
//   shiftStartIso – Schichtbeginn als ISO-Zeitstempel
//   referenceIso  – Zeitpunkt der Buchung als ISO-Zeitstempel
// Rückgabe: Minuten bis Schichtbeginn (negativ, wenn die Schicht schon läuft).
function minutesBeforeShiftStart(shiftStartIso, referenceIso) {
  const start = Date.parse(shiftStartIso);
  const reference = Date.parse(referenceIso);
  if (!Number.isFinite(start) || !Number.isFinite(reference)) return null;
  return Math.round((start - reference) / 60000);
}

// Ein Kommen ist erlaubt, wenn die Schicht läuft oder in höchstens
// CHECK_IN_LEAD_MINUTES beginnt.
function isEarlyCheckInAllowed(minutesBeforeStart) {
  if (minutesBeforeStart === null) return false;
  return minutesBeforeStart <= CHECK_IN_LEAD_MINUTES;
}

// Absoluter Schichtbeginn als ISO: Schichttag + Startzeit in der Firmenzeitzone.
// Der Schichttag kommt als DATE aus der Datenbank (siehe shiftDayKey im Router).
function shiftStartIso(day, startTime, offsetMinutes = 0) {
  const [h, m] = String(startTime).split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  const local = new Date(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`);
  const utc = new Date(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
  const berlin = new Date(new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'medium'
  }).format(utc).replace(' ', 'T'));
  const diff = berlin.getTime() - utc.getTime();
  return new Date(local.getTime() - diff + offsetMinutes * 60000).toISOString();
}

module.exports = { CHECK_IN_LEAD_MINUTES, minutesBeforeShiftStart, isEarlyCheckInAllowed, shiftStartIso };
