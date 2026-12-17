# Wachtwerk-Pro – Abnahmekatalog Zeiterfassung

## Abnahmekriterien

| Bereich | Nachweis |
|---|---|
| Migration | Neue Tabellen entstehen additiv und bleiben bei Wiederstart erhalten |
| Serverzustand | Jede Buchung erzeugt genau einen serverautorisierten Zustandsübergang |
| Idempotenz | Wiederholung derselben Operation-ID liefert keine Doppelbuchung |
| Replay | Gleiche Operation-ID mit anderem Payload wird abgewiesen |
| Scope | Mitarbeiter sehen und ändern nur eigene Ereignisse |
| Objektbereich | Objektleitung bleibt auf zugewiesene Objekte begrenzt |
| Lizenz | Ohne `time_tracking.enabled` werden Schreib-, Sync- und Auswertungsrouten abgewiesen |
| Standard-NFC | Standard-Tag wird gelesen und als nicht kryptografisch sicher behandelt |
| Sicheres NFC | Challenge ist einmalig, zeitlich begrenzt und tag-/gerätegebunden |
| Offline | Standard-Events werden lokal in eine Queue aufgenommen und später per Receipt synchronisiert |
| Konflikt | Keine stille Überschreibung bei Zustands- oder Dienstplan-Konflikt |
| Korrektur | Originalevent bleibt unverändert; Antrag und Entscheidung werden historisiert |
| Auswertung | CSV/PDF enthalten nur serverseitig freigegebene Daten |
| Betrieb | Migration, Docker, Backup und Restore werden mit Zeiterfassungsdaten wiederholt |
| Browser | Login, Rollen, Geräte, Tags, Ereignisse, Korrekturen und Exporte sind sichtbar |
| Android | Reale NFC-Hardware liefert bestätigte Serverereignisse |

## Tatsächliche lokale Nachweise

- Node-Testsuite: 18 Tests erfolgreich.
- Docker-App-Build erfolgreich.
- Docker Produktions-Override-Build erfolgreich.
- PostgreSQL 16 Tabelle `time_tracking_*` nach Migration vorhanden.
- `/api/health` auf Base- und Produktionsport HTTP 200.
- PostgreSQL-Dump/Restore mit sechs Zeiterfassungstabellen erfolgreich.
- Live TOTP-Verifikation mit Testkonto erfolgreich.
- Zeittracking-Lizenzguard bei nicht konfigurierter Lizenz HTTP 403.
- Nicht angemeldete Zeiterfassungsrouten HTTP 401.
- Live Browser: Loginseite gerendert; `/app` ohne Session auf `/` zurückgeleitet.
- Live-Browser-Screenshot: 1792×909 JPEG, Loginseite gerendert und `/app` auf `/` zurückgeleitet. Kein Repository-Dateinachweis, da Browser-Screenshot-Tool nur als Live-Image-Handle verfügbar war.
- Android Gradle-Wrapper erfolgreich; Debug-APK wurde gebaut.
- Android-JVM-Unittest `TagIdentityTest`: erfolgreich.
- Android-APK-Build mit EncryptedSharedPreferences und Offline-Sync-Queue erfolgreich.
- CycloneDX-SBOM für die npm-Produktionstree erzeugt: `docs/TIME_TRACKING_SBOM.cdx.json`.
- Serverbuchungen benötigen Geräte-ID und gültiges Gerätesekret; kein Browser-/Client-Fallback für manuelle Mitarbeiterbuchungen.
- Soll-/Ist-Zusammenfassung und Zeitkonten sind serverseitig implementiert.

## Noch offene Hardware-/Umgebungsläufe

- Kein reales NFC-Gerät wurde angeschlossen.
- Keine reale Standard-/Sichere-Tag-Hardware wurde gelesen.
- Kein reales Android-Gerät wurde angeschlossen.
- Keine authentifizierte Browserrolle wurde mit einem echten TOTP-Anmeldekonto vollständig durchgeklickt.
- Keine reale Android-Geräte-/Hardwareabnahme wurde behauptet.
- Kein reales Lock-Task-/Device-Owner-Enrollment wurde durchgeführt.
- Keine reale Terminal-/NFC-Provisionierung wurde hardwareseitig bestaetigt.

## Browser-Screenshot-Nachweise

- `docs/screenshots/terminal-login.png` zeigt die reale lokale Loginansicht des Docker-Teststacks.
- `docs/screenshots/terminal-device-management.png` zeigt die reale lokale Gerätesicht mit einer datenbankseitig registrierten Terminalzeile. Die Lizenzwarnung und der Offline-/Leerstatus sind tatsächlicher Live-Status, kein Mock-Dashboard.

## Freigabebedingung

Die technische Abnahme darf erst als vollständig gelten, wenn die offenen Hardware- und authentifizierten Browserläufe durch reale Geräte beziehungsweise ein freigegebenes Testkonto nachgewiesen sind.
