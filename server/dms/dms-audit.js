// Audit-Protokoll des DMS - append-only.
//
// Jeder Zugriff wird protokolliert, erfolgreich UND verweigert. Es werden NIE
// Dateiinhalte gespeichert, nur Metadaten (Dokument-ID, Aktion, Ergebnis).
'use strict';

async function writeAudit(pool, { user, action, documentId = null, result = 'ok', detail = {} }) {
  try {
    await pool.query(
      `INSERT INTO dms_audit (user_id, user_email, action, document_id, result, detail)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [user?.id || null, user?.email || null, String(action), documentId, String(result), JSON.stringify(detail)]
    );
  } catch (error) {
    // Ein Protokollierungsfehler darf keine Buchung blockieren, muss aber sichtbar sein.
    console.error('DMS-Audit konnte nicht geschrieben werden:', error.message);
  }
}

// Berechtigungen getrennt für Tabelle und Sequenz und mit gültiger
// PostgreSQL-Syntax. Tabelle: UPDATE/DELETE/TRUNCATE entziehen (INSERT bleibt,
// das Protokoll wird angehängt). Sequenz: nur UPDATE (setval) entziehen -
// USAGE (nextval) muss für die Einfüge-Rechte der App bleiben. DELETE und
// TRUNCATE existieren für Sequenzen nicht und werden nicht verwendet.
function quoteIdentifier(name) {
  return String(name).split('.').map((part) => `"${part.replace(/"/g, '""')}"`).join('.');
}

async function hardenAuditTable(pool) {
  const { rows } = await pool.query(
    `SELECT to_regclass('public.dms_audit') AS table,
            pg_get_serial_sequence('public.dms_audit', 'id') AS sequence`
  );
  if (!rows[0]?.table) {
    // Tabelle existiert noch nicht (z. B. vor den Migrationen) - nichts zu tun.
    return { ok: true, skipped: true };
  }
  const errors = [];
  try {
    await pool.query('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.dms_audit FROM PUBLIC');
  } catch (error) {
    errors.push(`Tabelle: ${error.message}`);
  }
  const sequence = rows[0].sequence;
  if (sequence) {
    try {
      await pool.query(`REVOKE UPDATE ON SEQUENCE ${quoteIdentifier(sequence)} FROM PUBLIC`);
    } catch (error) {
      errors.push(`Sequenz: ${error.message}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`DMS-Audit-Rechte nicht vollstaendig gesperrt (${errors.join('; ')})`);
  }
  return { ok: true, skipped: false };
}

async function listAudit(pool, { documentId = null, limit = 100 } = {}) {
  const params = [];
  let where = '';
  if (documentId) { params.push(documentId); where = `WHERE document_id = $${params.length}`; }
  params.push(Math.min(Number(limit) || 100, 500));
  return (await pool.query(
    `SELECT id, at::text, user_email, action, document_id, result, detail
     FROM dms_audit ${where} ORDER BY at DESC LIMIT $${params.length}`, params)).rows;
}

module.exports = { writeAudit, hardenAuditTable, listAudit };
