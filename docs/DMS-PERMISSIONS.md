# DMS-Berechtigungskonzept

Stand: 26.12.2026 · Grundsatz: **Die Prüfung ist ausschließlich serverseitig verbindlich.** Was in der Oberfläche ausgeblendet wird, ist nur Komfort – kein Schutz.

## 1. Grundmodell
Ein Zugriff auf ein Dokument ist erlaubt, wenn **alle** Stufen zustimmen:

1. **Anmeldung** – gültige Sitzung mit bestätigtem Zweifaktor (`requireSession(true)`).
2. **Rolle** – die Rolle erlaubt die Aktion überhaupt (Tabelle 2).
3. **Akte** – bei Personal-/Objektakten: Zugriff auf diesen Mitarbeiter bzw. dieses Objekt.
4. **Vertraulichkeit** – bei vertraulichen Dokumenten zusätzlich eine ausdrückliche `dms_permissions`-Freigabe.
5. **Zuordnung** – bei Mitarbeiter-Dokumenten: eigene Dokumente nur, wenn ausdrücklich freigegeben.

Jede Stufe wird bei **jedem** Aufruf geprüft – Liste, Suche, Vorschau, Download, Version, Freigabe, Audit.

## 2. Aktionen und Rollen
Legende: ✅ erlaubt (im eigenen Bereich) · ⚙ nur technische Verwaltung · ⛔ nicht erlaubt · 🔑 nur mit ausdrücklicher DMS-Berechtigung

| Aktion | management | admin | dispatcher | site_lead | employee |
|---|---|---|---|---|---|
| Dokumente des eigenen Bereichs ansehen | ✅ | ✅ | ✅ | ✅ (eigenes Objekt) | 🔑 (nur eigene) |
| Dokument hochladen | ✅ | ✅ | ✅ | ✅ (eigenes Objekt) | ⛔ |
| Dokument bearbeiten/umbenennen | ✅ | ✅ | ✅ | ✅ (eigenes Objekt) | ⛔ |
| Version anlegen | ✅ | ✅ | ✅ | ✅ (eigenes Objekt) | ⛔ |
| Version wiederherstellen | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| Dokument archivieren | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| Dokument löschen (Soft-Delete) | ✅ | ✅ | ⛔ | ⛔ | ⛔ |
| Endgültig löschen | ✅ | ⛔ | ⛔ | ⛔ | ⛔ |
| **Personalakte** ansehen | ✅ | 🔑 | ⛔ | ⛔ | 🔑 (nur eigene freigegebene) |
| **Personalakte** bearbeiten | ✅ | 🔑 | ⛔ | ⛔ | ⛔ |
| **Objektakte** ansehen | ✅ | ✅ | ✅ | ✅ (nur zugewiesene) | ⛔ |
| Kunden-/Vertragsakten | ✅ | ✅ | ✅ | ⛔ | ⛔ |
| Freigabe erteilen | ✅ | 🔑 | ⛔ | ⛔ | ⛔ |
| DMS-Einstellungen | ✅ | ⚙ | ⛔ | ⛔ | ⛔ |
| Audit-Log einsehen | ✅ | ⚙ (eigenes Objekt) | ⛔ | ⛔ | ⛔ |

**Warum Administrator nur 🔑:** Technische Administration ist nicht dasselbe wie Einsicht in besonders vertrauliche Personalunterlagen. Ein Administrator darf System, Einstellungen und Technik verwalten, aber Personalakten nur sehen, wenn ihm das ausdrücklich erteilt wurde.

