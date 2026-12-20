# Changelog

Änderungen in umgekehrter zeitlicher Reihenfolge. Nur Einträge, die tatsächlich
umgesetzt und geprüft wurden.

## Dezember 2026

### Key Attestation: DER-Parser und Datentypen
- Mehrbyteige ASN.1-Tags ([704], [709]) werden vollständig ausgewertet.
- ENUMERATED für SecurityLevel/VerifiedBootState, BOOLEAN für deviceLocked.
- Kettenprüfung je Verbindung bis zu den gepinnten Google-Roots.
- Echte Samsung-Kette verifiziert (status verified, hardware).

### Key Attestation korrigiert
- ASN.1-Auswertung an das offizielle Android-Schema angepasst (Challenge ist Feld 4,
  AuthorizationLists sind Felder 6/7, Application-ID enthält echte Paketnamen).
- Vollständige Kettenprüfung bis zu den gepinnten Google-Roots.
- Verified Boot und Device Locked aus RootOfTrust im Hardware-Bereich.
- Eigener strikter DER-Leser/-Schreiber mit funktionalen Tests.

### Produktionsreife und Qualitätssicherung
- Serverseitige Prüfung der Android Key Attestation gegen die gepinnten
  Google-Hardware-Roots; Sicherheitsstufe kommt aus der attestierten
  Key-Origin, nicht mehr aus der Client-Angabe (`server/time-tracking/attestation.js`).
- Offline-Warteschlange: fortlaufende Sequenznummer, strikte Reihenfolge,
  abgelehnte Vorgänge bleiben mit Serverantwort als `rejected` erhalten
  (Room-Migration 2→3), Widerruf/401–403 wird nicht mehr eingereiht,
  Sofort-Sync nach Offline-Buchung.
- Nachbuchung erfordert ein aktives Terminal am gewählten Objekt und einen
  passenden Ausweis; das Objekt ist im Formular wählbar.
- NFC-Ausweise: Sperren/Entsperren und Löschen in der Verwaltung.
- Terminal: Kommen/Gehen/Pause mit Pflicht-Auswahl, 30-Minuten-Fenster für
  frühes Gehen, Doppel-Scan-Schutz.
- PDF-Export: Stundenzettel je Mitarbeiter inklusive Unterschriftszeilen;
  Objektname korrekt aus `sites.data` gelesen.
- Repository: `node_modules` und `.DS_Store` nicht mehr versioniert.

### Betrieb
- Produktivinstanz unter `https://alfasecuritysoft.com/apleona` als
  systemd-Benutzerdienste (`wachtwerk-apleona`, `wachtwerk-apleona-proxy`).
- Unterpfad-Betrieb über `scripts/prefix-proxy.js` (`docs/SUBPATH_DEPLOYMENT.md`).

### Terminal
- UI-Redesign (Navy/Violett, Status-Chips, Rückmeldekarten) – siehe
  `docs/ANDROID_TERMINAL_UI.md`.
- Startsequenz mit bestehendem Logo und Schriftzug WWP-NFC.
- NFC Reader Mode statt Foreground Dispatch (Android 14+ blockiert
  PendingIntent-Starts).
