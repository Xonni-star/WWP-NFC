# Wachtwerk-Pro – Baseline und Integrationsplan Zeiterfassungsterminal

## Verifizierter Ist-Stand

- PostgreSQL ist fuer Zeiterfassung, Dienstplan, Objektbindung und Receipts autoritativ.
- Additive Migrationen `003` und `004` enthalten Gerate, Tags, Challenges, Events, Korrekturen, Sync-Receipts und Zeitkonten.
- Das bestehende Android-Projekt enthielt Mitarbeiterlogin, TOTP-Eingabe und manuelle Vorgangsauswahl.
- Der Server hat keine Terminalroute, die Mitarbeiter, Objekt und Next-Action ausschliesslich aus Gerate- und Tagbindung ermittelt.
- Die Browseransicht verwaltet Gerate und Tags, aber keine zentrale Betriebsübersicht mit Verbindungs-, Sync-, Aktivierungs-, Sperr- und Aktivitaetsstatus.

## Implementiertes Terminalmodell

- Ein Management-/Admin-Benutzer aktiviert ein Gerat und bindet es einmalig an ein bestehendes Objekt.
- Das Terminal speichert nur Server-URL, Geraete-ID und Geraetesekret verschluesselt.
- Das Terminal enthalt keine Mitarbeiteranmeldung und sendet keinen freien eventType/Vorgang.
- `terminal/status` liefert servergebundenes Objekt und Geraetestatus.
- `terminal/resolve` ermittelt den Mitarbeiter aus der aktiven Tagbindung und die Next-Action aus Serverzustand und passendem Dienstplan.
- `terminal/events/book` und `terminal/sync/batch` verarbeiten Geratetoken, Tag, Operation-ID und Serverreceipt.
- Das Objekt wird ausschliesslich aus `time_tracking_devices.site_id` abgeleitet.
- Eine erfolgreiche Anzeige setzt einen akzeptierten Serverreceipt voraus.

## Zentrale Geräteverwaltung

Die Browseransicht zeigt echte Daten fuer:

- Terminal-/Geraetename
- fest zugeordnetes Objekt
- Online-/Offline-Verbindung
- letzte Synchronisation
- Freigabestatus
- Sperr-/Deaktivierungsstatus
- App-Version
- letzte Buchungs-/Geraeteaktivitaet

Real verfuegbare Aktionen:

- freischalten
- sperren
- deaktivieren
- Objekt neu zuordnen
- Details anzeigen
- Verlauf anzeigen

Aktionen sind auf Management/Admin beschraenkt. Details und Verlauf respektieren bestehende Object-Scope-Grenzen.

## Sichere und Standard-NFC-Tags

- Standard-Tags koennen lokal offline gewartet werden und benoetigen spaeter einen Serverreceipt.
- Sichere Tags erhalten eine einmalige Challenge und HMAC-SHA256-Proof.
- Sichere Tags erhalten keine lokale Offline-Bestaetigung ohne Serverchallenge.
- Kryptografische Geraetesecrets bleiben serverseitig verschluesselt bzw. nur einmalig im verschluesselten Terminalspeicher.

## Additive Datenbasis

Migration `005_time_tracking_terminal.sql` erweitert Geraete um Aktivierungsstatus und Aktivierungsdaten. Sync-Receipts erhalten Geraete-, Tag-, Employee- und Serverstatusreferenzen. Eine eigene `time_tracking_device_events`-Tabelle protokolliert Freigabe, Sperre, Deaktivierung und Neuzuordnung.

## Kiosk-/Provisionierungsgrenzen

Die Android-App versucht Lock-Task, wenn das Paket durch einen Administrator oder Device-Owner provisioniert wurde. Sie enthalt einen DeviceAdminReceiver als Provisionierungsbasis.

Ohne reales Android-Provisionierungs-Material kann die App nicht:

- selbst zum Device Owner werden
- Factory-Reset-Protection setzen
- Lock-Task verbindlich erzwingen
- MDM-/Android-Enterprise-Richtlinien ersetzen

Diese Betriebsschritte und reale Hardwareabnahme bleiben dokumentierte externe Voraussetzungen.

## Verifikation

- Node-TestsuIte
- Android-JVM-Test und APK-Build
- vorhandene reale NFC-Instrumentierung ohne Hardwareerfolgssimulation
- Browser-Screenshots werden nach dem Start einer lokalen Live-Anwendung erzeugt
- reale NFC-, Android-, Kiosk-/Device-Owner- und Provisionierungsläufe bleiben noch offene Hardwareabnahmen
