// Gemeinsame Helfer für die Browser-Tests der Wachtwerk-Pro-Webverwaltung.
//
// Die Tests laufen ausschließlich gegen die separate Testinstanz
// (standardmäßig http://127.0.0.1:8099) mit eigener Testdatenbank und
// synthetischen Demo-Daten – niemals gegen die Produktivinstanz und niemals
// mit echten Personaldaten.
//
// Benötigt: playwright-core und ein vorhandenes Chromium (siehe Aufruf in
// tests/browser/run-all.js).

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const BASE_URL = process.env.BROWSER_TEST_BASE_URL || 'http://127.0.0.1:8099';
// Ablage der Testinstanz. Der Server und die Tests muessen dieselbe Verwendung:
// damit Testdateien nicht in der Produktionsablage landen und die Aufraeume
// (siehe dms-*.test.js) tatsaechlich die richtigen Dateien loeschen.
const DMS_STORAGE_DIR = process.env.DMS_STORAGE_DIR || '/tmp/dms-test-storage';
// Chromium-Pfad: CHROME_PATH (CI/Server) oder automatisch gesucht -
// nie an einen benutzerspezifischen Pfad gebunden.
function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const fs = require('fs');
  const candidates = [
    // Von Playwright installierte Browser
    ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? [process.env.PLAYWRIGHT_BROWSERS_PATH] : [])
      .flatMap((dir) => fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((n) => n.startsWith('chromium')).map((n) => `${dir}/${n}/chrome-linux/chrome`)
        : []),
    // Systemeigene Browser
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'
  ];
  const found = candidates.find((file) => fs.existsSync(file));
  if (!found) throw new Error('Kein Chromium gefunden. Bitte CHROME_PATH setzen oder Playwright-Browser installieren.');
  return found;
}
const CHROME = findChrome();
const SHOTS = path.join(__dirname, '..', '..', 'docs', 'screenshots');

// Testkonten der Testinstanz (synthetische Demo-Daten, keine echten Personen).
const TEST_PASSWORD = process.env.TEST_BROWSER_PASSWORD || process.env.ADMIN_PASSWORD || process.env.TEST_DATA_PASSWORD || 'Wachtwerk-Test-2026!';
const TEST_ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@wwp-test.local';
const ACCOUNTS = {
  admin: { email: TEST_ADMIN_EMAIL, password: TEST_PASSWORD },
  dispatcher: { email: 'anna.krueger@nordwacht.example', password: TEST_PASSWORD },
  siteLead: { email: 'l.hoffmann@nordwacht.example', password: TEST_PASSWORD },
  employee: { email: 'm.yilmaz@nordwacht.example', password: TEST_PASSWORD }
};

// Auflösungen aus dem Auftrag. Jede Testgruppe läuft in der Standardgröße,
// die responsive Gruppe zusätzlich in allen anderen.
const VIEWPORTS = {
  'desktop-full-hd': { width: 1920, height: 1080 },
  'desktop-standard': { width: 1600, height: 900 },
  laptop: { width: 1366, height: 768 },
  'tablet-landscape': { width: 1024, height: 768 },
  'tablet-portrait': { width: 768, height: 1024 },
  smartphone: { width: 390, height: 844 }
};

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

// Startet Chromium headless mit dem vorhandenen lokalen Binary.
async function launch(viewportName = 'desktop-full-hd') {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const context = await browser.newContext({ viewport: VIEWPORTS[viewportName] || VIEWPORTS['desktop-full-hd'], locale: 'de-DE' });
  const page = await context.newPage();
  return { browser, context, page };
}

