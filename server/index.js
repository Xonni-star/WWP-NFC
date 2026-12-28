'use strict';

const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readState, filterStateForUser, applyStatePatch, stripSecrets, scopeFor } = require('./state');
const offsite = require('./backup-offsite');
const { sendMatrices, sendTestMail, smtpConfig } = require('./mail');
const { getServerSettings, saveServerSettings } = require('./settings');
const { createBackup, listBackups, readBackup, deleteBackup, restoreBackup, saveUploadedBackup, RETENTION_DAYS, recoverInterruptedRestore } = require('./backup');
const { productionConfigError } = require('./time-tracking/production-config');
const QRCode = require('qrcode');
const { generateTotpSecret, verifyTotp } = require('./totp');
const { createTimeTrackingRouter } = require('./time-tracking/time-tracking-router');
const { createWachbuchRouter } = require('./wachbuch/wachbuch-router');
const { roleFromConnectionString, separateAuditRoles } = require('./dms/dms-roles');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SESSION_COOKIE = 'ww_sid';
const SESSION_HOURS = Number(process.env.SESSION_HOURS || 8);
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';

const runtimeConnectionString = process.env.DATABASE_URL;
const migrationConnectionString = process.env.MIGRATION_DATABASE_URL || runtimeConnectionString;
const pool = new Pool({
  connectionString: runtimeConnectionString,
  max: 10,
  idleTimeoutMillis: 30000
});
// Migrationen/Eigentum laufen mit einer separaten Rolle, wenn konfiguriert.
// Ohne MIGRATION_DATABASE_URL wird dieselbe Rolle fuer beides verwendet
// (rueckwaertskompatibel), mit klarer Warnung fuer die fehlende Trennung.
const migrationPool = new Pool({
  connectionString: migrationConnectionString,
  max: 10,
  idleTimeoutMillis: 30000
});
for (const [name, p] of [['migration', migrationPool], ['runtime', pool]]) {
  p.on('error', (error) => console.error(`Datenbankverbindung im ${name}-Pool fehlgeschlagen:`, error.message));
}
// Ohne diesen Handler beendet eine weggedroppte Datenbankverbindung den
// gesamten Serverprozess ("Unhandled 'error' event"). Ein Fehler einer
// einzelnen Verbindung im Pool darf den Dienst nicht mitreissen: der
// Pool oeffnet bei der naechsten Anfrage eine neue Verbindung.
pool.on('error', (error) => {
  console.error('Datenbankverbindung im Pool fehlgeschlagen:', error.message);
});

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      // Inline-Styles wurden durch Hilfsklassen ersetzt (public/app.css) -
      // 'unsafe-inline' ist fuer style-src nicht mehr noetig.
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      fontSrc: ["'self'"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      upgradeInsecureRequests: null
    }
  },
  crossOriginEmbedderPolicy: false
}));
// /api/state uebertraegt den kompletten State; dieser ist deutlich groesser als
// die uebrigen JSON-Endpunkte. 2 MiB hier, die uebrigen bleiben bei 512 KiB.
app.use('/api/state', express.json({
  limit: '2mb',
  verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); }
}));
app.use(express.json({
  limit: '512kb',
  verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); }
}));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  // Schutz gegen Passwort-Raten. Die Testinstanz darf ein eigenes Limit setzen
  // (LOGIN_RATE_LIMIT), damit automatisierte Browser-Tests nicht ausgebremst
  // werden - die Produktion bleibt beim strengen Standard von 10.
  limit: Number(process.env.LOGIN_RATE_LIMIT) || 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Zu viele Login-Versuche. Bitte später erneut versuchen.' }
});

function scryptHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64, { N: 2 ** 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }).toString('hex');
  return `scrypt$32768$8$1$${salt}$${hash}`;
}

function scryptVerify(password, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [, N, r, p, salt, hash] = parts;
    const calc = crypto.scryptSync(password, salt, 64, { N: Number(N), r: Number(r), p: Number(p), maxmem: 96 * 1024 * 1024 });
    const expected = Buffer.from(hash, 'hex');
    return expected.length === calc.length && crypto.timingSafeEqual(expected, calc);
  } catch (_) {
    return false;
  }
}

// Ergibt auch bei nicht existierendem Konto einen scrypt-Verifizierungsaufruf,
// damit die Antwortzeit keine Kontoexistenz verrät.
const DUMMY_PASSWORD_HASH=scryptHash('wachtwerk-dummy-password-never-valid');

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

async function createSession(userId, totpOk = false) {
  const sid = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(24).toString('hex');
  const expires = new Date(Date.now() + SESSION_HOURS * 3600 * 1000);
  await pool.query(
    'INSERT INTO sessions (sid_hash, user_id, csrf_token, totp_ok, expires_at) VALUES ($1,$2,$3,$4,$5)',
    [sha256(sid), userId, csrf, totpOk, expires]
  );
  return { sid, csrf, expires };
}

