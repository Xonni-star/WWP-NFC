'use strict';

// Erlaubte Browser-Origins für zustandsändernde Anfragen (CSRF-/Origin-Schutz).
// PUBLIC_ORIGIN bleibt die Produktions-Origin. ALLOWED_ORIGINS (kommagetrennt)
// ergänzt weitere Origins, z. B. einen Testzugang unter einer anderen Domain.
// settings.publicUrl wird vom Aufrufer zusätzlich übergeben.

function normalizeOrigin(value) {
  return String(value || '').trim().replace(/\/$/, '');
}

function isSameHost(origin, host) {
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch (_) {
    return false;
  }
}

function allowedOrigins(env = process.env, settingsPublicUrl = '') {
  const entries = [
    env.PUBLIC_ORIGIN,
    ...String(env.ALLOWED_ORIGINS || '').split(','),
    settingsPublicUrl
  ];
  return [...new Set(entries.map(normalizeOrigin).filter(Boolean))];
}

function isAllowedOrigin(origin, env = process.env, settingsPublicUrl = '') {
  return allowedOrigins(env, settingsPublicUrl).includes(origin);
}

module.exports = { normalizeOrigin, isSameHost, allowedOrigins, isAllowedOrigin };
