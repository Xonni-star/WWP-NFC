# Architektur

## Überblick

Wachtwerk-Pro ist eine Zeiterfassungs- und Dienstplanungsanwendung
für Sicherheitsdienste. Sie besteht aus einem Node.js-Backend mit PostgreSQL,
einer Webverwaltung und einer Android-Terminal-App für NFC-Ausweise.

```
 Android-Terminal (Kotlin)          Webverwaltung (Vanilla JS)
 ─ NFC Reader Mode                   ─ main-app.js / app.css
 ─ Android Keystore (ECDSA P-256)     ─ Login + TOTP
 ─ Offline-Queue (Room)              ─ Dienstplan, Personal, Geräte
 ─ signierte Requests               ─ Zeiterfassung, Auswertungen
        │                                   │
        └────────── HTTPS ──────────────────┘
                     │
              nginx (TLS, /apleona)
                     │
           Prefix-Proxy (127.0.0.1:8097)
                     │
        Express-Server (127.0.0.1:8098)
        ─ server/index.js (Sessions, TOTP, Stammdaten)
        ─ server/time-tracking/* (Terminal, Buchungen, Geräte)
                     │
                PostgreSQL
```

## Backend

- `server/index.js` – HTTP-Server, Session-/CSRF-Schutz, TOTP, Benutzer,
  Einstellungen, statische Auslieferung.
- `server/time-tracking/time-tracking-router.js` – Terminal-API, Buchungen,
  Geräteverwaltung, NFC-Ausweise, Auswertungen/Exporte, Nachbuchung.
- `server/time-tracking/device-security.js` – Schlüssel-/Signaturprüfung,
  Metadaten-Normalisierung, Proof-Nachrichten, Statusübergänge.
- `server/time-tracking/attestation.js` – Prüfung der Android Key Attestation.
- `server/time-tracking/break-reminder.js` – reine Regel für die 30-Minuten-
  Pausen-Erinnerung (und 8-Stunden-Grenze), getrennt testbar.
- `server/state.js` – Lesen/Speichern des Geschäftszustands (Mitarbeiter, Objekte,
  Schichten …) in relationalen Tabellen.
- `server/settings.js`, `server/mail.js`, `server/totp.js` – Einstellungen,
  E-Mail-Versand, TOTP.

## Datenhaltung

- PostgreSQL mit additiven Migrationen unter `db/migrations`.
- Zeiterfassung in `time_tracking_*`-Tabellen (Geräte, Ausweise, Ereignisse,
  Sync-Receipts, Challenges, Scan-Log).
- Der Geschäftszustand (Personal, Objekte, Dienste, Abwesenheiten) liegt in den
  Basistabellen (`employees`, `sites`, `shifts`, …).

## Android-Terminal

- Eine `MainActivity` mit XML-Layout; NFC über Reader Mode, keine
  Mitarbeiteranmeldung – die Identifikation erfolgt über den NFC-Ausweis.
- Geräteidentität: UUID + nicht exportierbarer Keystore-Schlüssel; Registrierung
  über Challenge-Response, danach Freigabe und Aktivierung durch die Verwaltung.
- Offline-Buchungen in Room (`pending_operations`), synchronisiert per
  WorkManager; der Server bleibt bei jeder Buchung autoritativ.

## Sicherheitsprinzipien

- Serverautoritative Buchungslogik; das Terminal kann keine Zustände setzen.
- Keine Secrets im Klartext; private Schlüssel verlassen das Gerät nie.
- Attestation-Ergebnisse werden nur als `verified` gespeichert, wenn die Kette
  bis zu den gepinnten Google-Roots gültig ist.
- Rechteprüfung und Audit-Log für alle Verwaltungsaktionen.