async function loadSession(req) {
  const sid = parseCookies(req)[SESSION_COOKIE];
  if (!sid) return null;
  const { rows } = await pool.query(
    `SELECT s.sid_hash, s.user_id, s.csrf_token, s.totp_ok, s.expires_at,
            u.email, u.name, u.role, u.status, u.totp_enabled, u.employee_id, u.site_ids
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.sid_hash = $1 AND s.expires_at > now()`,
    [sha256(sid)]
  );
  if (!rows.length) return null;
  const row = rows[0];
  if (row.status !== 'Aktiv') return null;
  return row;
}

function requireSession(totpRequired = true) {
  return async (req, res, next) => {
    try {
      const session = await loadSession(req);
      if (!session) return res.status(401).json({ error: 'Nicht angemeldet' });
      if (totpRequired && !session.totp_ok) return res.status(403).json({ error: 'TOTP erforderlich', totpRequired: true });
      req.session = session;
      next();
    } catch (err) {
      next(err);
    }
  };
}

function requireCsrf(req, res, next) {
  const token = req.get('x-csrf-token') || '';
  if (!req.session || token !== req.session.csrf_token) {
    return res.status(403).json({ error: 'CSRF-Token ungültig' });
  }
  next();
}

const { isSameHost, isAllowedOrigin } = require('./origin-policy');

function requireSameOrigin(req, res, next) {
  (async () => {
    const origin = req.get('origin');
    if (!origin) return next();
    if (isSameHost(origin, req.get('host'))) return next();
    let settingsPublicUrl = '';
    try {
      const settings = await getServerSettings(pool, false);
      if (settings.publicUrl) settingsPublicUrl = settings.publicUrl;
    } catch (_) { /* Einstellungen optional */ }
    if (!isAllowedOrigin(origin, process.env, settingsPublicUrl)) return res.status(403).json({ error: 'Origin nicht erlaubt' });
    next();
  })().catch(next);
}

function publicUser(session) {
  return {
    id: session.user_id,
    email: session.email,
    name: session.name,
    role: session.role,
    employeeId: session.employee_id,
    siteIds: session.site_ids || [],
    totpEnabled: session.totp_enabled
  };
}

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, service: 'wachtwerk-pro', version: '2.6.0' });
  } catch (_) {
    res.status(503).json({ ok: false });
  }
});

// Caddy fragt hier vor der Zertifikatsausstellung, ob die Domain freigegeben ist.
// Die Domain wird vom Benutzer in den Einstellungen eingetragen; ohne Eintrag
// werden keine TLS-Zertifikate ausgestellt.
app.get('/api/tls/allow', async (req, res) => {
  try {
    const settings = await getServerSettings(pool, false);
    const target = settings.publicUrl || process.env.PUBLIC_ORIGIN || '';
    let host = '';
    try { host = new URL(target).hostname.toLowerCase(); } catch (_) { /* keine gültige URL */ }
    const domain = String(req.query.domain || '').toLowerCase().replace(/\.$/, '');
    if (host && domain === host) return res.status(200).send('ok');
    res.status(403).send('denied');
  } catch (_) {
    res.status(403).send('denied');
  }
});

app.post('/api/auth/login', loginLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) return res.status(400).json({ error: 'E-Mail und Passwort erforderlich' });
    const { rows } = await pool.query('SELECT * FROM users WHERE lower(email) = $1 AND status = $2', [email, 'Aktiv']);
    const user = rows[0];
    // Egal ob das Konto existiert: immer einen scrypt-Verifizierungsaufruf,
    // damit die Antwortzeit keine Kontoexistenz verrät.
    const passwordOk = scryptVerify(password, user ? user.password_hash : DUMMY_PASSWORD_HASH);
    if (!user || !passwordOk) {
      return res.status(401).json({ error: 'E-Mail oder Passwort falsch' });
    }
    await pool.query('DELETE FROM sessions WHERE expires_at < now()');
    const { sid, csrf, expires } = await createSession(user.id, false);
    res.cookie(SESSION_COOKIE, sid, {
      httpOnly: true,
      sameSite: 'lax',
      secure: COOKIE_SECURE,
      expires,
      path: '/'
    });
    res.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role, totpEnabled: user.totp_enabled }, csrfToken: csrf, totpRequired: !user.totp_enabled ? 'setup' : 'verify' });
  } catch (err) { next(err); }
});

app.get('/api/auth/me', requireSession(false), async (req, res) => {
  res.json({ user: publicUser(req.session), csrfToken: req.session.csrf_token, totpRequired: !req.session.totp_ok });
});

app.get('/api/auth/totp/setup', requireSession(false), requireCsrf, async (req, res) => {
  if (req.session.totp_enabled) return res.status(409).json({ error: 'TOTP ist bereits aktiviert' });
  const { rows } = await pool.query('SELECT totp_secret FROM users WHERE id = $1', [req.session.user_id]);
  const secret = rows[0]?.totp_secret || generateTotpSecret();
  if (!rows[0]?.totp_secret) await pool.query('UPDATE users SET totp_secret = $1 WHERE id = $2', [secret, req.session.user_id]);
  const label = encodeURIComponent(`Wachtwerk:${req.session.email}`);
  const issuer = encodeURIComponent('Wachtwerk');
  const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
  const qrDataUrl = await QRCode.toDataURL(uri, { margin: 1, width: 220 });
  res.json({ secret, otpauth: uri, qrDataUrl });
});

