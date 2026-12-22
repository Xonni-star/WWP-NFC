# Rollen- und Rechte-Audit: Terminalverwaltung

Stand: 22.12.2026 · Geprüft gegen den Quellcode (`server/time-tracking/time-tracking-router.js`) und echte HTTP-Tests (`test/admin-role-permissions.test.js`).

## 1. Ausgangszustand und gefundene Probleme

| # | Problem | Wirkung |
|---|---|---|
| 1 | `GET /terminal/admin/overview` prüfte nur „Admin-Sitzung vorhanden", nicht die Rolle | Disposition sah die unternehmensweite Geräte-/Ausweisliste; Objektleitung ebenfalls ohne Objektbegrenzung |
| 2 | `POST /terminal/admin/action` erlaubte `dispatcher` und `site_lead` Ausweis-Aktionen | Nicht berechtigte Rollen konnten NFC-Ausweise sperren/zuordnen |
| 3 | Admin-Sitzung war nicht an das Terminal gebunden | Ein Token ließ sich auf einem anderen Gerät verwenden |
| 4 | Rolle und Kontostatus wurden nur bei der Anmeldung geprüft | Ein deaktiviertes Konto behielt seine Rechte bis zum Ablauf |
| 5 | `GET /tag-discoveries`, `GET /devices`, `GET /tags` | Bereits korrekt eingeschränkt (Admin/Geschäftsführung bzw. Objektbereich) – keine Änderung nötig |

## 2. Betroffene API-Endpunkte

| Endpunkt | Vorher | Jetzt |
|---|---|---|
| `POST /terminal/admin/identify` | Gerätesignatur | Gerätesignatur (unverändert) |
| `POST /terminal/admin/login` | PIN + Fehlversuchssperre | zusätzlich Gerätebindung im Token |
| `GET /terminal/admin/overview` | Sitzung, **jede Rolle** | Sitzung + Gerätebindung + `management/admin/site_lead`; Objektleitung nur eigener Bereich |
| `POST /terminal/admin/action` (Ausweis) | `management/admin/dispatcher/site_lead` | `management/admin` (Admin-Ausweise nur `admin`) |
| `POST /terminal/admin/action` (Gerät) | `management/admin` | `management/admin/site_lead` (Objektleitung nur eigenes Objekt) |
| `POST /devices/:id/action` | `management/admin/site_lead` | unverändert (Objektbereich geprüft) |
| `PATCH /tags/:id` | `management/admin` | unverändert; **Admin-Felder nur `admin`** |

## 3. Rollenmatrix (Terminalverwaltung)

| Rolle | Übersicht | Gerät sperren/freigeben | Ausweis sperren/zuordnen | Admin-Ausweis/PIN |
|---|---|---|---|---|
| management | vollständig | alle | ja | nein |
| admin | vollständig | alle | ja | ja |
| dispatcher | **verweigert (403)** | nein | nein | nein |
| site_lead | **nur eigenes Objekt** | **nur eigenes Objekt** | nein | nein |
| employee | verweigert (403) | nein | nein | nein |

## 4. Durchgeführte Angriffssimulationen (echte HTTP-Antworten)

| # | Szenario | Ergebnis |
|---|---|---|
| 1 | Objektleitung sperrt fremdes Gerät | **403** (eigenes Gerät 200) |
| 2 | Objektleitung ruft Übersicht ab | **nur eigenes Objekt** (`scope: own_sites`) |
| 3 | Disposition ruft Terminalverwaltung auf | **403** |
| 4 | Mitarbeiter erzeugt Admin-Sitzung | PIN-Anmeldung nur mit Admin-Ausweis (401 ohne gültige PIN) |
| 5 | Admin-Sitzung auf anderem Terminal | **403** `admin_session_device_mismatch` |
| 6 | Konto während Sitzung deaktiviert | **403** `admin_user_inactive` |
| 7 | Falsche PIN | **401**, keine Sitzung |
| 8 | Ausweis-Aktion als Disposition/Objektleitung | **403** |
| 9 | Ohne Admin-Sitzung | **401** |

Gesperrtes Terminal (Xiaomi 24117RN76E, live beobachtet): Das Gerät zeigt „Gerät: gesperrt“ und
liest keine NFC-Ausweise mehr. Da der Admin-Modus einen Ausweis-Scan voraussetzt, lässt er sich
auf einem gesperrten Terminal gar nicht erst öffnen – Buchungen und Verwaltungsaktionen sind damit
doppelt verwehrt (Oberfläche und `terminalDeviceAuth` mit 403, siehe
`time-tracking-device-enrollment.test.js`).
Nicht live durchgespielt: eine bereits bestehende Admin-Sitzung auf einem Terminal, das währenddessen
gesperrt wird – das deckt die erneute Statusprüfung bei jeder Aktion ab.

## 5. Testergebnisse

- Backend-Tests: **259 von 259 bestanden** (davon 9 neue Rollen-/Rechte-Tests mit echten HTTP-Antworten)
- Android-Unit-Tests: bestanden
- Android Debug- und Release-Build: erfolgreich
- `npm audit --omit=dev --audit-level=high`: **0 Schwachstellen**
- Migrationsprüfung und Dokumentationsprüfung (`scripts/ci-check.js`): erfolgreich
- Syntaxprüfung: alle Dateien ok

## 6. Offene Risiken

- Admin-Sitzungen liegen im Speicher des Prozesses: Nach einem Neustart sind sie ungültig (sicher, aber Administratoren müssen sich neu anmelden).
- Die Objektbereichsprüfung der Objektleitung hängt an `site_ids` des Benutzerkontos; wird dort ein falsches Objekt eingetragen, ändert sich der Bereich (das ist die vorgesehene Verwaltung).
- NFC-Ausweise ohne Objektbindung (`site_id` leer) werden bei Bereichsrollen über die Ausweisliste der Mitarbeiter im Bereich sichtbar gemacht – bewusst so, damit Objektleitungen ihre Leute erreichen.

## 7. Wirksamkeit

Alle sechs verbindlichen Regeln aus dem Auftrag sind serverseitig durchgesetzt: Authentifizierung (401), Rollenberechtigung (403), Objektbereichsprüfung aus dem Konto statt aus der Anfrage, Gerätebindung der Sitzung, erneute Rollen-/Statutsprüfung pro Aktion und Audit-Log für jede Aktion. Die Oberfläche blendet zusätzlich aus, ist aber nicht die Sicherheitsgrenze.
