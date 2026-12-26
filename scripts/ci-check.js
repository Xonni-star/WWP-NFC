// Prüft die in .github/workflows/ci.yml hinterlegten Prüfungen lokal.
// CI selbst kann nicht lokal ausgeführt werden; dieses Skript führt die
// gleichen Schritte aus, soweit sie ohne GitHub-Runner möglich sind.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const migrationsOnly = process.argv.includes('--migrations-only');
function run(label, command) {
  process.stdout.write(`- ${label} ... `);
  try {
    execSync(command, { stdio: 'pipe', cwd: root });
    console.log('ok');
    return true;
  } catch (error) {
    console.log('FAILED');
    console.log(String(error.stdout || error.message).slice(0, 1500));
    return false;
  }
}

let ok = true;
if (!migrationsOnly) {
const sources = [
  'server/index.js', 'server/state.js', 'server/settings.js', 'server/mail.js', 'server/totp.js',
  'public/main-app.js', 'public/login.js', 'scripts/prefix-proxy.js',
  ...fs.readdirSync(path.join(root, 'server/time-tracking')).filter(f => f.endsWith('.js')).map(f => `server/time-tracking/${f}`)
];
for (const file of sources) ok = run(`syntax ${file}`, `node --check ${file}`) && ok;
ok = run('backend tests', 'npm test') && ok;
ok = run('dependency audit', 'npm audit --omit=dev --audit-level=high') && ok;
}

// Migrationen müssen additiv sein. Ausnahme: die bewusst dokumentierte
// Entfernung der Lizenzverwaltung (Migration 006) betrifft nur Lizenz-Tabellen.
const ALLOWED_DESTRUCTIVE = new Set(['006_remove_license.sql']);
const migrationDir = path.join(root, 'db/migrations');
let migrationsOk = true;
for (const name of fs.readdirSync(migrationDir).filter((n) => /^\d+.*\.sql$/.test(n))) {
  const sql = fs.readFileSync(path.join(migrationDir, name), 'utf8');
  if (ALLOWED_DESTRUCTIVE.has(name)) continue;
  // Kommentare entfernen und TRUNCATE nur als eigenständige Anweisung
  // werten: `BEFORE TRUNCATE ON ...` (Schutz-Trigger) und der Trigger-Name
  // `..._no_truncate` sind keine destruktiven Anweisungen.
  const sqlNoComments = sql.replace(/--[^\n]*/g, '');
  if (/\b(DROP\s+TABLE|DROP\s+COLUMN)\b/i.test(sqlNoComments) || /^\s*TRUNCATE\b/im.test(sqlNoComments)) {
    console.log(`- migration ${name} ... FAILED (destructive statement)`);
    migrationsOk = false;
  }
}
if (migrationsOk) console.log('- migrations additive ... ok');
ok = ok && migrationsOk;

// README-Links müssen auf existierende Dokumente zeigen.
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const linked = [...readme.matchAll(/`(docs\/[^`]+\.md)`/g)].map((m) => m[1]);
const missing = linked.filter((file) => !fs.existsSync(path.join(root, file)));
if (missing.length) {
  console.log(`- documentation links ... FAILED (missing: ${missing.join(', ')})`);
  ok = false;
} else {
  console.log(`- documentation links ... ok (${linked.length} links)`);
}

process.exit(ok ? 0 : 1);
