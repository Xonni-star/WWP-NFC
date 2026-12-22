'use strict';

const crypto = require('crypto');

function key() {
  const secret = process.env.SETTINGS_SECRET || '';
  if (!secret) throw new Error('SETTINGS_SECRET fehlt');
  return crypto.createHash('sha256').update(secret).digest();
}

function encrypt(text) {
  if (!text) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}

function decrypt(payload) {
  if (!payload) return '';
  try {
    const [ivB64, tagB64, dataB64] = String(payload).split('.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  } catch (_) { return ''; }
}

async function getServerSettings(pool, reveal = false) {
  const { rows } = await pool.query('SELECT * FROM server_settings WHERE id = 1');
  const r = rows[0] || {};
  return {
    publicUrl: r.public_url || '',
    smtpHost: r.smtp_host || '',
    smtpPort: r.smtp_port || 587,
    smtpSecure: Boolean(r.smtp_secure),
    smtpUser: r.smtp_user || '',
    smtpPass: reveal ? decrypt(r.smtp_pass_enc) : '',
    hasSmtpPass: Boolean(r.smtp_pass_enc),
    mailFrom: r.mail_from || '',
    mailFromName: r.mail_from_name || '',
    // Automatisches Ausbuchen nach zu langer Pause (0 = aus).
    breakAutoCheckoutMinutes: r.break_auto_checkout_minutes ?? 30,
    updatedAt: r.updated_at || null
  };
}

async function saveServerSettings(pool, input) {
  const current = await getServerSettings(pool, true);
  const hostChanged = String(input.smtpHost || '') !== String(current.smtpHost || '');
  const userChanged = String(input.smtpUser || '') !== String(current.smtpUser || '');
  if ((hostChanged || userChanged) && !input.smtpPass && !input.clearSmtpPass) {
    throw new Error('Bei Änderung von SMTP-Host oder -Benutzer muss das Passwort neu eingegeben werden');
  }
  const passEnc = input.smtpPass ? encrypt(input.smtpPass) : (input.clearSmtpPass ? null : (current.smtpPass ? encrypt(current.smtpPass) : null));
  await pool.query(
    `INSERT INTO server_settings (id, public_url, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_enc, mail_from, mail_from_name, break_auto_checkout_minutes, updated_at)
     VALUES (1,$1,$2,$3,$4,$5,$6,$7,$8,$9,now())
     ON CONFLICT (id) DO UPDATE SET public_url=EXCLUDED.public_url, smtp_host=EXCLUDED.smtp_host, smtp_port=EXCLUDED.smtp_port, smtp_secure=EXCLUDED.smtp_secure, smtp_user=EXCLUDED.smtp_user, smtp_pass_enc=EXCLUDED.smtp_pass_enc, mail_from=EXCLUDED.mail_from, mail_from_name=EXCLUDED.mail_from_name, break_auto_checkout_minutes=EXCLUDED.break_auto_checkout_minutes, updated_at=now()`,
    [input.publicUrl || null, input.smtpHost || null, Number(input.smtpPort) || 587, Boolean(input.smtpSecure), input.smtpUser || null, passEnc, input.mailFrom || null, input.mailFromName || null, Number.isFinite(Number(input.breakAutoCheckoutMinutes)) ? Number(input.breakAutoCheckoutMinutes) : 30]
  );
  return getServerSettings(pool, false);
}

module.exports = { getServerSettings, saveServerSettings };
