'use strict';

// Update-Prüfung des Terminals (Stufe 1).
//
// Beim Start vergleicht die App ihren versionCode mit der Versionsdatei auf der
// Homepage. Bei einer neueren Version wird die APK geladen, die SHA-256-Prüfsumme
// kontrolliert und der Installationsdialog geöffnet - lautlos installieren darf
// die App ohne Device-Owner-Rechte nicht.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const repo = path.join(__dirname, '..');
const checker = fs.readFileSync(
  path.join(repo, 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking', 'update', 'UpdateChecker.kt'),
  'utf8'
);
const manifest = fs.readFileSync(
  path.join(repo, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
  'utf8'
);
const activity = fs.readFileSync(
  path.join(repo, 'android', 'app', 'src', 'main', 'java', 'com', 'wachtwerk', 'timetracking', 'MainActivity.kt'),
  'utf8'
);

test('die Update-Prüfung läuft beim Start des Terminals', () => {
  assert.match(activity, /UpdateChecker\.checkOnStart\(this\)/);
});

test('die App vergleicht ihren eigenen versionCode mit dem Server-Stand', () => {
  assert.match(checker, /getPackageInfo\(context\.packageName, 0\)/);
  assert.match(checker, /info\.versionCode <= installed/);
});

test('die Prüfsumme der heruntergeladenen APK wird kontrolliert', () => {
  assert.match(checker, /MessageDigest\.getInstance\("SHA-256"\)/);
  assert.match(checker, /sha256\(file\) != info\.sha256/);
});

test('die Installation läuft über den Systemdialog, nicht lautlos', () => {
  assert.match(checker, /ACTION_VIEW/);
  assert.match(checker, /application\/vnd\.android\.package-archive/);
  assert.match(checker, /FileProvider\.getUriForFile/);
  // Keine stille Installation über PackageInstaller-Sitzungen.
  assert.doesNotMatch(checker, /PackageInstaller|createSession|session\.commit/);
});

test('die Update-Adresse ist HTTPS', () => {
  const url = checker.match(/VERSION_URL = "([^"]+)"/);
  assert.ok(url, 'VERSION_URL fehlt');
  assert.match(url[1], /^https:\/\//);
});

test('Manifest: Installations-Erlaubnis und Dateifreigabe sind deklariert', () => {
  assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  assert.match(manifest, /androidx\.core\.content\.FileProvider/);
  assert.match(manifest, /android\.support\.FILE_PROVIDER_PATHS/);
});

test('Fehler bei der Prüfung blockieren das Terminal nicht', () => {
  assert.match(checker, /Update-Prüfung nicht möglich/);
  // Die Prüfung läuft auf dem IO-Thread, nicht im UI-Thread (Koroutinen).
  assert.match(checker, /lifecycleScope\.launch\(Dispatchers\.IO\)/);
  assert.match(checker, /CoroutineScope\(Dispatchers\.IO\)/);
});
