-- Migration 017: Offene DMS-Freigaben, die auf eine aeltere Dokumentversion
-- zeigen, als 'veraltet' abschliessen (Backfill der Versionsbindung).
--
-- Hintergrund: Freigaben sind an dms_approvals.version_no gebunden. Vor der
-- Versionsbindung konnten Antraege offen bleiben, waehrend das Dokument bereits
-- eine neuere Version hatte. Diese Migration markiert solche Antraege einmalig
-- als 'veraltet' und schreibt fuer jede Aenderung einen Audit-Eintrag.
-- Idempotent und wiederholbar: der UPDATE trifft nur noch offene Antraege mit
-- veralteter Version; ein zweiter Lauf aendert nichts (keine neuen Audit-Zeilen).
WITH stale AS (
  UPDATE dms_approvals a
     SET status = 'veraltet',
         decided_at = COALESCE(a.decided_at, now()),
         reason = COALESCE(a.reason, 'Migration 017: Version ' || a.version_no || ' ist nicht mehr aktuell')
    FROM dms_documents d
   WHERE d.id = a.document_id
     AND a.status = 'offen'
     AND d.current_version <> a.version_no
  RETURNING a.id, a.document_id, a.version_no, d.current_version
)
INSERT INTO dms_audit (user_id, user_email, action, document_id, result, detail)
SELECT NULL, 'migration:017', 'approval_stale', document_id, 'ok',
       json_build_object('approvalId', id, 'approvedVersion', version_no,
                         'currentVersion', current_version, 'reason', 'migration_017_backfill')::jsonb
  FROM stale;

-- Schnellzugriff fuer die Pruefung offener Freigaben je Dokument.
CREATE INDEX IF NOT EXISTS dms_approvals_open_idx ON dms_approvals (document_id) WHERE status = 'offen';
