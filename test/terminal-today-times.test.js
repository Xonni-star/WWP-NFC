'use strict';

// Eigene Zeiten am Terminal: Nach einer Buchung zeigt das Terminal Kommen,
// ggf. Pause und Gehen des Tages an und blendet die Anzeige nach 5 Sekunden
// wieder aus. Die Zeiten kommen aus der Serverantwort, nicht aus der Handy-Uhr.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const activity = fs.readFileSync(
  path.join(repo, 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking', 'MainActivity.kt'),
  'utf8'
);
const layout = fs.readFileSync(
  path.join(repo, 'android', 'app', 'src', 'main', 'res', 'layout', 'activity_main.xml'),
  'utf8'
);
const router = fs.readFileSync(
  path.join(repo, 'server', 'time-tracking', 'time-tracking-router.js'),
  'utf8'
);

test('die Buchungsantwort enthält die eigenen Zeiten des Tages', () => {
  const start = router.indexOf('today: {');
  assert.ok(start > 0, 'today fehlt in der Buchungsantwort');
  for (const field of ['checkedInAt', 'checkedOutAt', 'breakStartedAt', 'breakEndedAt']) {
    assert.ok(router.includes(field), `${field} fehlt`);
  }
  // Die Zeiten werden aus den servergestempelten Buchungen gelesen.
  assert.match(router, /COALESCE\(effective_time, server_time\) AT TIME ZONE \$2/);
});

test('das Terminal zeigt die Zeiten und blendet sie nach 5 Sekunden aus', () => {
  assert.match(activity, /showTodayTimes\(receipt\.optJSONObject\("today"\)\)/);
  assert.match(activity, /TODAY_TIMES_VISIBLE_MS = 5000L/);
  assert.match(activity, /clockHandler\.postDelayed\(todayTimesHide, TODAY_TIMES_VISIBLE_MS\)/);
  // Ausblenden: Text leeren und unsichtbar schalten.
  const hide = activity.slice(activity.indexOf('todayTimesHide = Runnable'), activity.indexOf('private val clockHandler'));
  assert.match(hide, /visibility = View\.GONE/);
});

test('die Anzeige nutzt die Firmenzeitzone statt der Gerätezeit', () => {
  const start = activity.indexOf('private fun showTodayTimes');
  const code = activity.slice(start, start + 1400);
  assert.match(code, /ZoneId\.of\("Europe\/Berlin"\)/);
  assert.match(code, /Instant\.parse\(iso\)/);
});

test('das Layout enthält den Zeitenbereich, anfangs unsichtbar', () => {
  assert.match(layout, /android:id="@\+id\/todayTimesText"[\s\S]*?android:visibility="gone"/);
});
