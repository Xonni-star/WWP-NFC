# DMS: Eigenfreigabe der Geschäftsführung – Testbericht

Datum: 27.12.2026 · Branch `fix/dms-eigenfreigabe-geschaeftsfuehrung`
Testdatei: `test/dms-self-approval.test.js` (echte API-Integrationstests gegen
einen frischen Server mit Testdatenbank, echte Rollen/Sitzungen/CSRF; keine Mocks).

Ergebnis: **6/6 Tests bestanden** (`node --test test/dms-self-approval.test.js`,
BROWSER_TEST_ENV auf Testdatenbank `wachtwerk_browsertest`).

## Ergebnis der fünf verbindlichen Szenarien

| # | Szenario | Ergebnis | Beleg |
|---|---|---|---|
| 1 | Geschäftsführung erstellt und gibt eigenes Dokument frei | **BESTANDEN** | Upload+Submit als management → `GET /api/dms/approvals` liefert `isSelf=true`, `canDecide=true`; `POST /decision {genehmigt}` → 200; Dokument `freigegeben`; `dms_approvals`: `decided_by`=GF, `decided_role=management`, `approval_kind=self`, `version_no=1`, `decided_at` gesetzt; `dms_audit` action `approve` mit `detail.documentId`, `version`, `approverId`, `role=management`, `status=genehmigt`, `approvalKind=self`, `decidedAt`; Zweitentscheidung → 409 |
| 2 | Geschäftsführung gibt Dokument eines Mitarbeiters frei | **BESTANDEN** | Personalakten-Dokument (employee_id) von GF1 hochgeladen, von GF2 eingereicht, von GF1 genehmigt → 200; `approval_kind=foreign`, `decided_role=management`, Audit `approvalKind=foreign`; Dokument `freigegeben` |
| 3 | Objektleitung gibt fremdes Dokument entsprechend ihrer Berechtigung frei | **BESTANDEN** | Objektdokument, Objektleitung mit `can_approve` für dieses Objekt: Liste `canDecide=true`, Entscheidung → 200; `decided_role=site_lead`, `approval_kind=foreign`; Audit vollständig |
| 4 | Mitarbeiter versucht Freigabe ohne Freigaberecht | **BESTANDEN** | Ohne Freigabe abgewiesen (403/404); mit `can_view` darf der Mitarbeiter sein Personalakten-Dokument sehen, Entscheidung bleibt abgewiesen; selbst mit ausdrücklicher `can_approve`-Freigabe abgewiesen (403/404, „Mitarbeiter …“); Vorgang bleibt `offen`, Dokument `pruefung`; `approve_denied` mit Grund protokolliert; Geschäftsführung entscheidet danach regulär mit 200 |
| 5 | Nicht berechtigte Benutzer per direkter API-Anfrage | **BESTANDEN** | Ohne Sitzung → 401; Dispatcher ohne `can_approve` abgewiesen; Objektleitung mit `can_approve` für ein anderes Objekt abgewiesen; Objektleitung ohne `can_approve` abgewiesen (jeweils 403/404, Vorgang bleibt `offen`, `approve_denied` mit Grund im Audit); Admin mit `can_approve` und eigener Einreichung → 403 „eigenen Freigabevorgang“ (`isSelf=true`, `canDecide=false`, `approve_denied reason=self`); Admin mit `can_approve` darf fremdes Dokument weiterhin genehmigen → 200 (`decided_role=admin`, `approval_kind=foreign`); Mitarbeiter auf entschiedenen Vorgang → 409 |

Zusätzlicher Test (Doku/Frontend): Oberfläche zeigt „Eigenfreigabe“ und die
Entscheiden-Knöpfe nur über `canDecide`; `docs/DMS-PERMISSIONS.md` beschreibt die
Ausnahme; Router enthält die Rollenprüfung `isSelf && user.role !== 'management'`
und schreibt `approval_kind`/`decided_role` → **BESTANDEN**.

## Weitere Prüfungen

- `node --check server/dms/dms-router.js` + `public/main-app.js`: OK
- Bestehende DMS-Tests lokal: `test/dms-permissions-folder-scope.test.js`,
  `test/dms-security-findings.test.js`, `test/dms-audit-errors.test.js`,
  `test/migrations-016-017.test.js` → **26/26 bestanden**
- Browser-Test `tests/browser/dms-approvals.test.js`: FR-002 prüft Eigengenehmigung
  mit dem Admin-Konto (nicht management) und bleibt daher gültig (403 erwartet);
  Lauf über CI.
- GitHub-CI: **Lauf 52112828268 (PR #9, Commit `e24e0a0`): 9/9 Jobs grün** –
  `Backend tests and syntax` (inkl. `test/dms-self-approval.test.js` auf frischer
  CI-Testdatenbank), `Browser-Tests (Webverwaltung)` (inkl. `dms-approvals`),
  `DMS-Audit-Hardening`, `DMS-Audit P4`, `Docker-Compose-Integration`,
  `Backup-/Restore-Integration (DMS-Dateien)`, `Documentation consistency`,
  Android Unit/Debug und Android Release.

## Hinweis zur Abweisung

Die generische Dokumentprüfung (`authorize`) beantwortet fehlende Rechte bewusst mit
**404 „Dokument nicht gefunden“** (keine Existenz-Leakage); nur die Eigenentscheidung
eines sonst berechtigten Nicht-Management-Benutzers liefert **403** mit klarer Meldung.
Beides verweigert die Freigabe; jeder Versuch wird als `approve_denied` mit Grund im
DMS-Audit protokolliert.

## Geänderte Dateien

- `server/dms/dms-router.js` – Eigenfreigabe-Ausnahme für `management`, `isSelf`/
  `approvalKind`, Protokollierung (Rolle, Art, Zeitpunkt, Status, Dokument-ID, Version),
  `canDecide` über dieselbe Prüfung wie der Endpunkt, `isSelf` in der Liste.
- `db/migrations/018_dms_approval_self_approval.sql` – `decided_role`, `approval_kind` (additiv).
- `public/main-app.js` (+ `main-app.js?v=16`) – Hinweis „Eigenfreigabe“ und Dokumentationstext.
- `docs/DMS-PERMISSIONS.md`, `docs/DMS-SECURITY.md`, `docs/DMS-EIGENFREIGABE-TESTBERICHT.md`.
- `test/dms-self-approval.test.js` (neu, 6 Tests).
