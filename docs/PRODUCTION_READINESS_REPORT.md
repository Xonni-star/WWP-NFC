# Produktionsreife-Bericht Wachtwerk-Pro

> **Hinweis (23.12.2026):** Älterer Zwischenstand – der aktuelle Abschlussbericht
> ist `docs/FINAL_PRODUCTION_READINESS_REPORT.md`. Die wichtigsten Punkte sind
> unten im Nachtrag zu Kapitel 8 zusammengeführt.

Stand: 20. Dezember 2026. Alle Angaben beziehen sich auf tatsächlich ausgeführte Schritte;
nicht nachgewiesene Punkte sind ausdrücklich als offen gekennzeichnet.

## 1. Ausgangszustand

- Node.js/Express-Backend mit PostgreSQL, Webverwaltung (Vanilla JS) und Android-Terminal (Kotlin, XML-UI).
- Zeiterfassung mit Geräteidentität (Keystore + Challenge-Response), NFC-Ausweisen, Offline-Queue auf dem Terminal.
- Key Attestation wurde **nicht** serverseitig geprüft (Kette nur als `unverified` gespeichert).
- 2.099 von 2.270 versionierten Dateien waren `node_modules`; zusätzlich waren `.DS_Store`-Dateien eingecheckt.
- Doku war auf wenige Einzeldateien verteilt.

## 2. Durchgeführte Änderungen

1. **Attestation-Prüfung** (`server/time-tracking/attestation.js`): Kette bis zu den gepinnten Google-Roots, Gültigkeit, Challenge-Bindung, App-Paket/Signatur-Digest, Verified Boot, Gerätesperre; Sicherheitsstufe aus der attestierten Key-Origin. Nicht prüfbare Ketten erhalten `failed`/`unsupported`, nie `verified`.
2. **Offline-Synchronisierung:** fortlaufende Sequenznummer und strikte Verarbeitungsreihenfolge (Room-Migration 2→3), abgelehnte Vorgänge bleiben mit Serverantwort als `rejected` erhalten (7 Tage), 401–403 (Gerät gesperrt/widerrufen) wird nicht mehr als Offline-Buchung eingereiht, Sofort-Sync nach Offline-Buchung.
3. **Nachbuchung:** Objekt im Formular wählbar; Terminal und Ausweis müssen zum gewählten Objekt passen (kein pauschales „letztes Terminal“); Grund und Akteur im Audit-Log, nicht auf Stundenzetteln.
4. **NFC-Ausweise:** Sperren/Entsperren und Löschen in der Verwaltung; Löschen wird bei referenzierten Ausweisen mit Hinweis auf Sperren verweigert.
5. **NFC-Integrität:** bestehende Schutzschichten (Row-Lock, Einmal-Challenges, Signaturprüfung) als Regressionstests festgeschrieben.
6. **CI:** GitHub-Actions-Workflow (Backend-Tests, Syntax, `npm audit`, Migrationsprüfung, Dokumentationskonsistenz, Android-Unit-Tests, Debug-/Release-Build) plus lokales Prüfskript `scripts/ci-check.js`.
7. **Repository:** `node_modules` und `.DS_Store` entfernt, `.gitignore` erweitert.
8. **Pausen-Erinnerung:** Serverregel `break-reminder.js` (30 Minuten
   überfällig, 8 Stunden „vergessen“), Terminal-Anzeige plus doppelter
   Alarmton, Wiederholung max. 1×/Minute; Status im Vordergrund alle
   60 Sekunden. Tests: `test/break-reminder.test.js` 7/7.
9. **Dokumentation:** zentrale Struktur unter `docs/` (Architektur, Android, Gerätesicherheit, Attestation, NFC, Offline-Sync, Rollen, Datenbank, Tests, Betrieb, Changelog).

## 3. Geänderte Dateien (Auszug)

- `server/time-tracking/attestation.js` (neu), `attestation-roots.json` (neu)
- `server/time-tracking/time-tracking-router.js`
- `android/app/src/main/java/com/wachtwerk/timetracking/MainActivity.kt`
- `android/app/src/main/java/com/wachtwerk/timetracking/offline/OfflineDatabase.kt`, `SyncWorker.kt`, `SyncQueue.kt`, `SyncScheduler.kt`
- `public/main-app.js`, `public/app.css`
- `.github/workflows/ci.yml`, `scripts/ci-check.js`
- neue bzw. überarbeitete Dokumente unter `docs/`
- neue Tests: `test/key-attestation.test.js`, `android-offline-sync`, `manual-booking-consistency`, `nfc-booking-integrity` u. a.

## 4. Neue Sicherheitsfunktionen

- Serverseitige Attestation-Prüfung gegen gepinnte Roots (Kette, Challenge, App-Bindung).
- Ehrliche Sicherheitsstufen aus attestierter Key-Origin.
- Kein stilles Akzeptieren von Offline-Buchungen bei widerrufenem Gerät.
- Prufbare Aufbewahrung abgelehnter Vorgänge.
- Objektkonsistenz bei Nachbuchungen.

## 5. Datenbankänderungen

