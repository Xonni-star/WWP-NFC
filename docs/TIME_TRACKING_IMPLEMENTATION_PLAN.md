# Wachtwerk-Pro – Implementierungsplan Zeiterfassung

## Ziel

Dieser Plan definiert die vollständige spätere Implementierung des lizenzpflichtigen Zeiterfassungsmoduls `time_tracking` als eigenständigen, serverautoritativen Bestandteil von Wachtwerk-Pro.

Der Plan enthält keine Produktivcodeänderungen. Er ist die verbindliche Phase-1-Spezifikation für inkrementelle Implementierung.

## Nichtziele

- Keine Änderung der bestehenden Dienstplan-Datenlogik außerhalb des erforderlichen Integrationspunkts
- Keine Lohnabrechnung
- Keine stillen Annahmen zu Arbeitsrecht, Schichttoleranz oder Pausenrecht
- Keine Mandantenfähigkeit
- Kein Apple-iOS-Produkt
- Kein Ersatz der bestehenden Lizenzaktivierung
- Keine lokale Android-Lizenzprüfung als alleinige Autorität
- Keine Erweiterung des monolithischen State-Patches für Zeiterfassungsereignisse

## Designprinzipien

1. PostgreSQL ist die Autorität für Zustand, Zeit, Korrektur und Lizenz.
2. Jede mutierende Buchung wird idempotent und replay-sicher verarbeitet.
3. Das Android-Gerät sendet Intentionsdaten; der Server bestätigt oder verwirft den Zustand.
4. Bestehende Rollen und Object-Scope-Regeln werden serverseitig wiederverwendet.
5. Standard- und sichere NFC-Tags werden getrennt modelliert.
6. Dienstplanzuordnung erfolgt serverseitig.
7. Korrekturen ändern Originalevents nicht, sondern erzeugen nachvollziehbare Folge-/Entscheidungsdatensätze.
8. Neue Daten werden additiv migriert.
9. Eine Lizenzabwehr ist auf allen Schreib- und Auswertungsenden erforderlich.
10. Offline-Sync darf keine Doppelbuchung, keinen fremden Scope und keine fremde Dienstplanzuordnung erzeugen.

## Inkrementelle Implementierungsphasen

### Phase A – Datenmodell und additive Migration

Ziel:

- Zeiterfassungstabellen, Constraints und Indizes einführen.
- Bestehende Daten unverändert lassen.
- Kein Schemawechsel durch `DROP` oder Löschen an bestehende Tabellen.

Dateien:

- `db/migrations/003_time_tracking_core.sql`
- optional `db/migrations/004_time_tracking_secure_tags.sql`
- Erweiterung von `test/time-tracking/migration.test.js`

Empfohlene Tabellen:

```text
time_tracking_devices
time_tracking_tags
time_tracking_tag_challenges
time_tracking_events
time_tracking_event_corrections
time_tracking_sync_receipts
time_tracking_daily_summaries
```

Beispielhafte Kernfelder:

- Geräte: stabile Geräte-ID, Anzeigename, Objekt-ID, Status, Registrierungs-/Geräteschlüssel, letzte Sichtung
- Tags: Tag-ID, Typ `standard|secure`, Objekt-ID, optional Mitarbeiterbindung, Status
- Challenges: Challenge-ID, Tag-ID, Ablauf, einmaliges Verbrauchsdatum
- Events: Server-ID, Operation-ID, Payload-Fingerprint, Sequenz, Mitarbeiter-ID, Objekt-ID, Schicht-ID, Tag-ID, Gerät-ID, Ereignistyp, Client-Zeit, Server-Zeit, Zustand
- Korrekturen: Originalevent-ID, angefragte Zeit, Grund, anfragender Benutzer, entscheidender Benutzer, Status, Statuszeitpunkt
- Sync-Quittungen: Operation-ID, Empfangszeit, Ergebnisstatus und Event-/Fehlerreferenz

Die Summen dürfen nicht als alleinige Buchungsquelle dienen. Ein Snapshot kann eine Wiederholungs- oder Auswertungsbeschleunigung sein, muss aber aus `time_tracking_events` und Korrekturen reproduzierbar bleiben.

