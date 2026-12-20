const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const androidMain = path.join(__dirname, '..', 'android', 'app', 'src', 'main');
const manifest = fs.readFileSync(path.join(androidMain, 'AndroidManifest.xml'), 'utf8');
const themes = fs.readFileSync(path.join(androidMain, 'res', 'values', 'themes.xml'), 'utf8') +
  fs.readFileSync(path.join(androidMain, 'res', 'values-v31', 'themes.xml'), 'utf8');
const activity = fs.readFileSync(
  path.join(androidMain, 'java', 'com', 'wachtwerk', 'timetracking', 'MainActivity.kt'),
  'utf8'
);

test('the system splash uses the existing launcher logo instead of a generic icon', () => {
  assert.match(themes, /postSplashScreenTheme/);
  assert.match(themes, /windowSplashScreenAnimatedIcon/);
  assert.match(themes, /ic_launcher_foreground/);
});

test('the in-app start sequence shows the existing logo, the wordmark and the subtitle', () => {
  const layout = fs.readFileSync(path.join(androidMain, 'res', 'layout', 'activity_main.xml'), 'utf8');
  assert.match(layout, /@\+id\/splashOverlay/);
  assert.match(layout, /ic_launcher_foreground/);
  assert.match(layout, /@string\/splash_wordmark/);
  assert.match(layout, /@string\/splash_subtitle/);
  const strings = fs.readFileSync(path.join(androidMain, 'res', 'values', 'strings.xml'), 'utf8');
  assert.match(strings, /<string name="splash_wordmark">Wachtwerk-Pro<\/string>/);
  assert.match(strings, /<string name="splash_subtitle">Mobile NFC-Zeiterfassung<\/string>/);
  assert.doesNotMatch(layout, /Android Splash/);
});

test('the start sequence has no artificial delay and fades out when the app is ready', () => {
  const splash = activity.slice(activity.indexOf('splashOverlay'), activity.indexOf('private fun selectRequestedAction'));
  assert.ok(splash.length > 0, 'splash handling should exist in MainActivity');
  assert.doesNotMatch(activity, /Thread\.sleep|delay\(\s*\d{3,}/);
  assert.match(activity, /animationsEnabled/);
});
