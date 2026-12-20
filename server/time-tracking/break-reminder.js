// Pausen-Erinnerung: Ist eine Pause länger als 30 Minuten offen, muss das
// Terminal den Mitarbeiter akustisch darauf hinweisen.
//
// Diese Regel liegt hier als kleine, pur prüfbare Funktion – sie wird im
// Server (Statusantwort an das Terminal) verwendet, und das Android-Terminal
// übernimmt nur das Ergebnis. Damit entscheidet die Handy-Uhr nicht darüber,
// wie lange eine Pause dauert: Der Server rechnet aus seinen eigenen,
// servergestempelten Buchungszeiten.
//
//   stateAfter  – letzter Serverzustand des Mitarbeiters ('on_break' = Pause läuft)
//   breakStart  – Beginn der Pause als ISO-Zeitstempel (Serverzeit)
//   now         – Bezugszeit als ISO-Zeitstempel (Serverzeit)

// Ab dieser Dauer gilt die Pause als überfällig.
const BREAK_REMINDER_MINUTES = 30;
// Eine Pause, die so lange offen ist, ist kein laufender Vorgang mehr, sondern
// ein vergessener Abschluss (z. B. Mitarbeiter hat sich nie zurückgemeldet):
// danach wird nicht mehr endlos gewarnt, sondern die Verwaltung korrigiert.
const BREAK_REMINDER_MAX_HOURS = 8;

function breakReminder(stateAfter, breakStart, now = new Date().toISOString()) {
  const result = {
    onBreak: false,
    minutes: 0,
    overdue: false,
    limitMinutes: BREAK_REMINDER_MINUTES,
    stale: false
  };
  if (stateAfter !== 'on_break' || !breakStart) return result;
  const started = Date.parse(breakStart);
  const reference = Date.parse(now);
  if (!Number.isFinite(started) || !Number.isFinite(reference)) {
    return { ...result, onBreak: true };
  }
  const minutes = Math.max(0, Math.floor((reference - started) / 60000));
  const stale = minutes >= BREAK_REMINDER_MAX_HOURS * 60;
  return {
    onBreak: true,
    minutes,
    overdue: minutes >= BREAK_REMINDER_MINUTES && !stale,
    limitMinutes: BREAK_REMINDER_MINUTES,
    stale
  };
}

module.exports = { breakReminder, BREAK_REMINDER_MINUTES, BREAK_REMINDER_MAX_HOURS };