app.post('/api/auth/totp/verify', requireSession(false), requireCsrf, async (req, res) => {
  const { rows } = await pool.query('SELECT totp_secret, totp_enabled, totp_failed_attempts, totp_locked_until, totp_last_counter FROM users WHERE id = $1', [req.session.user_id]);
  const user = rows[0];
  if (!user?.totp_secret) return res.status(400).json({ error: 'Kein TOTP-Secret vorhanden' });
  if (user.totp_locked_until && new Date(user.totp_locked_until).getTime() > Date.now()) {
    return res.status(429).json({ error: 'Zu viele ungültige TOTP-Codes. Bitte später erneut versuchen.' });
  }
  const result = verifyTotp(user.totp_secret, req.body?.code);
  if (!result || !result.valid) {
    // Atomar hochzaehlen (auch bei parallelen Fehlversuchen): Sperre greift,
    // sobald der Zaehler 5 erreicht; danach 15 Minuten gesperrt.
    await pool.query(
      `UPDATE users
          SET totp_failed_attempts = totp_failed_attempts + 1,
              totp_locked_until = CASE WHEN totp_failed_attempts + 1 >= 5
                                       THEN now() + interval '15 minutes'
                                       ELSE NULL END
        WHERE id = $1`,
      [req.session.user_id]
    );
    return res.status(401).json({ error: 'Code ungültig' });
  }
  if (user.totp_last_counter !== null && BigInt(result.counter) <= BigInt(user.totp_last_counter)) {
    return res.status(409).json({ error: 'Dieser TOTP-Code wurde bereits verwendet' });
  }
  const counterUpdate = await pool.query(
    `UPDATE users
        SET totp_enabled=true, totp_failed_attempts=0, totp_locked_until=NULL, totp_last_counter=$1
      WHERE id=$2
        AND (totp_last_counter IS NULL OR totp_last_counter < $1)`,
    [String(result.counter), req.session.user_id]
  );
  if (counterUpdate.rowCount !== 1) {
    return res.status(409).json({ error: 'Dieser TOTP-Code wurde bereits verwendet' });
  }
  await pool.query('UPDATE sessions SET totp_ok = true WHERE sid_hash = $1', [req.session.sid_hash]);
  res.json({ ok: true });
});

app.post('/api/auth/logout', requireSession(false), requireCsrf, async (req, res) => {
  await pool.query('DELETE FROM sessions WHERE sid_hash = $1', [req.session.sid_hash]);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
});