Keine destruktiven Änderungen. Bestehende Migrationen bleiben; die verbleibende
Lizenz-Migration (`006_remove_license.sql`) ist die einzige dokumentierte Ausnahme
und betrifft nur Lizenz-Tabellen. `009_terminal_geofence.sql` bleibt additiv, die
Standortprüfung wurde wieder zurückgenommen.

## 6. Automatisierte Testergebnisse

- `npm test`: **144/144 bestanden**.
- `./gradlew :app:assembleDebug :app:testDebugUnitTest`: erfolgreich.
- `npm audit --omit=dev`: keine bekannten Schwachstellen.
- `scripts/ci-check.js`: alle lokalen CI-Prüfungen bestanden (GitHub Actions selbst nicht lokal ausführbar).

## 7. Tatsächliche Android-Hardwaretests

Auf dem Samsung SM-S901B (per ADB über Tailscale):

- Installation und Start der App, Absturzfreiheit.
- NFC-Scan in Reader Mode; Scans landen im Server-Scan-Log (UID `04C32DFC330289` beobachtet).
- Terminal nach Freigabe/Aktivierung: `Gerät: aktiv`, Objekt korrekt, Kommen/Gehen/Pause sichtbar.
- UI vollständig auf dem Bildschirm sichtbar (keine abgeschnittenen Elemente).

**Nicht auf Hardware nachgewiesen:** erfolgreiche Kommen-/Gehen-Buchung mit Schichtzuordnung,
Attestation mit gültiger Google-Kette, Offline-Mehrzeitenbetrieb, Tablet/Querformat.

## 8. Noch offene Punkte

> **Nachtrag (23.12.2026):** Dieser Bericht stammt vom 20.12.2026 und ist
> damit der älteste Stand. Zwei Punkte sind inzwischen erledigt:
> - Der **positive Attestation-Nachweis auf echter Hardware** liegt vor
>   (Samsung-Kette bis zum Google-Hardware-Root, `status: verified`,
>   `securityLevel: hardware`) – siehe `docs/KEY_ATTESTATION.md`, Abschnitt
>   „Nachweis an echter Hardware". Der Audit-Bericht
>   `docs/KEY_ATTESTATION_AUDIT_REPORT.md` führt ihn noch als offen.
> - Die **Kommen-/Gehen-Buchung** wurde am 23.12.2026 am realen Terminal
>   nachgewiesen (Pause beginnen und Aus Pause kommen, beide vom Server
>   angenommen und in der Datenbank belegt).
> Aktueller Gesamtstand: `docs/FINAL_PRODUCTION_READINESS_REPORT.md`
> (23.12.2026).

- Attestation-Prüfung wurde nach einem kritischen Befund korrigiert (ASN.1-Feldpositionen,
  Kettenprüfung) und mit funktionalen Tests für Parser und Ablehnungspfade abgesichert;
  ein positiver Nachweis mit einer echten Google-Kette auf Hardware steht weiterhin aus
  (siehe docs/KEY_ATTESTATION.md).
- Mehr­tägige Offline-Szenarien (Verbindungsabbrüche, App-Neustart, doppelte Synchronisierung) sind durch Quelltext-Tests abgedeckt, nicht auf Hardware.
- KI-Review und CI laufen nur bei Push auf GitHub; Ergebnisse des Runners stehen aus.
- Die Signatur-Digest-Prüfung ist nur mit gesetztem `ANDROID_SIGNING_SHA256` aktiv.

## 9. Bekannte Einschränkungen

- Standard-NFC-Tags sind klonbar; die Sicherheit liegt in der serverseitigen Prüfung von Gerät, Objekt, Schicht und Zustand.
- Lock-Task/Kiosk setzt Device-Owner-Provisionierung voraus.
- Legacy-HMAC-Geräte bleiben bis zum Austausch nutzbar.

## 10. Gesamtbewertung der Produktionsreife

| Bereich | Bewertung | Begründung |
|---|---|---|
| Sicherheit | **solide, mit offenem Hardware-Nachweis** | Attestation jetzt serverseitig geprüft, Signatur-/Replay-Schutz vorhanden |
| Datenintegrität | **solide** | Row-Locks, Idempotenz, additive Migrationen, Speichern trotz Fremdschlüsseln repariert |
| Zuverlässigkeit | **solide** | systemd-Dienste mit Auto-Restart, Browser-/Gerätetests |
| Android | **solide, teilweise hardwareabgenommen** | NFC und UI auf Gerät geprüft; Offline-E2E offen |
| Offline-Sync | **verbessert, E2E offen** | Reihenfolge, Konflikte, Widerruf umgesetzt und getestet |
| Rollen/Rechte | **solide** | serverseitig durchgesetzt, Nachbuchung konsistent |
| Dokumentation | **vollständig strukturiert** | zentrale Doku, ehrliche Aussagen |
| Betrieb | **produktiv, gehärtet** | TLS, Unterpfad, systemd, Backups, CI |

**Fazit:** Für den operativen Betrieb geeignet. Eine formelle Produktionsfreigabe
für sicherheitskritische Anforderungen (Attestation auf Hardware, Offline-E2E) ist
**noch eingeschränkt**: Diese Punkte sind implementiert und automatisiert getestet,
aber nicht auf echter Hardware nachgewiesen und bleiben daher offene Abnahmepunkte.