Abnahmekriterium:

- Migration lässt sich von leerem und vorhandenem Schema wiederholen.
- Bestehende Tabellen erhalten keine destruktive Änderung.
- Constraints und Indizes decken Operation-ID, Tag-ID, Geräte-ID und Zeitraum ab.

### Phase B – Domainlogik und Zustandsautomat

Dateien:

- `server/time-tracking/time-tracking-state.js`
- `server/time-tracking/time-tracking-service.js`
- `server/time-tracking/time-tracking-validation.js`
- `server/time-tracking/time-tracking-scope.js`
- `server/time-tracking/time-tracking-events.js`
- `test/time-tracking/state.test.js`
- `test/time-tracking/scope.test.js`
- `test/time-tracking/shifts.test.js`

Zustandsmaschine:

```text
NO_ENTRY
  -> CHECKED_IN

CHECKED_IN
  -> ON_BREAK
  -> CHECKED_OUT
  -> CORRECTION_REQUESTED

ON_BREAK
  -> CHECKED_IN
  -> CHECKED_OUT
  -> CORRECTION_REQUESTED

CHECKED_OUT
  -> CORRECTION_REQUESTED

CORRECTION_REQUESTED
  -> CORRECTED
  -> REJECTED

CORRECTED
  -> aktueller serverseitiger Folgezustand

REJECTED
  -> unveränderter aktueller serverseitiger Folgezustand
```

Die Domainlogik bildet Ereignisse ab, nicht freie Zustandsnamen aus dem Client:

- `check_in`
- `break_start`
- `break_end`
- `check_out`
- `correction_request`
- `correction_decision`

Jeder zustandsändernde Event wird in einer PostgreSQL-Transaktion verarbeitet:

1. Lizenz- und Rollenprüfung
2. Gerät, Tag und Objektprüfung
3. Mitarbeiter-/Dienstplanzuordnung
4. Idempotenzprüfung
5. Zustandsvalidierung
6. Event-/Korrekturschreiben
7. Quittung/Antwort

Serverseitige Dienstplanprüfung:

- aktives Mitarbeiter-Objekt-Mapping
- eindeutige oder regelbasierte Schichtzuordnung
- Objekt und Geräte-ID stimmen überein
- Ereigniszeit wird nicht nur vom Client akzeptiert
- Konflikte liefern einen strukturierten Fehler statt stiller Annahme

Nacht-, Grenz- und Mehrfachschichtfälle dürfen nicht anhand impliziter lokaler Annahmen entschieden werden. Diese Regeln sind in eigenen Konfigurations- oder Abnahmetests festzulegen.

### Phase C – API und Feature-Guards

Dateien:

- Erweiterung von `server/index.js` oder neuer Router unter `server/time-tracking/routes.js`
- `test/time-tracking/routes.test.js`

Mutationsendpunkte:

```text
POST /api/time-tracking/devices
PATCH /api/time-tracking/devices/:id
POST /api/time-tracking/tags
PATCH /api/time-tracking/tags/:id
POST /api/time-tracking/events/check-in
POST /api/time-tracking/events/break-start
POST /api/time-tracking/events/break-end
POST /api/time-tracking/events/check-out
POST /api/time-tracking/sync/batch
POST /api/time-tracking/corrections
POST /api/time-tracking/corrections/:id/decision
```

Read-Endpunkte:

```text
GET /api/time-tracking/bootstrap
GET /api/time-tracking/devices
GET /api/time-tracking/tags
GET /api/time-tracking/events
GET /api/time-tracking/reports/daily
GET /api/time-tracking/reports/monthly
GET /api/time-tracking/reports/export.csv
GET /api/time-tracking/reports/export.pdf
GET /api/time-tracking/sync/pending/:clientId
```