**Eigengenehmigung / Eigenfreigabe:** Grundsätzlich darf ein Benutzer ein Dokument, das er selbst eingereicht hat, **nicht** selbst freigeben – der Server prüft `decided_by <> submitted_by`. **Ausnahme: die Geschäftsführung (`management`)** darf eigene Dokumente selbst freigeben (Eigenfreigabe), sowohl über die Oberfläche als auch über jede API-Freigaberoute. Für alle anderen Rollen (auch Admin, Dispo, Objektleitung mit `can_approve`) bleibt die Eigenentscheidung gesperrt (403). Die Eigenfreigabe wird vollständig protokolliert: Dokument-ID, Version, freigebender Benutzer, Rolle, Zeitpunkt, Status (genehmigt/abgelehnt) und Art (`self`/`foreign` – Spalten `dms_approvals.decided_role`, `dms_approvals.approval_kind` und `dms_audit.detail`). Die Freigabeberechtigung für fremde Dokumente bleibt unverändert (Geschäftsführung ja; Objektleitung/Admin/Dispo nur mit `can_approve`-Freigabe; Mitarbeiter nie).

## 3. Objektbereich
Die Objektakten folgen dem vorhandenen Bereich aus `server/state.js` (`scopeFor`):
- `management`, `admin`, `dispatcher`: alle Objekte.
- `site_lead`: nur die eigenen `site_ids` plus aktive Vertretungen (`coverages`).
- `employee`: keine Objektakte, nur ausdrücklich freigegebene eigene Dokumente.

## 4. Ausdrückliche DMS-Berechtigungen (`dms_permissions`)
| Spalte | Bedeutung |
|---|---|
| `user_id` | Benutzer |
| `employee_id` | freigegebene Personalakte (oder `NULL` = alle) |
| `site_id` | freigegebenes Objekt (oder `NULL` = alle) |
| `can_view` / `can_edit` / `can_approve` | Art der Freigabe |
| `granted_by`, `granted_at` | wer, wann (nachvollziehbar) |

Nur `management` vergibt diese Berechtigungen; jede Vergabe wird protokolliert.
Verwaltung über die API: `GET /api/dms/permissions` (Liste), `POST /api/dms/permissions`
(erteilen: `userId` plus optional `employeeId` **oder** `siteId`, Flags `canView`/`canEdit`/`canApprove`),
`PATCH /api/dms/permissions/:id` (Flags ändern) und `DELETE /api/dms/permissions/:id` (widerrufen).
Jede Änderung prüft `canAdminister` (nur `management`) serverseitig und schreibt
einen `dms_audit`-Eintrag (`permission_grant`/`permission_change`/`permission_revoke`).
In der Oberfläche steht der Tab „Berechtigungen" im DMS für die Geschäftsführung bereit.

## 5. Vertrauliche Dokumente
Ein Dokument trägt eine Vertraulichkeitsstufe:
`normal` → `intern` → `vertraulich` (Personal) → `streng-vertraulich` (Bewerbung, Gesundheitsdaten).

Ab `vertraulich` gilt zusätzlich zu allen Rollenregeln: Es braucht eine `dms_permissions`-Freigabe mit `can_view` für genau diesen Bereich – **auch für Administrator und Geschäftsführung** (keine Rollenausnahme). Jede Einsicht wird protokolliert.

## 5a. Ordner (`dms_folders.scope`)
- `scope = 'allgemein'`: für alle Mitarbeiterrollen sichtbar; anlegen/verwalten nur Vollrollen (`management`, `admin`, `dispatcher`).
- `scope = <Objekt-ID>`: nur Benutzer mit diesem Objekt im Objektbereich (eigene `site_ids` + aktive Vertretungen) sehen den Ordner; Objektleitung verwaltet nur Ordner des eigenen Objektbereichs.
- Mitarbeiter sehen keine Ordnerliste. Ordnerzähler (Dokumente/Unterordner) berücksichtigen nur sichtbare Dokumente und sichtbare Unterordner; verborgene Ordner verraten keine IDs oder Zahlen.
- Dokumente in einen Ordner legen: Objektleitung nur in Ordner des eigenen Objektbereichs; `GET /api/dms/documents?folderId=…` liefert nur Dokumente, die der Benutzer auch sehen darf.

