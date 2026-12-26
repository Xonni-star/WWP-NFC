// Append-only-Audit für das Online-Wachbuch.
//
// Jede Zeile enthält die Prüfsumme der vorherigen Zeile (prev_hash) und eine
// eigene SHA-256-Prüfsumme über alle Inhalte inklusive prev_hash. Die Kette
// wird bei jedem Schreiben fortgesetzt und kann später vollständig verifiziert
// werden. UPDATE/DELETE/TRUNCATE werden per Trigger in der Migration verhindert.
'use strict';

const crypto = require('crypto');

const EMPTY_HASH = '0'.repeat(64);

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

// Stabile JSON-Serialisierung: Objektschlüssel werden sortiert, damit die
// Prüfsumme nicht von der Einfüge-Reihenfolge abhängt.
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function normalizeDetail(detail) {
  return detail && typeof detail === 'object' && !Array.isArray(detail) ? detail : {};
}

// Die Auditzeit liegt als TIMESTAMPTZ (Mikrosekunden) in der Datenbank, der
// Hash wurde über die ISO-Zeichenkette mit Millisekunden berechnet. Vor der
// Verifikation auf Millisekunden kürzen, sonst weicht die Prüfsumme ab.
function auditAt(value) {
  return new Date(value).toISOString().replace(/\.\d{3}\d+Z$/, (match) => match.slice(0, 4) + 'Z');
}

async function appendAudit(client, user, entry) {
  const at = auditAt(new Date().toISOString());
  const detail = normalizeDetail(entry.detail || {});
  // Die Zustandszeile wird gesperrt, damit parallele Schreibzugriffe die
  // Kette nicht verletzen. Die Transaktion des Aufrufers bleibt offen.
  // Fehlt die Zeile (z. B. nach einer manuellen Rücksetzung), wird sie neu
  // angelegt; der Zustand startet dann am Empty-Hash.
  await client.query(
    `INSERT INTO wachbuch_audit_state (id, last_hash) VALUES (1, $1)
     ON CONFLICT (id) DO NOTHING`,
    [EMPTY_HASH]
  );
  const state = await client.query('SELECT last_hash FROM wachbuch_audit_state WHERE id = 1 FOR UPDATE');
  const prevHash = state.rows[0]?.last_hash || EMPTY_HASH;
  const payload = {
    v: 1,
    at,
    actor_id: entry.actor_id || user?.id || null,
    action: String(entry.action),
    entity_type: String(entry.entity_type),
    entity_id: entry.entity_id || null,
    result: entry.result || 'ok',
    reason: entry.reason || null,
    detail: stableStringify(detail),
    before_hash: entry.before_hash || null,
    after_hash: entry.after_hash || null,
    prev_hash: prevHash
  };
  const hash = sha256(JSON.stringify(payload));
  await client.query(
    `INSERT INTO wachbuch_audit
       (at, actor_id, action, entity_type, entity_id, result, reason, detail, prev_hash, hash, before_hash, after_hash, schema_version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1)`,
    [
      at, payload.actor_id, payload.action, payload.entity_type, payload.entity_id,
      payload.result, payload.reason, detail, prevHash, hash,
      payload.before_hash, payload.after_hash
    ]
  );
  await client.query('UPDATE wachbuch_audit_state SET last_hash = $1, last_at = now() WHERE id = 1', [hash]);
  return hash;
}

// Für verweigerte Zugriffe/lesende Sicherheitsereignisse: eigene kleine
// Transaktion. Ein Auditfehler darf einen 403/404 nicht zusätzlich zum
// Antwortfehler machen, darf aber nicht stillschweigend bleiben.
async function appendAuditSafe(pool, user, entry) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await appendAudit(client, user, { ...entry, result: entry.result || 'denied' });
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Wachbuch-Audit-Fehler (nicht blockierend):', error.message);
    return false;
  } finally {
    client.release();
  }
}

function verifyEntry(row) {
  const payload = {
    v: 1,
    at: auditAt(row.at),
    actor_id: row.actor_id,
    action: row.action,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    result: row.result,
    reason: row.reason,
    detail: stableStringify(row.detail || {}),
    before_hash: row.before_hash || null,
    after_hash: row.after_hash || null,
    prev_hash: row.prev_hash
  };
  return sha256(JSON.stringify(payload)) === row.hash;
}

// Prueft die Hash-Kette des Wachbuch-Audits. Standardmaessig wird die
// VOLLSTAENDIGE Kette sequenziell in Seiten (Keyset-Pagination ueber id,
// REPEATABLE-READ-Snapshot) geprueft - unabhaengig von der Gesamtzahl, mit
// begrenztem Speicher pro Seite. Am Ende wird der gespeicherte letzte Hash in
// wachbuch_audit_state gegen den tatsaechlich letzten Eintrag geprueft.
// Ein explizites `limit` prueft nur die ersten N Eintraege; ein solcher
// Teillauf meldet NIE `ok: true`, sondern `complete: false`/`partial: true`.
async function verifyAudit(pool, { limit = null, batchSize = 500 } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const total = Number((await client.query('SELECT count(*)::int AS n FROM wachbuch_audit')).rows[0].n);
    const hasLimit = limit !== null && limit !== undefined && limit !== '';
    const cap = hasLimit ? Math.min(Math.max(Number(limit) || 0, 0), total) : total;
    let previous = EMPTY_HASH;
    let lastId = 0;
    let checked = 0;
    let lastHash = EMPTY_HASH;
    const errors = [];
    while (checked < cap) {
      const pageSize = Math.min(Math.max(Number(batchSize) || 500, 1), cap - checked);
      const { rows } = await client.query(
        `SELECT id, at, actor_id, action, entity_type, entity_id, result, reason, detail,
                prev_hash, hash, before_hash, after_hash
         FROM wachbuch_audit
         WHERE id > $1
         ORDER BY id ASC
         LIMIT $2`,
        [lastId, pageSize]
      );
      if (!rows.length) break;
      for (const row of rows) {
        const prevMismatch = row.prev_hash !== previous;
        const hashMismatch = !verifyEntry(row);
        if ((prevMismatch || hashMismatch) && errors.length < 20) {
          errors.push({ id: row.id, reason: prevMismatch ? 'prev_hash weicht ab' : 'hash stimmt nicht' });
        }
        previous = row.hash;
        lastHash = row.hash;
        lastId = row.id;
        checked += 1;
      }
    }
    const complete = checked === total;
    // Zustandshash: nur eindeutig pruefbar, wenn die ganze Kette geprueft wurde.
    let stateOk = null;
    if (complete) {
      const stateRow = (await client.query('SELECT last_hash FROM wachbuch_audit_state WHERE id = 1')).rows[0];
      const stored = stateRow?.last_hash || null;
      const expected = total === 0 ? EMPTY_HASH : lastHash;
      stateOk = stored === expected;
      if (!stateOk && errors.length < 20) {
        errors.push({ id: null, reason: 'wachbuch_audit_state.last_hash stimmt nicht mit dem letzten Eintrag ueberein' });
      }
    }
    await client.query('COMMIT');
    const ok = complete && errors.length === 0 && stateOk !== false;
    return {
      ok,
      complete,
      partial: !complete,
      checked,
      total,
      stateHashChecked: stateOk !== null,
      stateHashOk: stateOk,
      firstInvalid: errors[0] || null,
      errors
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { appendAudit, appendAuditSafe, verifyAudit, stableStringify, sha256, EMPTY_HASH };