> **Hinweis (Stand 26.12.2026):** `GET /api/time-tracking/sync/pending/:clientId` ist
> bewusst **nicht implementiert**. Es gibt serverseitig keine Client-Identität; der
> Pending-Status der Offline-Buchungen lebt auf dem Terminal (lokale Warteschlange,
> `/sync/batch` ist idempotent über `operationId`). Der Endpunkt antwortet deshalb
> mit **HTTP 501** (`code: not_implemented`) statt einem stillen leeren Ergebnis und
> wird in der Oberfläche nicht als verfügbar dargestellt.

Alle mutierenden Endpunkte verwenden:

- bestehende TOTP-Session
- CSRF-Token
- erlaubten Origin
- Rollenprüfung
- Object-Scope-Prüfung
- Operation-ID
- Payload-Fingerprint

Für Android sind die vorhandenen Cookie-/CSRF-Middleware semantisch beizubehalten. Der Android-Client muss Session-ID und CSRF-Token sicher in einem Android-spezifischen Secure Storage verwalten. Ein neues Authentifizierungsverfahren wird nicht nebenbei eingeführt.

API-Antwortstatus:

- `200/201` serverbestätigte Buchung
- `409` Zustandskonflikt oder Replay mit anderem Payload
- `403` Lizenz, Rolle oder Object-Scope
- `404` Gerät, Tag, Mitarbeiter oder Schicht nicht vorhanden
- `422` strukturierter fachlicher Prüfungsfehler
- `429` bestehende oder modulbezogene Limitierung

### Phase D – Geräte- und Tagverwaltung

Dateien:

- `server/time-tracking/time-tracking-devices.js`
- `server/time-tracking/time-tracking-tags.js`
- Browseransichten in `public/main-app.js`
- UI-Stile in `public/app.css`

Geräteverwaltung:

- Geräte registrieren
- Geräte einem Objekt zuweisen
- Geräte aktivieren, sperren oder deaktivieren
- letztes gesehenes Buchungs-/Sync-Zeitpunkt anzeigen
- Modul-/Geräteversion protokollieren

Tagverwaltung:

- Standard- oder sicheren Tagtyp erfassen
- Tag-ID bzw. sichere Tag-Metadaten speichern
- Tag einem Mitarbeiter oder Gerät zuordnen, wenn das gewählte Modell dies fordert
- Tag aktivieren/sperren
- letzte Challenge-/Lese-/Fehlerdaten anzeigen

Standard-NFC-Tags erhalten eine sichtbare Sicherheitsklassifizierung und dürfen nicht als sicherer Tag dargestellt werden.

Sichere NFC-Tags müssen Challenge/Authentisierung unterstützen. Tag- oder Gerätegeheimnisse gehören nicht in Browser-Screens, Logs oder Offline-Daten im Klartext.

### Phase E – Android-App

Empfohlene konkrete Dateistruktur:

```text
android/
  settings.gradle.kts
  build.gradle.kts
  app/
    build.gradle.kts
    src/main/AndroidManifest.xml
    src/main/res/xml/nfc_tech_filter.xml
    src/main/java/com/wachtwerk/timetracking/MainActivity.kt
    src/main/java/com/wachtwerk/timetracking/nfc/
      NfcReader.kt
      TagIdentity.kt
      StandardTagReader.kt
      SecureTagReader.kt
    src/main/java/com/wachtwerk/timetracking/auth/
      AuthSession.kt
    src/main/java/com/wachtwerk/timetracking/api/
      TimeTrackingApi.kt
    src/main/java/com/wachtwerk/timetracking/offline/
      OfflineDatabase.kt
      SyncQueue.kt
      SyncWorker.kt
    src/main/java/com/wachtwerk/timetracking/domain/
      TimeTrackingState.kt
    src/test/
    src/androidTest/
```

Die konkrete Programmiersprache ist Kotlin. AndroidX, Jetpack-Komponenten und Bibliotheksversionen werden in der Implementierungsphase über reproduzierbare Gradle-Versionen festgelegt.

Android-Funktionen:

- bestehende Login- und TOTP-Anmeldung
- Geräte-/Objektkontext laden
- NFC-Tag lesen
- Standard-/Secure-Tag nach Serverkonfiguration verarbeiten
- lokale Offline-Queue
- Operation-ID erzeugen und stabil halten
- Sync-Worker bei Netzverfügbarkeit
- Konflikt-, Sperr- und Lizenzstatus anzeigen
- nie ohne Serverantwort als final bestätigt darstellen