## 5b. Freigabe und Versionen
- Ein Freigabevorgang (`dms_approvals.version_no`) ist an genau die Version gebunden, die eingereicht wurde.
- Wird während einer offenen Freigabe eine neue Version hochgeladen, wird der offene Antrag als `veraltet` geschlossen (Audit `approval_stale`); er kann nie die neue Version freigeben.
- Eine Entscheidung zu einem Antrag, dessen Version nicht mehr die aktuelle ist, antwortet mit **HTTP 409** und schließt den Antrag als `veraltet`.
- Einreichung und Entscheidung laufen in je einer Transaktion mit Zeilensperre (`FOR UPDATE`); eine Entscheidung gilt genau einmal.

## 5c. Aufbewahrung / endgültige Löschung
`dms_settings.aufbewahrung_tage` und `canPurge()` (nur Geschäftsführung) sind als Eckpunkte vorhanden; eine automatische oder manuelle Aufbewahrungs-/Löschfunktion ist im Produkt **noch nicht aktiv** und wird nicht als verfügbar dargestellt.

## 6. Was ausdrücklich verhindert wird
| Angriff | Gegenmaßnahme |
|---|---|
| direkte URL auf eine Datei | Dateien liegen außerhalb des Webroots; Zugriff nur über Endpunkte |
| manipulierte Dokument-ID | jede Anfrage prüft die ID gegen die Berechtigung des Benutzers, keine Annahme aus der ID |
| fremde Suchergebnisse | Suche filtert bereits in der SQL-Abfrage nach dem erlaubten Bereich |
| Vorschau/Version als Umweg | dieselbe Prüffunktion für alle Endpunkte eines Dokuments |
| API ohne Berechtigung | Rollenprüfung in jeder Route, nicht nur im Menü |
| zweite Person mit demselben Konto | Sitzungen sind serverseitig, Audit protokolliert den Benutzer |

## 7. Protokollierung
Jeder Zugriff – erfolgreich **und verweigert** – landet in `dms_audit` (append-only) mit Benutzer, Aktion, Dokument, Zeitpunkt, Ergebnis. Normale Konten haben dort kein Löschrecht.


## Eigenfreigabe der Geschäftsführung (Stand 27.12.2026)

- `POST /api/dms/approvals/:id/decision` (einzige Freigaberoute): `submitted_by === user.id`
  ist nur für `role === 'management'` erlaubt; alle anderen Rollen erhalten 403
  „Sie dürfen Ihren eigenen Freigabevorgang nicht entscheiden.“ (unabhängig von
  `can_approve`, auch Admin).
- `GET /api/dms/approvals`: `canDecide` nutzt dieselbe Prüfung wie der Endpunkt
  (`canAccessDocument(..., 'approve')` + Fremd-Einreichung oder Management) und
  liefert `isSelf`; die Oberfläche zeigt bei eigenen Anträgen der Geschäftsführung
  den Hinweis „Eigenfreigabe“ und die Entscheiden-Knöpfe.
- Protokollierung je Entscheidung: `dms_approvals.decided_role`, `dms_approvals.approval_kind`
  (`self`/`foreign`), `decided_by`, `decided_at`, `version_no`, `status` sowie
  `dms_audit` (action `approve`/`reject`, `document_id`, `detail`: `documentId`,
  `version`, `approverId`, `approverEmail`, `role`, `status`, `approvalKind`,
  `decidedAt`, `reason`). Abgewiesene Eigenversuche: `approve_denied` mit
  `detail.reason = 'self'`.
- Migration `018_dms_approval_self_approval.sql` (additiv: `decided_role`,
  `approval_kind`; bestehende Vorgänge bleiben unverändert).
- Keine Änderung für andere Rollen: Objektleitung/Admin/Dispo brauchen weiterhin
  eine explizite `can_approve`-Freigabe für das Dokument bzw. Objekt; Mitarbeiter
  haben keine Freigabeberechtigung.
