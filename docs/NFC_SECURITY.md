# NFC- und Ausweisverarbeitung

## Ausweistypen

| Typ | Bedeutung |
|---|---|
| `standard` | UID-basierter NFC-Tag. Die UID ist **kein** kryptografischer Nachweis – der Server bindet sie an den zugeordneten Mitarbeiter und prüft Dienstplan und Zustand. |
| `secure` | Tag mit Challenge/Proof (HMAC für Legacy-Geräte, ECDSA-Signatur für registrierte Geräte). |

## Ablauf einer Buchung (Terminal)

1. Terminal liest die Tag-UID (Reader Mode).
2. Es authentifiziert sich per Geräte-Challenge (Methode, Pfad, Body-Hash gebunden,
   45 s gültig, einmalig verbraucht).
3. `POST /terminal/resolve` prüft Gerät, Objekt, Ausweis, Mitarbeiter und Schicht.
4. Bei sicheren Tags wird eine Tag-Challenge angefordert und mit dem Keystore-Schlüssel
   (oder HMAC) signiert.
5. `POST /terminal/events/book` führt die Buchung in einer Transaktion aus:
   Gerätesperre, Mitarbeiter-Row-Lock, Prüfung von Übergang, Dienstplan und
   Doppelscan, dann Insert + Sync-Receipt.

## Schutz gegen Missbrauch

- **Serverautoritative Logik:** Das Terminal kann keine Buchungsart erfinden; der
  Server prüft den Zustandsübergang.
- **Doppelte Scans:** innerhalb von 10 Sekunden wird derselbe Ereignistyp mit
  `duplicate_scan` abgelehnt; zusätzlich Row-Lock und eindeutige Operation-ID.
- **Mehrfaches Vorhalten:** Reader Mode kann denselben Tag mehrfach liefern –
  derselbe Schutz greift.
- **Unbekannte oder gesperrte Ausweise:** werden abgelehnt und im Scan-Log
  erfasst, keine Buchung.
- **Falsche Objekt-/Mitarbeiterzuordnung:** `tag_site_mismatch` bzw.
  `tag_employee_required`.
- **Manipulierte Requests:** Geräte-Challenge bindet Methode, Pfad und Body-Hash.

## Bekannte Grenzen

- Standard-Tags sind kopierbar (UID-Klon). Deshalb bleibt die Buchung an Gerät,
  Objekt und Schicht gebunden und wird serverseitig geprüft.
- Die Doppelscan-Grenze (10 s) ist eine Konfigurationsgröße
  (`DUPLICATE_SCAN_SECONDS`), keine kryptografische Sperre.
