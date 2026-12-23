# DMS-Berechtigungskonzept

Stand: 23.12.2026 · Grundsatz: **Die Prüfung ist ausschließlich serverseitig verbindlich.** Was in der Oberfläche ausgeblendet wird, ist nur Komfort – kein Schutz.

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

**Eigengenehmigung:** Ein Benutzer darf ein Dokument, das er selbst eingereicht hat, **nicht** selbst freigeben, wenn der Freigabeprozess eine unabhängige Prüfung verlangt – der Server prüft `approver <> submitter`.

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

## 5. Vertrauliche Dokumente
Ein Dokument trägt eine Vertraulichkeitsstufe:
`normal` → `intern` → `vertraulich` (Personal) → `streng-vertraulich` (Bewerbung, Gesundheitsdaten).

Ab `vertraulich` gilt zusätzlich zu allen Rollenregeln: Es braucht eine `dms_permissions`-Freigabe mit `can_view` für genau diesen Bereich – **auch für Administrator und Geschäftsführung** wird die Einsicht protokolliert.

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
