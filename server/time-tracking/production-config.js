'use strict';

// Produktionssicherheit: Signatur-Digest und freigegebene App-Versionen.
//
// Regeln:
//  - In der Produktion ist ANDROID_SIGNING_SHA256 PFLICHT. Fehlt sie oder ist
//    sie ungültig, startet die Produktion nicht (fail-closed) - eine Prüfung
//    ohne Signatur-Digest darf es dort nicht geben.
//  - Der Digest wird normalisiert (Doppelpunkte entfernen, Kleinschreibung)
//    und muss genau 64 hexadezimale Zeichen haben.
//  - App-Versionen: eine Mindestversion, unter der neue Geräte abgewiesen
//    werden. Die attestierte Version (aus der Attestation) hat Vorrang vor
//    der vom Client gemeldeten.

const MIN_ANDROID_VERSION_CODE = 13;

function normalizeDigest(value) {
  return String(value || '').replace(/:/g, '').trim().toLowerCase();
}

function isValidDigest(value) {
  return /^[0-9a-f]{64}$/.test(normalizeDigest(value));
}

// Prüft die Produktionskonfiguration. Rückgabe: null (ok) oder Fehlertext.
function productionConfigError(env = process.env) {
  if (env.NODE_ENV !== 'production') return null;
  const digest = env.ANDROID_SIGNING_SHA256;
  if (digest === undefined || String(digest).trim() === '') {
    return 'ANDROID_SIGNING_SHA256 fehlt: In der Produktion muss der Signatur-Digest der Terminal-App festgelegt sein.';
  }
  if (!isValidDigest(digest)) {
    return 'ANDROID_SIGNING_SHA256 ist ungültig: erwartet werden 64 hexadezimale Zeichen (Doppelpunkte sind erlaubt).';
  }
  return null;
}

// Versionsprüfung: Nur freigegebene App-Versionen dürfen neue Geräte registrieren.
// versionCode kann aus der attestierten App-ID (AttestationApplicationId) oder,
// wenn nicht attestiert, aus den Client-Metadaten stammen - die Herkunft wird
// mitgegeben, damit sie nachvollziehbar bleibt.
function checkAndroidVersion(versionCode, { minVersion = MIN_ANDROID_VERSION_CODE } = {}) {
  const code = Number(versionCode);
  if (!Number.isFinite(code) || code <= 0) {
    return { ok: false, reason: 'App-Version ist unbekannt', code: 'app_version_unknown' };
  }
  if (code < minVersion) {
    return {
      ok: false,
      reason: `App-Version zu alt (versionCode ${code}, mindestens ${minVersion} erforderlich). Bitte Terminal aktualisieren.`,
      code: 'app_version_too_old'
    };
  }
  return { ok: true };
}

module.exports = {
  MIN_ANDROID_VERSION_CODE,
  normalizeDigest,
  isValidDigest,
  productionConfigError,
  checkAndroidVersion
};