Offline-Datenbank:

- lokale Operation-ID
- Payload-Fingerprint
- Sequenz
- Geräte-ID
- Tag-/Gerätedaten
- Mitarbeiter-/Objektkontext
- Client-Zeit
- Sync-Status
- letzte Antwort

Der Sync-Worker darf eine Operation nur unter derselben Operation-ID erneut senden. Der Batch-Endpunkt verarbeitet jede Operation unabhängig und liefert eine Receipt je Operation.

### Phase F – Standard- und sichere NFC-Tags

Standardtag-Flow:

1. NFC-Tag lesen
2. Tag-ID und Geräte-ID bestimmen
3. lokalen technischen Erfolg bestätigen
4. Operation mit Operation-ID erzeugen
5. Server prüft Gerät, Tag, Objekt, Rolle und Zustandsautomat
6. Server bestätigt oder lehnt ab
7. Android zeigt serverautorisierten Zustand

Sicherer Tag-Flow:

1. Server oder Android fordert eine einmalige Challenge an
2. Sichere Tag-/Geräteimplementierung beantwortet die Challenge
3. Android sendet Challenge-ID, Antwort und Operation-ID
4. Server prüft Tag-Sicherheitsstatus und einmaligen Challenge-Verbrauch
5. Wiederholte Challenge wird abgelehnt
6. Server bestätigt den Zustandsübergang

Die konkrete sichere NFC-Implementierung bleibt ein spätes Hardwareentscheidungsgate.

### Phase G – Offline-Synchronisierung

Offline-Policy:

- Buchungsversuche werden lokal als `pending` gespeichert.
- Lokale Zustandsanzeige ist ausdrücklich als nicht serverbestätigt markiert.
- Der Sync-Worker sendet in stabiler Sequenz.
- Ein erfolgreicher Empfang wird als `accepted`/`duplicate` quittiert.
- Konflikte werden `conflict` und nicht still angepasst.
- Replay mit unverändertem Payload bleibt serverseitig unveränderlich.
- Replay mit anderem Payload wird abgelehnt.
- Eine spätere Korrektur ersetzt keine ursprüngliche Synchronisationshistorie.

Ein Offline-Stapel darf nicht die serverseitigen Dienstplan-, Objekt-, Rollen- oder Lizenzprüfungen umgehen. Die Android-App darf lokal anzeigen, was offline möglich wäre, aber nicht den finalen Arbeitszeitstatus.

Die konkrete maximale Offline-Dauer wird nicht angenommen. Bis zur Abnahmephase ist sie als offene Konfiguration festzuhalten.

### Phase H – Browseroberfläche

Erweiterung von `server/views/app.html`:

- Navigationseintrag Zeiterfassung
- Unterbereiche Geräte, Tags, Ereignisse, Korrekturen und Auswertungen
- klar getrennte Anzeige von Plan-Ist und gestempelter Ist-Zeit

Erweiterung von `public/main-app.js`:

- Zeitdaten laden
- Scope und Rolle aus Bootstrap verwenden
- Korrekturen anzeigen und entscheiden
- Geräte und Tags verwalten
- Exportlinks anbieten
- Lizenzstatus und Sperrzustände anzeigen

Keine Browserlogik darf Mutationsrechte allein durch fehlende UI verbergen. Der Server bleibt alleinige Autorität.

### Phase I – Auswertungen und Exporte

Auswertungsdimensionen:

- Mitarbeiter
- Objekt
- Tag/Gerät
- Tag
- Pausen
- Soll-Zeit aus Dienstplan
- gestempelte Ist-Zeit
- Abweichung
- Korrekturstatus

CSV-Export:

- UTF-8
- deutsche Spaltenüberschrift
- Zeitraum
- Mitarbeiter-ID, Mitarbeitername
- Objekt-ID, Objektname
- Schicht-ID
- Komm-, Pausen-, Geh-Zeit
- Soll- und Ist-Stunden
- Abweichung
- Korrekturstatus

