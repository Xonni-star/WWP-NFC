# Rollen und Berechtigungen

Berechtigungen werden ausschließlich serverseitig durchgesetzt; die Oberfläche
blendet nur zusätzlich aus.

## Rollen

| Rolle | Umfang |
|---|---|
| `management` (Geschäftsführung) | Alle Objekte und Mitarbeiter, Geräte, Ausweise, Benutzer, Einstellungen |
| `admin` (Administrator) | Wie Geschäftsführung für die technische Verwaltung |
| `dispatcher` (Disposition) | Alle Objekte, Planung, Nachbuchung |
| `site_lead` (Objektleitung) | Nur zugewiesene Objekte (plus aktive Vertretung), Nachbuchung im Bereich |
| `employee` (Mitarbeiter) | Eigenes Profil und eigene Zeiterfassung; keine Geräte-/Ausweisverwaltung |

## Durchsetzung im Zeiterfassungs-Server

- `requireSession(true)` schützt alle Lese-Endpunkte der Zeiterfassung.
- `authedMutation` (Session + CSRF + Same-Origin) schützt alle schreibenden Endpunkte.
- `scopedSiteAndEmployeeIds` begrenzt Objektleitungen auf ihre Objekte; Verwaltungs- und
  Dispositionsrollen sehen alles.
- Geräteaktionen: Management/Admin global, Objektleitung nur im eigenen Bereich.
- Nachbuchung (`POST /events/manual`): Management, Admin, Disposition, Objektleitung –
  mit verpflichtendem Grund und Objektbereichsprüfung.
- NFC-Ausweise: anlegen/ändern/sperren/löschen nur Management und Admin.
- Mitarbeiter erhalten keine Verwaltungsaktionen.

## Verwaltung am Terminal (Admin-Ausweis + PIN)

Der Admin-Modus wird am Terminal mit einem **Admin-Ausweis** und einer **PIN**
geöffnet (PIN als scrypt-Hash gespeichert, Sperre nach 5 Fehlversuchen). Die
Sitzung gilt 15 Minuten und ist **an das Terminal gebunden**, an dem die PIN
eingegeben wurde; Rolle und Aktivstatus des Kontos werden bei jeder Aktion neu
geprüft.

| Rolle | Übersicht | Gerät sperren/freigeben | Ausweis sperren/zuordnen | Admin-Ausweis/PIN |
|---|---|---|---|---|
| management | vollständig | alle | ja | nein |
| admin | vollständig | alle | ja | ja |
| dispatcher | verweigert | nein | nein | nein |
| site_lead | nur eigenes Objekt | nur eigenes Objekt | nein | nein |
| employee | verweigert | nein | nein | nein |

Details und Angriffstests: `docs/ROLE_SECURITY_AUDIT_REPORT.md`.

## Nachvollziehbarkeit

Änderungen an Geräten, Ausweisen und Nachbuchungen werden im `audit_log` mit
Akteur, Aktion und Detail gespeichert. Nachbuchungen sind zusätzlich am Ereignis
mit Quelle `manual_entry` erkennbar; der Grund erscheint nicht auf Stundenzetteln.
