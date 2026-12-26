'use strict';

const PDFDocument = require('pdfkit');
const nodemailer = require('nodemailer');
const { getServerSettings } = require('./settings');

function smtpConfig(settings) {
  const s = settings || {};
  const host = s.smtpHost || process.env.SMTP_HOST || '';
  if (!host) return null;
  const port = Number(s.smtpPort || process.env.SMTP_PORT || 1025);
  const secure = s.smtpHost ? Boolean(s.smtpSecure) : process.env.SMTP_SECURE === 'true';
  return {
    host,
    port,
    secure,
    requireTLS: !secure && port !== 1025,
    tls: { rejectUnauthorized: true },
    auth: (s.smtpUser || process.env.SMTP_USER)
      ? { user: s.smtpUser || process.env.SMTP_USER, pass: s.smtpUser ? (s.smtpPass || '') : (process.env.SMTP_PASS || '') }
      : undefined
  };
}

function mailFrom(settings) {
  const s = settings || {};
  const address = String(s.mailFrom || process.env.MAIL_FROM || 'dienstplan@example.invalid').trim();
  const rawName = String(s.mailFromName || process.env.MAIL_FROM_NAME || 'Wachtwerk');
  // CR/LF in the display name would allow header injection; strip them and quotes.
  const name = rawName.replace(/[\r\n]+/g, ' ').replace(/"/g, '').trim().slice(0, 100) || 'Wachtwerk';
  return `"${name}" <${address}>`;
}

const timeToMin = (t) => {
  const [h, m] = String(t || '00:00').split(':').map(Number);
  return h * 60 + (m || 0);
};
const shiftDuration = (s) => {
  let d = timeToMin(s.end) - timeToMin(s.start);
  if (d <= 0) d += 1440;
  return d;
};
const shiftCode = (s) => {
  const custom = String(s.code || '').trim().toUpperCase();
  if (custom) return custom.slice(0, 3);
  const label = String(s.label || '').toLowerCase();
  const start = s.start || '';
  if (label.includes('früh') || start === '06:00') return 'F';
  if (label.includes('spät') || start === '14:00') return 'S';
  if (label.includes('nacht') || start === '22:00' || timeToMin(s.end) <= timeToMin(s.start)) return 'N';
  return 'T';
};
const pad = (n) => String(n).padStart(2, '0');

function monthMeta(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const date = new Date(y, m - 1, 1);
  return {
    year: y, month: m, days: new Date(y, m, 0).getDate(),
    label: new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' }).format(date)
  };
}

function matrixPdf(employee, state, monthKey) {
  const meta = monthMeta(monthKey);
  const shifts = state.shifts.filter(s => s.employeeId === employee.id && s.date.startsWith(monthKey));
  const absences = state.absences.filter(a => a.employeeId === employee.id && a.date.startsWith(monthKey));
  const planned = shifts.reduce((sum, s) => sum + shiftDuration(s) / 60, 0);
  const company = state.company || {};
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
  const chunks = [];
  doc.on('data', c => chunks.push(c));
  const done = new Promise(resolve => doc.on('end', () => resolve(Buffer.concat(chunks))));

  doc.font('Helvetica-Bold').fontSize(14).text(company.name || 'Wachtwerk', 30, 26);
  doc.font('Helvetica').fontSize(9).fillColor('#555').text('Monatsmatrix · ' + meta.label, 30, 44);
  doc.fillColor('#111');

  if (company.logoDataUrl && /^data:image\/(png|jpeg|jpg);base64,/.test(company.logoDataUrl)) {
    try {
      const base64 = company.logoDataUrl.split(',')[1];
      doc.image(Buffer.from(base64, 'base64'), 690, 24, { fit: [120, 42], align: 'right' });
    } catch (_) {}
  }

  doc.font('Helvetica-Bold').fontSize(12).text(`${employee.first} ${employee.last}`, 30, 70);
  doc.font('Helvetica').fontSize(9).fillColor('#555')
    .text(`${employee.number || ''} · ${employee.role || ''} · Soll ${employee.hours || 0} h · Ist ${planned.toFixed(1)} h`, 30, 86);
  doc.fillColor('#111');

  const days = meta.days;
  const x0 = 30, y0 = 115, colW = (842 - 60) / days, rowH = 24;
  doc.lineWidth(0.5).strokeColor('#c9d4e2');
  doc.moveTo(x0, y0).lineTo(842 - 30, y0).stroke();
  for (let i = 0; i <= days; i++) doc.moveTo(x0 + i * colW, y0).lineTo(x0 + i * colW, y0 + rowH * 2).stroke();
  doc.moveTo(x0, y0 + rowH).lineTo(842 - 30, y0 + rowH).stroke();
  doc.moveTo(x0, y0 + rowH * 2).lineTo(842 - 30, y0 + rowH * 2).stroke();

  for (let i = 0; i < days; i++) {
    const date = `${monthKey}-${pad(i + 1)}`;
    const d = new Date(meta.year, meta.month - 1, i + 1);
    const weekday = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][d.getDay()];
    const dayShifts = shifts.filter(s => s.date === date);
    const absence = absences.find(a => a.date === date);
    const code = dayShifts.length ? dayShifts.map(shiftCode).join('/') : absence ? (/krank/i.test(absence.type) ? 'K' : /wunsch/i.test(absence.type) ? 'W' : 'U') : '-';
    doc.font('Helvetica-Bold').fontSize(6).fillColor('#111').text(pad(i + 1), x0 + i * colW + 3, y0 + 4);
    doc.font('Helvetica').fontSize(5).fillColor('#777').text(weekday, x0 + i * colW + 3, y0 + 12);
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#111').text(code, x0 + i * colW + colW / 2 - 4, y0 + rowH + 7);
  }

  doc.font('Helvetica').fontSize(7).fillColor('#555')
    .text('F Früh · S Spät · N Nacht · T Tagdienst · U Urlaub · K Krank · W Wunschfrei · - Frei', 30, y0 + rowH * 2 + 14);
  doc.text(`Geplant: ${planned.toFixed(1)} h · Vertraglich: ${employee.hours || 0} h`, 30, y0 + rowH * 2 + 26);
  doc.end();
  return done;
}