PDF-Export folgt dem vorhandenen PDFKit-Stack und den bestehenden Exportregeln. Das PDF-Format kann erst nach Festlegung der Abnahmespalten final definiert werden.

### Phase J – Betrieb und Abnahme

- Neue Migration beim App-Start automatisch ausführen
- Docker-Image mit unveränderten Node-/PostgreSQL-Anforderungen
- Produktionsapp ohne Testdaten starten
- Lizenzentitlement in Produktionsumgebung prüfen
- Datenbankdump mit Zeiterfassungstabellen durchführen
- Restore auf Testdatenbank durchführen
- Android-APK als separates Build-Artefakt behandeln
- Android-Auslieferung nicht als Docker-Volume erforderlich
- Caddy-/CSP-Konfiguration auf Android API-Aufrufe ohne Browser-Cookie prüfen

## Rechte-/Scope-Matrix

| Aktion | employee | site_lead | dispatcher | management | admin |
|---|---|---|---|---|---|
| Eigene Buchungen lesen | Ja | Nur falls Mitarbeiter im Scope | Ja | Ja | Ja |
| Fremde Buchung lesen | Nein | Nur eigener Object-Scope | Ja | Ja | Ja |
| Eigene Korrektur beantragen | Ja | Ja, falls eigener Mitarbeiter | Ja | Ja | Ja |
| Fremde Korrektur entscheiden | Nein | Nur eigener Object-Scope | Nach bestehender Policy | Ja | Ja |
| Geräte verwalten | Nein | Nein | Nur wenn Produktrolle erweitert wird | Ja | Ja |
| Tags verwalten | Nein | Nein | Nur wenn Produktrolle erweitert wird | Ja | Ja |
| Auswertungen exportieren | Nur eigene Daten | Nur eigener Object-Scope | Ja | Ja | Ja |
| Lizenz verwalten | Nein | Nein | Nein | Ja | Ja |

Diese Matrix muss durch Servertests bestätigt werden. Die UI darf Rechte nicht als Sicherheitsgrenze behandeln.

## Lizenzintegration

Das Modul verwendet:

```text
Entitlement-Key: time_tracking
Entitlement-Wert: { enabled: true }
```

Die Implementierung schützt:

- Geräte- und Tag-Mutationsrouten
- alle Buchungsrouten
- Offline-Sync
- Korrekturen
- Auswertungen und Exporte

Der lokale Lizenzstatus folgt der bestehenden 7-Tage-Offline-Grace. Serverrouten dürfen keine länger gültige Lizenz simulieren.

Sicherheitsstatus:

- `unconfigured`: Modul verweigert
- `expired`/`revoked`/`invalid`: Modul verweigert
- `offline_expired`: Modul verweigert
- `offline`/`active` mit `time_tracking.enabled=true`: Modul erlaubt

Die Android-App zeigt den Modulstatus, kann ihn aber nicht serverseitig erzwingen.

## Idempotenz- und Replay-Spezifikation

Jede Mutationsoperation enthält:

- UUID `operationId`
- Geräte-ID
- Sequenznummer
- `payloadFingerprint`
- Clientzeit
- Serverzeit später

Die Datenbank speichert pro Operation:

- `operationId`
- Payload-Fingerprint
- Ergebnisstatus
- Serverevent-ID bzw. Fehlercode
- Empfängerzeit

Wiederholungen:

| Situation | Ergebnis |
|---|---|
| gleiche Operation-ID, gleicher Fingerprint | bestehende Quittung |
| gleiche Operation-ID, anderer Fingerprint | `409` |
| neue Operation-ID, gültiger Zustand | neues Event |
| neue Operation-ID, identischer NFC-Zeitpunkt | fachlich als mögliches Duplikat prüfen |

Der Server darf niemals nur anhand einer NFC-UID oder Android-Zeit als sicherer Replay-Abwehr gelten.

## Testmatrix

### Server-Unit-Tests