app.get('/api/admin/users', requireSession(true), async (req, res) => {
  if (!['admin', 'management'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
  const { rows } = await pool.query('SELECT id, email, name, role, status, totp_enabled FROM users ORDER BY created_at');
  res.json({ users: rows });
});

app.get('/api/admin/settings', requireSession(true), async (req, res, next) => {
  try {
    if (!['admin', 'management'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
    const settings = await getServerSettings(pool, false);
    res.json({ settings: { ...settings, effectivePublicUrl: settings.publicUrl || process.env.PUBLIC_ORIGIN || '', smtpConfigured: Boolean(smtpConfig({ ...settings, smtpPass: '' })) }, offsite: offsite.configStatus() });
  } catch (err) { next(err); }
});

app.put('/api/admin/settings', requireSession(true), requireCsrf, requireSameOrigin, async (req, res, next) => {
  try {
    if (req.session.role === 'site_lead') return res.status(403).json({ error: 'Keine Berechtigung' });
    if (!['admin', 'management'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
    const body = req.body || {};
    const publicUrl = String(body.publicUrl || '').trim().replace(/\/$/, '');
    if (publicUrl && !/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(publicUrl)) return res.status(400).json({ error: 'Domain muss als vollständige URL angegeben werden, z. B. https://dienstplan.firma.de' });
    const smtpHost = String(body.smtpHost || '').trim();
    const smtpPort = Number(body.smtpPort || 587);
    if (smtpHost && (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535)) return res.status(400).json({ error: 'SMTP-Port ist ungültig' });
    const smtpUser = String(body.smtpUser || '').trim();
    const mailFrom = String(body.mailFrom || '').trim();
    const current = await getServerSettings(pool, false);
    if (String(body.smtpHost || '').trim() !== current.smtpHost && body.smtpHost && !body.smtpPass && !body.clearSmtpPass) {
      return res.status(400).json({ error: 'Beim Wechsel des SMTP-Hosts muss das Passwort neu eingegeben werden' });
    }
    if (String(body.smtpUser || '').trim() !== current.smtpUser && body.smtpUser && !body.smtpPass && !body.clearSmtpPass) {
      return res.status(400).json({ error: 'Beim Wechsel des SMTP-Benutzers muss das Passwort neu eingegeben werden' });
    }
    if (mailFrom && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mailFrom)) return res.status(400).json({ error: 'Absenderadresse ist ungültig' });
    if (smtpUser && !body.smtpPass && !body.clearSmtpPass && !current.hasSmtpPass) {
      return res.status(400).json({ error: 'Für den SMTP-Benutzer fehlt das Passwort' });
    }
    // Automatisches Ausbuchen nach zu langer Pause: 0 bis 480 Minuten (0 = aus).
    const breakAutoRaw = body.breakAutoCheckoutMinutes;
    const breakAutoCheckoutMinutes = breakAutoRaw === undefined || breakAutoRaw === null || breakAutoRaw === ''
      ? current.breakAutoCheckoutMinutes
      : Number(breakAutoRaw);
    if (!Number.isInteger(breakAutoCheckoutMinutes) || breakAutoCheckoutMinutes < 0 || breakAutoCheckoutMinutes > 480) {
      return res.status(400).json({ error: 'Automatisches Ausbuchen muss zwischen 0 (aus) und 480 Minuten liegen' });
    }
    const settings = await saveServerSettings(pool, {
      publicUrl, smtpHost, smtpPort, smtpSecure: Boolean(body.smtpSecure), smtpUser,
      smtpPass: String(body.smtpPass || ''), clearSmtpPass: Boolean(body.clearSmtpPass),
      mailFrom, mailFromName: String(body.mailFromName || '').trim(),
      breakAutoCheckoutMinutes
    });
    res.json({ ok: true, settings: { ...settings, effectivePublicUrl: settings.publicUrl || process.env.PUBLIC_ORIGIN || '', smtpConfigured: Boolean(smtpConfig({ ...settings, smtpPass: '' })) } });
  } catch (err) { next(err); }
});

app.post('/api/admin/settings/test-mail', requireSession(true), requireCsrf, requireSameOrigin, async (req, res, next) => {
  try {
    if (!['admin', 'management'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
    const to = String(req.body?.to || req.session.email || '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return res.status(400).json({ error: 'Ungültige Empfängeradresse' });
    const result = await sendTestMail(pool, to);
    if (result.unavailable) return res.status(400).json({ error: 'SMTP ist noch nicht konfiguriert. Bitte zuerst Host und Absender speichern.' });
    res.json({ ok: true, to });
  } catch (err) {
    res.status(502).json({ error: 'Versand fehlgeschlagen: ' + String(err.message || err) });
  }
});

// --- Datenbank-Backup (nur Administrator/Geschaeftsfuehrung) --------------
// Die Datei liegt ausserhalb des Web-Verzeichnisses und wird nur ueber diese
// Routen mit Berechtigungspruefung ausgeliefert.
const requireBackupAdmin = (req, res) => {
  if (!['admin', 'management'].includes(req.session.role)) {
    res.status(403).json({ error: 'Keine Berechtigung' });
    return false;
  }
  return true;
};

app.get('/api/admin/backup', requireSession(true), async (req, res, next) => {
  try {
    if (!requireBackupAdmin(req, res)) return;
    res.json({ backups: listBackups(), retentionDays: RETENTION_DAYS });
  } catch (err) { next(err); }
});

app.post('/api/admin/backup', requireSession(true), requireCsrf, requireSameOrigin, async (req, res, next) => {
  try {
    if (!requireBackupAdmin(req, res)) return;
    const result = await createBackup(pool);
    await pool.query('INSERT INTO change_log (id, at, employee_id, site_id, data) VALUES ($1, now(), NULL, NULL, $2) ON CONFLICT (id) DO NOTHING',
      [`backup-${Date.now()}`, JSON.stringify({ kind: 'backup_created', user: req.session.email, name: result.name, rows: result.rows })]);
    res.status(201).json(result);
  } catch (err) { next(err); }
});

app.post('/api/admin/backup/upload', requireSession(true), requireCsrf, requireSameOrigin,
  express.raw({ type: ['application/gzip', 'application/octet-stream', 'application/x-gzip'], limit: '200mb' }),
  async (req, res, next) => {
    try {
      if (!requireBackupAdmin(req, res)) return;
      const result = saveUploadedBackup(req.body);
      await pool.query('INSERT INTO change_log (id, at, employee_id, site_id, data) VALUES ($1, now(), NULL, NULL, $2) ON CONFLICT (id) DO NOTHING',
        [`backup-upload-${Date.now()}`, JSON.stringify({ kind: 'backup_uploaded', user: req.session.email, name: result.name, rows: result.rows })]);
      res.status(201).json(result);
    } catch (err) {
      if (err && /Backup|Datei|Format|Tabellen/.test(err.message)) return res.status(400).json({ error: err.message });
      next(err);
    }
  });

app.get('/api/admin/backup/:name', requireSession(true), async (req, res, next) => {
  try {
    if (!requireBackupAdmin(req, res)) return;
    const backup = readBackup(String(req.params.name));
    if (!backup) return res.status(404).json({ error: 'Backup nicht gefunden' });
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${String(req.params.name)}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(backup.buffer);
  } catch (err) { next(err); }
});

app.delete('/api/admin/backup/:name', requireSession(true), requireCsrf, requireSameOrigin, async (req, res, next) => {
  try {
    if (!requireBackupAdmin(req, res)) return;
    if (!deleteBackup(String(req.params.name))) return res.status(404).json({ error: 'Backup nicht gefunden' });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

app.post('/api/admin/backup/:name/restore', requireSession(true), requireCsrf, requireSameOrigin, async (req, res, next) => {
  try {
    if (!requireBackupAdmin(req, res)) return;
    // Schutz vor einem versehentlichen Einspielen: ausdrueckliche Bestaetigung.
    if (String(req.body?.confirm || '') !== 'WIEDERHERSTELLEN') {
      return res.status(400).json({ error: 'Bitte mit confirm="WIEDERHERSTELLEN" bestätigen.' });
    }
    const backup = readBackup(String(req.params.name));
    if (!backup) return res.status(404).json({ error: 'Backup nicht gefunden' });
    const result = await restoreBackup(migrationPool, backup.dump);
    // Auch ein Teilergebnis (Datenbank ok, Dateien fehlen) ist KEIN Erfolg -
    // die Oberflaeche darf keinen gruenen Haken zeigen.
    if (!result.ok) return res.status(422).json({ error: result.error, safetyBackup: result.safetyBackup,
      partial: Boolean(result.partial), dmsFiles: result.dmsFiles || null, journalDir: result.journalDir || null });
    await pool.query('INSERT INTO change_log (id, at, employee_id, site_id, data) VALUES ($1, now(), NULL, NULL, $2) ON CONFLICT (id) DO NOTHING',
      [`restore-${Date.now()}`, JSON.stringify({ kind: 'backup_restored', user: req.session.email, name: req.params.name, rows: result.restored })]);
    res.json({ ok: true, restored: result.restored, safetyBackup: result.safetyBackup });
  } catch (err) { next(err); }
});

// --- Externe Offsite-Sicherung (verschluesselter Upload, S3-kompatibel) ---
app.get('/api/admin/backup/offsite/status', requireSession(true), async (req, res, next) => {
  try {
    if (!requireBackupAdmin(req, res)) return;
    res.json({ configuration: offsite.configStatus(), runs: await offsite.recentRuns(pool) });
  } catch (err) { next(err); }
});

app.post('/api/admin/backup/offsite/run', requireSession(true), requireCsrf, requireSameOrigin, async (req, res, next) => {
  try {
    if (!requireBackupAdmin(req, res)) return;
    const result = await offsite.createAndUploadOffsiteBackup(pool);
    if (result.status === 'ok') {
      await pool.query('INSERT INTO change_log (id, at, employee_id, site_id, data) VALUES ($1, now(), NULL, NULL, $2) ON CONFLICT (id) DO NOTHING',
        [`offsite-${Date.now()}`, JSON.stringify({ kind: 'offsite_backup_ok', user: req.session.email, objectKey: result.objectKey, sha256: result.sha256 })]);
      return res.status(201).json(result);
    }
    if (result.status === 'not_configured') return res.status(503).json(result);
    return res.status(502).json(result);
  } catch (err) { next(err); }
});

app.get('/app', async (req, res, next) => {
  try {
    const session = await loadSession(req);
    if (!session || !session.totp_ok) return res.redirect('/');
    res.sendFile('app.html', { root: path.join(__dirname, 'views') });
  } catch (err) { next(err); }
});

app.get('/api/bootstrap', requireSession(true), async (req, res, next) => {
  try {
    const full = await readState(pool);
    const user = { id: req.session.user_id, name: req.session.name, email: req.session.email, role: req.session.role, employeeId: req.session.employee_id, siteIds: req.session.site_ids || [] };
    const state = filterStateForUser(full, user);
    const settings = await getServerSettings(pool, false);
    state.company = { ...(state.company || {}), emailEnabled: Boolean(smtpConfig({ ...settings, smtpPass: '' }) || process.env.SMTP_HOST), publicUrl: settings.publicUrl || process.env.PUBLIC_ORIGIN || '', archiveEndpoint: '/api/archives' };
    res.json({ user, csrfToken: req.session.csrf_token, version: full._version, state });
  } catch (err) { next(err); }
});

app.patch('/api/state', requireSession(true), requireCsrf, requireSameOrigin, async (req, res, next) => {
  // Ein PATCH ohne Nutzdaten war frueher ein stiller Erfolg: die Version stieg,
  // gespeichert wurde nichts. Das ist eine irrefuehrende Antwort - ablehnen.
  const state = req.body?.state;
  if (!state || typeof state !== 'object' || Array.isArray(state) || Object.keys(state).length === 0) {
    return res.status(400).json({ error: 'Keine Änderungen übermittelt (state fehlt oder ist leer).' });
  }
  const users = state.users;
  if (Array.isArray(users) && users.some(u => u.password && String(u.password).length < 12)) return res.status(400).json({ error: 'Passwort muss mindestens 12 Zeichen haben.' });
  try {
    const user = { id: req.session.user_id, name: req.session.name, email: req.session.email, role: req.session.role, employeeId: req.session.employee_id, siteIds: req.session.site_ids || [] };
    const result = await applyStatePatch(pool, user, req.body?.state, req.body?.version);
    if (result.conflict) return res.status(409).json({ error: 'Konflikt: Der Stand wurde zwischenzeitlich geändert.', version: result.version });
    if (result.forbidden) return res.status(403).json({ error: 'Keine Berechtigung' });
    if (result.validation) return res.status(400).json({ error: result.validation });
    if (result.failed) {
      return res.status(422).json({
        error: `Speichern abgebrochen: ${result.failedCount} Datensatz/Datensätze konnten nicht gespeichert werden – es wurden keine Änderungen übernommen.`,
        failed: result.failed
      });
    }
    res.json({ ok: true, version: result.version, warnings: result.skippedDeletes?.length ? result.skippedDeletes : undefined });
  } catch (err) { next(err); }
});

app.post('/api/requests/:id/decision', requireSession(true), requireCsrf, requireSameOrigin, async (req, res, next) => {
  const client = await pool.connect();
  try {
    if (!['management', 'admin', 'dispatcher', 'site_lead'].includes(req.session.role)) {
      return res.status(403).json({ error: 'Keine Berechtigung' });
    }
    const decision = String(req.body?.decision || '');
    if (!['genehmigt', 'abgelehnt'].includes(decision)) {
      return res.status(400).json({ error: 'Ungültige Entscheidung' });
    }
    await client.query('BEGIN');
    const metaRes = await client.query('SELECT version FROM meta WHERE id=1 FOR UPDATE');
    const expectedVersion = Number(req.body?.version);
    if (!Number.isInteger(expectedVersion) || expectedVersion !== Number(metaRes.rows[0]?.version || 1)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Konflikt: Der Stand wurde zwischenzeitlich geändert.', version: metaRes.rows[0]?.version || 1 });
    }
    const requestRes = await client.query('SELECT id, employee_id, status, data FROM requests WHERE id=$1', [String(req.params.id)]);
    const requestRow = requestRes.rows[0];
    if (!requestRow) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Antrag nicht gefunden' });
    }
    if (requestRow.status !== 'offen') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Antrag wurde bereits bearbeitet' });
    }
    if (req.session.role === 'site_lead') {
      const full = await readState(client);
      const scope = scopeFor(full, {
        id: req.session.user_id,
        role: req.session.role,
        employeeId: req.session.employee_id,
        siteIds: req.session.site_ids || []
      });
      if (!scope.employeeIds.includes(requestRow.employee_id)) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Antrag liegt außerhalb des Objektbereichs' });
      }
    }
    const request = requestRow.data || {};
    const decidedAt = new Date().toISOString();
    await client.query(
      'UPDATE requests SET status=$1, data=jsonb_set(jsonb_set(jsonb_set(data, $2, to_jsonb($3::text), true), $4, to_jsonb($5::text), true), $6, to_jsonb($7::text), true) WHERE id=$8',
      [decision, '{decidedBy}', req.session.name, '{decidedAt}', decidedAt, '{status}', decision, requestRow.id]
    );
    if (decision === 'genehmigt') {
      const from = String(request.from || '').slice(0, 10);
      const to = String(request.to || from).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Ungültiger Antragszeitraum' });
      }
      const start = new Date(`${from}T00:00:00Z`);
      const end = new Date(`${to}T00:00:00Z`);
      for (let d = start; d <= end; d = new Date(d.getTime() + 86400000)) {
        const date = d.toISOString().slice(0, 10);
        await client.query(
          'INSERT INTO absences (id, employee_id, date, data) VALUES ($1,$2,$3,$4)',
          [`a-${requestRow.id}-${date}`, requestRow.employee_id, date, {
            id: `a-${requestRow.id}-${date}`,
            employeeId: requestRow.employee_id,
            date,
            type: request.type === 'Wunschfrei' ? 'Wunschfrei' : 'Urlaub',
            note: request.note || '',
            requestId: requestRow.id
          }]
        );
      }
    }
    const updated = await client.query('UPDATE meta SET version=version+1 WHERE id=1 RETURNING version');
    await client.query(
      'INSERT INTO audit_log (actor_id, action, detail) VALUES ($1,$2,$3)',
      [req.session.user_id, 'request_decision', { requestId: requestRow.id, employeeId: requestRow.employee_id, decision }]
    );
    await client.query('COMMIT');
    res.json({ ok: true, version: updated.rows[0].version });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

app.post('/api/mail/matrices', requireSession(true), requireCsrf, requireSameOrigin, async (req, res, next) => {
  try {
    if (!['management', 'admin', 'dispatcher', 'site_lead'].includes(req.session.role)) return res.status(403).json({ error: 'Keine Berechtigung' });
    const monthKey = String(req.body?.month || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(monthKey)) return res.status(400).json({ error: 'Ungültiger Monat' });
    const full = await readState(pool);
    const user = { id: req.session.user_id, name: req.session.name, email: req.session.email, role: req.session.role, employeeId: req.session.employee_id, siteIds: req.session.site_ids || [] };
    let siteIds = Array.isArray(req.body?.siteIds) && req.body.siteIds.length ? req.body.siteIds : full.sites.map(s => s.id);
    if (req.session.role === 'site_lead') {
      const scope = scopeFor(full, user);
      siteIds = siteIds.filter(id => scope.siteIds.includes(id));
      if (!siteIds.length) return res.status(403).json({ error: 'Keine Objekte im eigenen Bereich' });
    }
    const result = await sendMatrices(pool, full, { monthKey, siteIds, user });
    if (result.unavailable) return res.status(503).json({ error: 'SMTP ist nicht konfiguriert.' });
    res.json(result);
  } catch (err) { next(err); }
});

app.get('/api/archives', requireSession(true), async (req, res, next) => {
  try {
    const siteId = String(req.query.siteId || '');
    const month = String(req.query.month || '');
    if (!siteId || !month) return res.status(400).json({ error: 'siteId und month erforderlich' });
    if (req.session.role === 'employee') return res.status(403).json({ error: 'Keine Berechtigung für Archivdaten' });
    if (req.session.role === 'site_lead') {
      const full = await readState(pool);
      const user = { id: req.session.user_id, role: req.session.role, siteIds: req.session.site_ids || [] };
      if (!scopeFor(full, user).siteIds.includes(siteId)) return res.status(403).json({ error: 'Keine Berechtigung' });
    }
    const { rows } = await pool.query('SELECT * FROM schedule_versions WHERE site_id = $1 AND month = $2 ORDER BY version', [siteId, month]);
    res.json({ siteId, month, versions: rows.map(r => ({ version: r.version, siteId: r.site_id, siteName: r.site_name, month: r.month, monthLabel: r.month_label, createdAt: r.created_at, createdBy: r.created_by, recipients: r.recipients, shiftCount: r.shift_count, storage: 'server' })) });
  } catch (err) { next(err); }
});

const { createDmsRouter } = require('./dms/dms-router');
const { hardenAuditTable } = require('./dms/dms-audit');
app.use('/api/dms', createDmsRouter({
  pool,
  requireSession,
  requireCsrf,
  requireSameOrigin
}));

app.use('/api/time-tracking', createTimeTrackingRouter({
  pool,
  requireSession,
  requireCsrf,
  requireSameOrigin,
  settingsSecret: process.env.SETTINGS_SECRET
}));

app.use('/api/wachbuch', createWachbuchRouter({
  pool,
  requireSession,
  requireCsrf,
  requireSameOrigin
}));

app.use(express.static(PUBLIC_DIR, { dotfiles: 'deny', index: 'index.html', maxAge: 0, etag: true, setHeaders: (res, filePath) => { if (/\.(html|js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'no-store'); } }));
app.get(/.*/, (_req, res) => res.sendFile('index.html', { root: PUBLIC_DIR }));
app.use((err, _req, res, _next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Der Datensatz ist zu groß. Die Änderung wurde nicht gespeichert; bitte den Administrator kontaktieren oder die Datenmenge reduzieren.' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Ungültiger JSON-Body.' });
  }
  console.error(err);
  res.status(500).json({ error: 'Interner Fehler' });
});

async function migrate(targetPool = pool) {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  await targetPool.query(schema);
  const migrationDir = path.join(__dirname, '..', 'db', 'migrations');
  if (fs.existsSync(migrationDir)) {
    const files = fs.readdirSync(migrationDir)
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort((a, b) => a.localeCompare(b, 'de'));
    for (const name of files) {
      const sql = fs.readFileSync(path.join(migrationDir, name), 'utf8');
      await targetPool.query(sql);
    }
  }
}

async function seed() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD || '');
  if (String(process.env.SETTINGS_SECRET || '').length < 32) throw new Error('SETTINGS_SECRET muss mindestens 32 Zeichen lang sein');
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('ADMIN_EMAIL fehlt oder ist ungültig');
  if (password.length < 16) throw new Error('ADMIN_PASSWORD muss mindestens 16 Zeichen lang sein');
  const name = process.env.ADMIN_NAME || 'Administrator';
  const { rows } = await pool.query('SELECT id FROM users WHERE lower(email) = $1', [email]);
  if (!rows.length) {
    await pool.query(
      'INSERT INTO users (id, email, name, role, password_hash, status) VALUES ($1,$2,$3,$4,$5,$6)',
      ['u-admin', email, name, 'admin', scryptHash(password), 'Aktiv']
    );
    console.log(`Admin angelegt: ${email}`);
  }
}

async function seedTestData() {
  await pool.query("INSERT INTO meta (id, version) VALUES (1,1) ON CONFLICT (id) DO NOTHING");
  if (process.env.SEED_TEST_DATA !== 'true') return;
  if (process.env.NODE_ENV === 'production') return;
  const testPassword = String(process.env.TEST_DATA_PASSWORD || '');
  if (testPassword.length < 16) throw new Error('TEST_DATA_PASSWORD muss mindestens 16 Zeichen lang sein');
  const count = await pool.query('SELECT count(*)::int AS n FROM employees');
  if (count.rows[0].n > 0) return;
  const seedFile = path.join(__dirname, '..', 'db', 'seed-state.json');
  if (!fs.existsSync(seedFile)) return;
  const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
  for (const u of seed.users || []) {
    await pool.query(
      `INSERT INTO users (id,email,name,role,password_hash,employee_id,site_ids,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
      [u.id, u.email, u.name, u.role, scryptHash(testPassword), u.employeeId || null, JSON.stringify(u.siteIds || []), u.status || 'Aktiv']
    );
  }
  for (const e of seed.employees || []) await pool.query('INSERT INTO employees (id, number, data) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING', [e.id, e.number || '', e]);
  for (const c of seed.customers || []) await pool.query('INSERT INTO customers (id, data) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', [c.id, c]);
  for (const s of seed.sites || []) await pool.query('INSERT INTO sites (id, customer_id, data) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING', [s.id, s.customerId || null, s]);
  for (const s of seed.shifts || []) await pool.query('INSERT INTO shifts (id, site_id, date, start_time, end_time, employee_id, data) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING', [s.id, s.siteId, s.date, s.start, s.end, s.employeeId || null, s]);
  for (const a of seed.absences || []) await pool.query('INSERT INTO absences (id, employee_id, date, data) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING', [a.id, a.employeeId, a.date, a]);
  for (const r of seed.requests || []) await pool.query('INSERT INTO requests (id, employee_id, status, data) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING', [r.id, r.employeeId, r.status || 'offen', r]);
  for (const c of seed.coverages || []) await pool.query('INSERT INTO coverages (id, user_id, site_id, from_date, to_date, data) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING', [c.id, c.userId, c.siteId, c.from, c.to, c]);
  for (const c of seed.changeLog || []) await pool.query('INSERT INTO change_log (id, at, employee_id, site_id, data) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING', [c.id, c.at || new Date().toISOString(), c.employeeId || null, c.siteId || null, c]);
  for (const [employeeId, seenAt] of Object.entries(seed.changeSeen || {})) await pool.query('INSERT INTO change_seen (employee_id, seen_at) VALUES ($1,$2) ON CONFLICT (employee_id) DO NOTHING', [employeeId, seenAt]);
  await pool.query('INSERT INTO settings (id, data) VALUES (1,$1) ON CONFLICT (id) DO NOTHING', [stripSecrets(seed.company || {})]);
  await pool.query('UPDATE meta SET last_dispatch_at = $1, highlights_cleared_at = $2 WHERE id = 1', [seed.lastDispatchAt || null, seed.highlightsClearedAt || null]);
  console.log(`Testdaten geladen (${(seed.employees || []).length} Mitarbeiter).`);
}

async function waitForDb() {
  for (let i = 0; i < 30; i++) {
    try { await pool.query('SELECT 1'); return; } catch (_) { await new Promise(r => setTimeout(r, 1000)); }
  }
  throw new Error('Datenbank nicht erreichbar');
}

(async () => {
  // Fail-closed: In der Produktion darf der Server ohne gültigen
  // Signatur-Digest der Terminal-App nicht starten.
  const configError = productionConfigError();
  if (configError) throw new Error(configError);
  await waitForDb();
  const runtimeRole = roleFromConnectionString(runtimeConnectionString);
  const migrationRole = roleFromConnectionString(migrationConnectionString);
  const separateRoles = Boolean(runtimeRole && migrationRole && runtimeRole !== migrationRole);
  await migrate(migrationPool);
  // DMS-Audit-Rechte erst NACH den Migrationen sperren: dms_audit existiert
  // dann (Migration 013). Vorher wäre der REVOKE ein Fehler und wäre
  // wirkungslos - genau das war der frische-Datenbank-Bug.
  try {
    await hardenAuditTable(migrationPool);
    if (separateRoles) await separateAuditRoles(migrationPool, runtimeRole);
    else console.log('[DMS] Eine Rolle fuer Migration und Laufzeit konfiguriert - Least-Privilege-Trennung nicht aktiv. Setze MIGRATION_DATABASE_URL und eine separate Runtime-Rolle fuer die volle Absicherung.');
  } catch (error) {
    if (separateRoles) {
      // Fail-closed: ohne gesetzte Trennung wäre die Laufzeitrolle
      // öffentlich Eigentümer/Superuser oder hatte Schreibrechte auf dem Audit.
      console.error('[DMS] Least-Privilege-Trennung nicht erfolgreich, Server startet nicht:', error.message);
      throw error;
    }
    // Single-Role-Mode: bestehende Installationen bleiben nutzbar; der Fehler
    // ist sichtbar im Log, aber nicht still.
    console.error('[DMS] Audit-Rechte konnten nicht gesperrt werden (Single-Role):', error.message);
  }
  await seed();
  await seedTestData();
  // Absturz-Recovery nach Migrationen/Seeds, VOR dem HTTP-Listener: Ein harter
  // Absturz zwischen Datei-Swap und DB-Commit würde beim Neustart sonst nicht
  // behoben. Der Server darf normale Benutzer erst nach einer erfolgreichen
  // Recovery freigeben (fail closed: Fehler -> kein Listen, Prozess exit 1).
  const recovery = await recoverInterruptedRestore(migrationPool);
  if (recovery.errors.length > 0) {
    throw new Error(`Absturz-Recovery unvollständig, Server startet nicht: ${recovery.errors.join('; ')}`);
  }
  if (recovery.recovered > 0 || recovery.kept > 0) {
    console.log(`[backup] Absturz-Recovery: ${recovery.recovered} zurückgerollt, ${recovery.kept} beibehalten`);
  }
  app.listen(PORT, HOST, () => console.log(`Wachtwerk Pro läuft auf http://${HOST}:${PORT}`));
})().catch((err) => { console.error(err); process.exit(1); });