// Empfaenger der Monatsmatrix: Grundzuweisung (e.sites) oder eine befristete
// Zuweisung, die den Monat beruehrt (from <= Monatsende und to >= Monatsanfang),
// oder eine Dienstzuweisung in genau diesem Monat am Objekt. Abgelaufene
// befristete Zuweisungen (to vor dem Monat) begruenden keinen Versand; jede
// Adresse wird nur einmal angeschrieben (Gross-/Kleinschreibung egal).
function recipientsFor(state, siteIds, monthKey) {
  const monthStart = `${monthKey}-01`;
  const [year, month] = String(monthKey).split('-').map(Number);
  const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const candidates = state.employees.filter(e => e.status !== 'Archiviert' && e.email).filter(e =>
    (e.sites || []).some(id => siteIds.includes(id)) ||
    (e.tempAssignments || []).some(t => t && t.siteId && t.from && t.to
      && siteIds.includes(t.siteId) && t.from <= monthEnd && t.to >= monthStart) ||
    state.shifts.some(s => s.employeeId === e.id && siteIds.includes(s.siteId) && s.date.startsWith(monthKey))
  );
  const seen = new Set();
  return candidates.filter(e => {
    const key = String(e.email).trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function sendMatrices(pool, state, options) {
  const { monthKey, siteIds, user } = options;
  const settings = await getServerSettings(pool, true);
  const smtp = smtpConfig(settings);
  if (!smtp) return { unavailable: true };
  const recipients = recipientsFor(state, siteIds, monthKey);
  if (!recipients.length) return { sent: 0, failed: 0, versions: [] };

  const transport = nodemailer.createTransport(smtp);
  const from = mailFrom(settings);
  const meta = monthMeta(monthKey);
  let sent = 0, failed = 0, lastError = '';
  const sentEmployees = [];
  for (const employee of recipients) {
    try {
      const pdf = await matrixPdf(employee, state, monthKey);
      await transport.sendMail({
        from,
        to: employee.email,
        subject: `Ihr persönlicher Dienstplan – ${meta.label}`,
        text: `Guten Tag ${employee.first},\n\nanbei Ihre persönliche Monatsmatrix für ${meta.label}.\n\nMit freundlichen Grüßen\n${state.company?.name || 'Wachtwerk'}`,
        attachments: [{ filename: `dienstplan-${employee.number || employee.id}-${monthKey}.pdf`, content: pdf, contentType: 'application/pdf' }]
      });
      sent++; sentEmployees.push(employee.id);
    } catch (err) { failed++; lastError = String(err.message || err); }
  }

  if (sentEmployees.length) {
    const now = new Date().toISOString();
    for (const employeeId of sentEmployees) {
      await pool.query('INSERT INTO change_seen (employee_id, seen_at) VALUES ($1,$2) ON CONFLICT (employee_id) DO UPDATE SET seen_at = EXCLUDED.seen_at', [employeeId, now]);
    }
  }

  const versions = [];
  for (const siteId of siteIds) {
    const site = state.sites.find(s => s.id === siteId);
    if (!site) continue;
    const siteShifts = state.shifts.filter(s => s.siteId === siteId && s.date.startsWith(monthKey));
    if (!siteShifts.length) continue;
    const empIds = new Set(siteShifts.map(s => s.employeeId).filter(Boolean));
    const snapshot = {
      site: { id: site.id, name: site.name, address: site.address, shiftModels: site.shiftModels || [] },
      month: monthKey, monthLabel: meta.label,
      shifts: siteShifts,
      employees: state.employees.filter(e => empIds.has(e.id)).map(e => ({ id: e.id, name: `${e.first} ${e.last}`, number: e.number, email: e.email })),
      totals: { shifts: siteShifts.length, filled: siteShifts.filter(s => s.employeeId).length, open: siteShifts.filter(s => !s.employeeId).length, hours: Number(siteShifts.reduce((a, s) => a + shiftDuration(s) / 60, 0).toFixed(1)) }
    };
    const { rows } = await pool.query('SELECT COALESCE(max(version),0) AS v FROM schedule_versions WHERE site_id = $1 AND month = $2', [siteId, monthKey]);
    const version = Number(rows[0].v) + 1;
    await pool.query(
      `INSERT INTO schedule_versions (site_id, site_name, month, month_label, version, created_by, recipients, shift_count, snapshot)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [siteId, site.name, monthKey, meta.label, version, user.name, recipients.length, siteShifts.length, snapshot]
    );
    versions.push({ siteId, version });
  }
  return { sent, failed, versions, lastError };
}

async function sendTestMail(pool, to) {
  const settings = await getServerSettings(pool, true);
  const smtp = smtpConfig(settings);
  if (!smtp) return { unavailable: true };
  const transport = nodemailer.createTransport(smtp);
  await transport.sendMail({
    from: mailFrom(settings),
    to,
    subject: 'Wachtwerk · Testmail',
    text: 'Diese Testmail bestätigt, dass der serverseitige SMTP-Versand in Wachtwerk funktioniert.'
  });
  return { sent: 1 };
}

module.exports = { sendMatrices, matrixPdf, recipientsFor, monthMeta, sendTestMail, smtpConfig, mailFrom };