- Zustandsautomat alle gültigen und ungültigen Übergänge
- Korrekturhistorie
- Zeit- und Schichtzuordnung
- Rollen und Object-Scope
- Gerätesperre
- Tagsperre
- Lizenzstatus
- Idempotenz
- Payload-Fingerprint
- standarder Tag
- sicherer Tag mit Challenge
- Replay-Challenge
- Additivität der Migration

### Datenbank-/Integrationstest

- PostgreSQL-Container
- echte Migration
- Seed-Mitarbeiter, Objekte und Schicht
- zwei gleichzeitige Syncs
- Server-Rollback bei Konflikt
- Backup/Restore mit Zeiterfassungsdaten
- Restore mit Korrekturen und Sync-Quittungen

### Android-Tests

- NFC Intent, Technikfilter und Unknown-Tag
- Standardtaglesen
- secure Tag Challenge
- Offline-Pending
- Sync-Retry
- Duplicate-Receipt
- Conflict-Receipt
- Sessionablauf
- TOTP-Neuanmeldung
- Gerätewechsel
- Test auf realem NFC-Gerät

### Browser-Tests

- Login/TOTP pro Rolle
- Zeiterfassungsansicht
- Geräte-/Tagverwaltung
- Korrekturentscheidung
- Daily-/Monthly-Auswertung
- CSV- und PDF-Export
- lizenzierte/lizenzfreie UI
- Desktop- und Mobile-Viewport
- Screenshots

## Browser-Screenshots

Screenshots werden erst nach authentifizierter Browserabnahme erzeugt und liegen unter:

```text
docs/time-tracking/screenshots/
  01-overview-desktop.png
  02-device-management.png
  03-tag-management.png
  04-correction-flow.png
  05-daily-report.png
  06-monthly-report.png
  07-license-disabled.png
  08-mobile-time-tracking.png
```

Ein Produktiv-Login oder reale personenbezogene Daten dürfen nicht in Test-Screenshots landen. Die Seed-Testdaten bleiben auf Testkonten begrenzt.

## Konkrete Abnahmekriterien

Die spätere Implementierung ist erst abgeschlossen, wenn:

1. Jede Servermutation eine stabile Operation-ID und Receipt besitzt.
2. Wiederholter Sync kein Doppelereignis erzeugt.
3. Replay mit anderem Payload abgelehnt wird.
4. Sichere NFC-Challenges einmalig sind.
5. Standardtags als nicht kryptografisch sicher gekennzeichnet sind.
6. Keine Rolle fremde Mitarbeiter oder Objekte liest oder schreibt.
7. Jede Serverroute das Entitlement `time_tracking.enabled` prüft.
8. Offline-Buchungen erst durch Serverreceipt als bestätigt gelten.
9. Dienstplanzuordnung auf dem Server erfolgt.
10. Korrekturen Originalevents unverändert lassen und Historie erzeugen.
11. Auswertungen Soll-, Ist-, Pausen- und Abweichungsdaten konsistent darstellen.
12. CSV- und PDF-/Alternative-Exporte ohne fremde Scope-Daten funktionieren.
13. PostgreSQL-Migration und Restore mit Zeitdaten getestet sind.
14. Android-App auf realem NFC-Gerät und Emulator-Limitierungen geprüft ist.
15. Browser-Screenshots für Rollen- und Lizenzzustände vorliegen.
16. Keine Produktivdaten oder privaten NFC-/Lizenzschlüssel in Testartefakten enthalten sind.

## Hardware-/Emulatorabnahmekatalog

Reale Hardware muss mindestens abgedeckt werden:

- Lesen eines Standard-NFC-Tags
- Lesen eines sicheren NFC-Tags
- unbekannter Tag
- gesperrter Tag
- gesperrtes Gerät
- falscher Objekt-/Gerätekontext
- Offline-Queue und spätere Sync
- Replay-/Doppelbuchung
- Session-/Lizenzablauf
- Nacht- oder Grenzschicht gemäß später festgelegtem Abnahmeregelwerk

Emulatorabnahme:

- NFC-Adapter simuliert Tag-ID und Fehler
- sichere Challenge kann aufgezeichnet und replay-getestet werden
- Sync kann ohne Netzwerk gestartet werden
- UI zeigt Pending-/Conflict-/Accepted-Zustand
- kein Test behauptet echte NFC-Sicherheit

