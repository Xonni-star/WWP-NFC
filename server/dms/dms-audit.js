// Audit-Protokoll des DMS - append-only.
//
// Jeder Zugriff wird protokolliert, erfolgreich UND verweigert. Es werden NIE
// Dateiinhalte gespeichert, nur Metadaten (Dokument-ID, Aktion, Ergebnis).
'use strict';

// Schreibt einen Audit-Eintrag. Fehler werden NICHT geschluckt: Aufrufer
// muessen sie behandeln. Kritische Aenderungen schreiben den Audit-Eintrag
// innerhalb derselben Transaktion wie die Datenaenderung (siehe
// withAuditTransaction); schlaegt der Audit fehl, wird die Aenderung
// rollbackt und der Aufrufer sieht den Fehler.
async function writeAudit(pool, { user, action, documentId = null, result = 'ok', detail = {} }) {
  await pool.query(
    `INSERT INTO dms_audit (user_id, user_email, action, document_id, result, detail)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [user?.id || null, user?.email || null, String(action), documentId, String(result), JSON.stringify(detail)]
  );
}

// Nur fuer nicht blockierende Protokollierung (Lesen, verweigerte Zugriffe):
// Ein Audit-Fehler ist sichtbar zu loggen, darf aber einen Lese-/403-Response
// nicht zusatzlich abbrechen. Er wird nicht stillschweigend geschluckt.
async function writeAuditSafe(pool, entry) {
  try {
    await writeAudit(pool, entry);
    return true;
  } catch (error) {
    console.error('DMS-Audit-Fehler (nicht blockierend):', error.message);
    return false;
  }
}

// Fuehrte work(client) und (optional) den Audit-Eintrag in EINER Transaktion aus.
// Der Router schreibt den Audit-Eintrag im Work via writeAudit(tx); der optionale
// dritte Parameter wird von Tests/Anwendungen benutzt, wenn der Work den Audit
// nicht selbst schreibt. Das Ergebnis von work wird zurueckgegeben (z. B. "changed"),
// damit Routen daraus entscheiden koennen. Schlaegt eines von beiden fehl, wird
// rollbackt und der Fehler an den Aufrufer weitergegeben - die kritische Aenderung
// gilt dann nicht als erfolgreich.
async function withAuditTransaction(pool, work, audit) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    if (audit) await writeAudit(client, audit);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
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
  // Erst die Tabelle pruefen. pg_get_serial_sequence wirft bei einer fehlenden
  // Tabelle ("relation does not exist"), deshalb beide Queries getrennt ausfuehren:
  // Eine frische Datenbank ohne dms_audit soll sauber uebersprungen, nicht fehlschlagen.
  const table = await pool.query(`SELECT to_regclass('public.dms_audit') AS table`);
  if (!table.rows[0]?.table) {
    // Tabelle existiert noch nicht (z. B. vor den Migrationen) - nichts zu tun.
    return { ok: true, skipped: true };
  }
  const seq = await pool.query(`SELECT pg_get_serial_sequence('public.dms_audit', 'id') AS sequence`);
  const errors = [];
  try {
    await pool.query('REVOKE ALL ON TABLE public.dms_audit FROM PUBLIC');
  } catch (error) {
    errors.push(`Tabelle: ${error.message}`);
  }
  const sequence = seq.rows[0]?.sequence;
  if (sequence) {
    try {
      await pool.query(`REVOKE ALL ON SEQUENCE ${quoteIdentifier(sequence)} FROM PUBLIC`);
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

module.exports = { writeAudit, writeAuditSafe, withAuditTransaction, hardenAuditTable, listAudit };