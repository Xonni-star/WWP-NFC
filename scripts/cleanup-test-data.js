// Einmalige Bereinigung der Testdaten (vom Betreiber angeordnet):
// alle NFC-Ausweise und alle Ereignisse seit dem 19.12.2026 löschen,
// einschließlich der daran hängenden Korrekturen und Quittungen.
// Eine JSON-Sicherung der betroffenen Datensätze liegt in backups/.
const fs = require('fs');
const { Client } = require('/home/xonni/WWP-NFC/node_modules/pg');

const raw = fs.readFileSync('/home/xonni/.config/wachtwerk/apleona.env', 'utf8');
const env = Object.fromEntries(raw.trim().split('\n').filter(Boolean).map((line) => {
  const i = line.indexOf('=');
  let value = line.slice(i + 1);
  if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
  return [line.slice(0, i), value];
}));

(async () => {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    await client.query('BEGIN');
    const since = '2026-12-19 00:00';
    const events = await client.query(
      'SELECT id FROM time_tracking_events WHERE server_time >= $1::timestamptz', [since]);
    const ids = events.rows.map((row) => row.id);
    const corrections = await client.query(
      'DELETE FROM time_tracking_event_corrections WHERE event_id = ANY($1)', [ids]);
    const receipts = await client.query(
      'DELETE FROM time_tracking_sync_receipts WHERE event_id = ANY($1)', [ids]);
    const deletedEvents = await client.query(
      'DELETE FROM time_tracking_events WHERE id = ANY($1)', [ids]);
    // Quittungen und offene Challenge-Einträge können auch an Ausweisen hängen:
    // erst die abhängigen Datensätze, dann die Ausweise selbst löschen.
    const restReceipts = await client.query('DELETE FROM time_tracking_sync_receipts');
    const challenges = await client.query('DELETE FROM time_tracking_tag_challenges');
    const tags = await client.query('DELETE FROM time_tracking_tags RETURNING id');
    await client.query('UPDATE meta SET version = version + 1 WHERE id = 1');
    await client.query('COMMIT');
    console.log('gelöscht:',
      'Korrekturen', corrections.rowCount,
      '| Quittungen', receipts.rowCount + restReceipts.rowCount,
      '| Ereignisse', deletedEvents.rowCount,
      '| Challenges', challenges.rowCount,
      '| Ausweise', tags.rowCount);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Fehler:', error.message);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
})();