## Bewusst offene Entscheidungspunkte

Die spätere Implementierung darf diese Punkte nicht still annehmen:

1. Minimum-SDK und unterstützte Android-Geräte
2. konkrete sichere NFC-Chip-/Tagfamilie
3. Secure Element, HCE oder sonstiger Schlüssel-/Challenge-Träger
4. Schichtzulassungsfenster und Überlappungsregel
5. maximale Offline-Dauer
6. zusätzliche Pausen-/Sonderbuchungsarten
7. konkrete Geräte-/Geräteschlüsselregistrierung
8. PDF-Spalten und finale Exportformatierung

Jeder Punkt benötigt eine explizite Entscheidung oder dokumentierte Abnahmeregel, bevor der betreffende Implementierungsschritt final festgeschrieben wird.

## Tatsächlich umgesetzter Stand

- Phase A: `003_time_tracking_core.sql` ist vorhanden und wurde live gegen PostgreSQL 16 geprüft.
- Phase B: Zustandsautomat, Fingerprint und Schichtmatcher sind serverseitig implementiert.
- Phase C: Lizenz-, Rollen-, Scope-, Geräte-, Tag-, Challenge-, Event-, Batch-, Korrektur- und Report-Endpunkte sind vorhanden.
- Phase D: Geräte-/Tagverwaltung ist in Server und Browser angebunden.
- Phase E: Native Android-Grundstruktur mit NFC, TOTP-Login, Offline-Room-Queue und Sync-Worker ist vorhanden.
- Phase F: Standard-/Sicher-Tag-Flow ist modelliert; sichere Challenges werden online erzeugt und einmalig verbraucht.
- Phase G: Standard-NFC-Offline-Queue und Idempotenz-Sync sind implementiert.
- Phase H: Browseransicht für Rollen, Geräte, Tags, Events, Korrekturen und Exporte ist vorhanden.
- Phase I: CSV- und PDF-Exports sind serverseitig angebunden.
- Phase J: Docker-App und Produktions-Override wurden gebaut und live geprüft.

### Verifizierte Nachweise

- `npm test`: 15 Tests, 15 erfolgreich.
- Docker Base-Build erfolgreich.
- Docker Produktions-Override-Build erfolgreich.
- Live `/api/health` auf Base- und Produktionsport erfolgreich.
- Additive Zeiterfassungstabellen in PostgreSQL 16 vorhanden.
- Live PostgreSQL-Dump und Restore mit neuen Tabellen erfolgreich.
- Migration 004 live erfolgreich; `effective_time`, `time_tracking_time_accounts` und `time_tracking_time_account_entries` vorhanden.
- Live Login + TOTP: TOTP-Bestätigung erfolgreich.
- Live Lizenzguard: `403`, `licenseStatus: unconfigured`, Feature `time_tracking`.
- Unauthentifizierte Zeiterfassungsrouten: HTTP 401.
- Live Browser: Anmeldungseite gerendert und `/app` ohne Session auf `/` zurückgeleitet.

### Noch nicht behauptbare Nachweise

- Keine reale NFC-Hardware wurde angeschlossen.
- Der Android-Debug-Build und die Android-JVM-Unittest wurden erfolgreich ausgeführt.
- Die Android-Sync-Warteschlange verwendet einen Konfliktstatus ohne Endlos-Retry und lokale Daten werden verschlüsselt gespeichert.
- Server-Events verlangen jetzt ein freigeschaltetes Gerätetoken; Browser- oder freie Mitarbeiter-POSTs gelten nicht als Buchung.
- Zeitkonten, Soll-/Ist-Summen, korrigierte Ist-Zeiten, Live-Dashboard und scope-gefilterte Exporte sind vorgesehen bzw. eingebaut.
- Keine reale Android-Gerätetestung oder sichere-Tag-Chip-Abnahme wurde simuliert.
- Keine authentifizierte Browserrolle wurde mit realem TOTP-Account ausgeführt.
