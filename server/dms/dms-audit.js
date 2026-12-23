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

// Rechte einschraenken: Normale Konten duerfen das Protokoll nicht aendern.
// Nur der Eigentuemer der Datenbank kann das - deshalb wird zusaetzlich
// dokumentiert, dass Loeschen nur ueber eine neue Migration erfolgen darf.
async function hardenAuditTable(pool) {
  try {
    await pool.query('REVOKE UPDATE, DELETE, TRUNCATE ON dms_audit FROM PUBLIC');
    await pool.query('REVOKE UPDATE, DELETE, TRUNCATE ON SEQUENCE dms_audit_id_seq FROM PUBLIC');
  } catch (error) {
    // In Umgebungen ohne Rechtevergabe (z. B. Testbenutzer) nicht moeglich - Hinweis statt Absturz.
    console.warn('DMS-Audit: Rechte konnten nicht eingeschraenkt werden:', error.message.slice(0, 100));
  }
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