// Meldet ein Testkonto an. Neue Testkonten müssen beim ersten Login einmalig
// TOTP einrichten; das übernimmt diese Funktion automatisch über den
// otpauth-Link der Einrichtungsseite, danach wird der Code bestätigt.
// Für bereits eingerichtete Konten wird das Secret aus der Testdatenbank
// gelesen (nur in der Testinstanz, nie in Produktion).
// Warteoption: Mitarbeiterkonten sehen nach dem Login ggf. keine .nav-item-Elemente.
async function login(page, account = ACCOUNTS.admin, { waitForNav = true } = {}) {
  const { totpCode } = require('../../server/totp');
  const { Client } = require('../../node_modules/pg');
  // Wechsel des Kontos: zuerst abmelden, sonst bleibt die alte Sitzung aktiv
  // und die Anmeldeseite ist nicht erreichbar.
  await page.goto(BASE_URL + '/app', { waitUntil: 'domcontentloaded' }).catch(() => {});
  if (!/\/$/.test(new URL(page.url()).pathname)) {
    await page.evaluate(async () => {
      const me = await (await fetch('/api/auth/me')).json();
      await fetch('/api/auth/logout', { method: 'POST', headers: { 'x-csrf-token': me.csrfToken || '', 'content-type': 'application/json' }, body: '{}' });
    }).catch(() => {});
  }
  await page.goto(BASE_URL + '/', { waitUntil: 'domcontentloaded' });
  await page.fill('#email', account.email);
  await page.fill('#password', account.password);
  await page.click('#login-form button[type=submit]');
  let totpAttempts = 0;
  while (totpAttempts < 6) {
    try {
      await page.waitForURL(/\/app/, { timeout: 5000 });
      break;
    } catch (_) {
      // TOTP-Einrichtung oder -Bestätigung erforderlich.
      totpAttempts += 1;
      await page.waitForTimeout(1000);
      const uri = await page.getAttribute('#totp-uri', 'href').catch(() => null);
      const setupVisible = await page.isVisible('#setup-code').catch(() => false);
      const verifyVisible = await page.isVisible('#verify-code').catch(() => false);
      let secret = null;
      if (setupVisible && uri && uri.startsWith('otpauth://')) {
        // Erste Anmeldung: Secret aus dem Einrichtungsdialog übernehmen.
        secret = new URL(uri).searchParams.get('secret');
        await page.fill('#setup-code', totpCode(secret));
        await page.click('#setup-form button[type=submit]');
        continue;
      }
      if (!verifyVisible) {
        // Login wurde (z. B. durch Rate-Limit) abgelehnt: Fehlermeldung prüfen.
        const error = (await page.textContent('#login-error').catch(() => '') || '').trim();
        if (error) throw new Error(`Anmeldung abgelehnt: ${error}`);
        continue;
      }
      // Schon eingerichtet: Secret aus der Testdatenbank lesen.
      const client = new Client({ connectionString: databaseEnv().DATABASE_URL });
      await client.connect();
      try {
        const { rows } = await client.query('SELECT totp_secret FROM users WHERE lower(email)=$1', [account.email.toLowerCase()]);
        secret = rows[0]?.totp_secret || null;
      } finally {
        await client.end();
      }
      if (!secret) throw new Error('TOTP-Bestätigung erforderlich, aber kein Secret verfügbar');
      // Der zuletzt verwendete Code ist gesperrt (Replay-Schutz). Da alle
      // Logins im selben 30-Sekunden-Fenster liegen, wird das nächste Fenster
      // verwendet.
      await page.fill('#verify-code', totpCode(secret, Date.now() + 30000));
      await page.click('#verify-form button[type=submit]');
    }
  }
  await page.waitForURL(/\/app/, { timeout: 15000 });
  if (waitForNav) await page.waitForSelector('.nav-item', { timeout: 15000 });
}

// Liest die Umgebungsdatei der Testinstanz (Testdatenbank, keine Produktivdaten).
function databaseEnv() {
  const raw = fs.readFileSync(process.env.BROWSER_TEST_ENV || '/home/xonni/.config/wachtwerk/browsertest.env', 'utf8');
  return Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf('=');
    let value = line.slice(i + 1);
    if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    return [line.slice(0, i), value];
  }));
}

// Öffnet eine Ansicht über die Seitenleiste. Es gibt für einige Ansichten
// zwei Menüeinträge (Mitarbeiter-/Verwaltungsvariante); geklickt wird der
// sichtbare.
async function openView(page, view) {
  const items = page.locator(`.nav-item[data-view="${view}"]`);
  const count = await items.count();
  for (let i = 0; i < count; i += 1) {
    const item = items.nth(i);
    if (await item.isVisible()) {
      await item.click();
      break;
    }
  }
  await page.waitForTimeout(400);
}

// Screenshot mit einheitlicher Benennung.
async function shot(page, folder, name) {
  const dir = path.join(SHOTS, folder);
  ensureDir(dir);
  const file = path.join(dir, name.endsWith('.png') ? name : name + '.png');
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

// Einfacher Test-Runner: führt benannte Prüfungen aus und sammelt Ergebnisse.
function createRunner(group) {
  const results = [];
  return {
    results,
    async check(name, fn) {
      try {
        await fn();
        results.push({ name, status: 'BESTANDEN' });
        console.log(`  ✔ ${name}`);
      } catch (error) {
        results.push({ name, status: 'FEHLGESCHLAGEN', error: error.message });
        console.log(`  ✖ ${name}: ${error.message}`);
      }
    }
  };
}

module.exports = { BASE_URL, DMS_STORAGE_DIR, ACCOUNTS, VIEWPORTS, launch, login, openView, shot, createRunner, ensureDir, SHOTS };
