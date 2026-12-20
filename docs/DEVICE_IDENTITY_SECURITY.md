# Geräteidentität und Freischaltung

## Status und Sicherheitsgrenzen

Diese Erweiterung ergänzt die bisherige Zeiterfassung mit registrierten Android-Geräten, einer zentralen Freigabe und einer Signatur je Terminal-Anfrage. Neue Android-Geräte erhalten **keinen HMAC-Geräteschlüssel**. Vorhandene Datensätze bleiben durch die Migration im Legacy-HMAC-Modus nutzbar; sie sind als `legacy_hmac` erkennbar und sollten schrittweise ersetzt oder widerrufen werden.

**Key Attestation wird serverseitig geprüft** (`server/time-tracking/attestation.js`), sofern das Gerät eine Kette liefert. Geprüft werden: Zertifikatskette bis zu den gepinnten Google-Hardware-Attestation-Roots (`android.googleapis.com/attestation/root`), Gültigkeitszeiträume aller Zertifikate, Bindung der Attestation-Challenge an die ausgegebene Registrierungs-Challenge, App-Paketname und – falls `ANDROID_SIGNING_SHA256` gesetzt ist – der Signatur-Digest, sowie Verified-Boot-Zustand und Gerätesperre aus der Attestation-Erweiterung. Die Sicherheitsstufe (`strongbox`/`hardware`/`software`) stammt aus dem attestierten Key-Origin, nicht aus der Client-Angabe `key_security_level`. Nicht prüfbare Ketten erhalten `failed` bzw. `unsupported` und niemals `verified`; die Freischaltung entscheidet weiterhin eine berechtigte Person.

## Registrierung

1. Die Android-App erzeugt lokal eine UUID und einen ECDSA-P-256-Schlüssel im Android Keystore. Der private Schlüssel wird nicht exportiert und nie an den Server geschickt.
2. Die App fragt eine optionale Key-Attestation-Challenge an, erzeugt den Schlüssel und übermittelt den öffentlichen SPKI-Schlüssel, die Geräteinformationen und ggf. die Zertifikatskette.
3. Der Server gibt eine fünf Minuten gültige, einmalige Registrierungs-Challenge aus. Die App signiert die Challenge, die Geräte-ID, den öffentlichen Schlüssel und die normalisierten Metadaten.
4. Der Server prüft den öffentlichen Schlüssel und die Signatur und legt das Gerät zunächst als `pending` an. Objekt und Zeiterfassung bleiben gesperrt.
5. Eine berechtigte Person weist ein Objekt zu und genehmigt das Gerät (`approved`). Die Aktivierung (`active`) ist ein separater Statuswechsel.
6. Die App pollt den Status. NFC-Buchungen sind clientseitig deaktiviert, bis der Status `active` bestätigt wurde; die verbindliche Prüfung erfolgt immer serverseitig.

Neuinstallation erzeugt eine neue Geräte-ID und einen neuen Schlüssel. Die Android-ID ist nur eine zusätzliche, nicht vertrauenswürdige Geräteinformation.

## Statusübergänge

| Von | Erlaubte Übergänge |
|---|---|
| `pending` | `approved`, `blocked`, `revoked` |
| `approved` | `active`, `blocked`, `revoked` |
| `active` | `blocked`, `revoked` |
| `blocked` | `active`, `revoked` |
| `revoked` | keine (terminal) |

Der Server prüft Übergänge, Objektzuordnung und Benutzerrolle. `management`/`admin` verwalten global. `site_lead` ist auf die vorhandenen zugewiesenen Objekte begrenzt; ein noch nicht zugewiesenes Gerät kann nur global freigegeben werden. Mitarbeiter erhalten keine Verwaltungsaktion. Statusänderungen schreiben einen Geräteverlauf und einen Eintrag im Audit-Log.

## Gerätesignatur / Replay-Schutz

Bei jedem Terminal-Aufruf fordert die App eine Challenge an, die an HTTP-Methode, exakten API-Pfad und SHA-256 des tatsächlichen Request-Bodys gebunden ist. Die App signiert mit `SHA256withECDSA`; der Server prüft die Signatur mit dem gespeicherten öffentlichen Schlüssel. Challenges laufen nach 45 Sekunden ab und werden unter Datenbanksperre einmalig verbraucht. Fehlende, manipulierte, abgelaufene oder wiederverwendete Challenges werden zurückgewiesen.

Geschützte Terminal-Routen: Status, Metadaten aktualisieren, Tag auflösen, NFC-Challenge, Buchung und Batch-Synchronisierung. Die Geräte-Challenge-Ausgabe ist rate-limitiert. In `NODE_ENV=production` verlangen Registrierung und Terminalkommunikation TLS (`req.secure`); die App akzeptiert ausschließlich `https://`.

Sichere NFC-Tags behalten ihre Challenge-Verarbeitung. Neue, kryptografisch registrierte Geräte signieren den Tag-Challenge-Proof mit ihrem Keystore-Schlüssel. Legacy-Geräte verwenden weiterhin HMAC. Der Server verbraucht die Tag-Challenge vor der Buchungsverarbeitung und erhält diesen Verbrauch auch dann, wenn die Buchung anschließend abgewiesen wird.

## Offline und Objektbindung

Offline gespeicherte Standard-Tag-Vorgänge sind unbestätigt. Beim Synchronisieren braucht das Gerät erneut eine gültige Signatur und den aktuellen Status `active`; der Server prüft anschließend Gerät, Objekt, Tag, Mitarbeiter, Schicht, Zustandsübergang und Idempotenz für jede Buchung. Eine Widerrufung kann daher keine bereits lokal gespeicherten Buchungen am Server vorbeischleusen. Der Server übernimmt sie nicht stillschweigend.

Die Objektzuordnung wird ausschließlich aus dem Server-Datensatz des Terminals abgeleitet. Ein Tag mit fremder Objektzuordnung oder fehlende serverseitige Schichtzuordnung wird abgewiesen. Das Terminal erhält keine Auswahlmöglichkeit für das Objekt.

## Datenbankmigration

`db/migrations/007_device_identity_security.sql` ist additiv und wiederholbar. Sie ergänzt:

- Schlüssel, Geräteinformationen, Attestierungsstatus und Authentifizierungszeitpunkt.
- `security_status` und Zeitpunkte/Akteure für Freigabe und Widerruf.
- `legacy_auth_allowed`: Bereits vorhandene, provisionierte HMAC-Geräte behalten einmalig ihre Kompatibilität. Die Migration setzt alte `status='active'`-Datensätze, die noch den Default `activation_status='pending'` aus Migration 005 tragen, wieder auf aktiv; ausgesetzte Legacy-Geräte bleiben gesperrt. Neue Geräte sind standardmäßig **nicht** für HMAC zugelassen.
- Challenge-Tabellen mit Zweck, Gültigkeit und Verbrauchszeit. Abgelaufene Auth- und NFC-Tag-Challenges älter als eine Stunde werden bei Enrollment-/Auth-Challenge-Anfragen höchstens alle zehn Minuten bereinigt.

Die Migration wurde in der separaten Testdatenbank zweimal ausgeführt. Ein Probe-Datensatz ohne öffentlichen Schlüssel wurde als `legacy_auth_allowed=true` übernommen und anschließend entfernt. Die Datenbank der Demo-Instanz wurde nicht verändert.

Manuelle Neuanlage von HMAC-Geräten ist deaktiviert (`POST /api/time-tracking/devices` liefert HTTP 410). Bestehende Legacy-Geräte bleiben vorerst nutzbar, bis sie ersetzt oder gesperrt werden; die Umstellung des gesamten Bestands ist deshalb noch nicht abgeschlossen.

## Endpunkte

- `POST /api/time-tracking/devices/enrollment/attestation-challenge` – optionale Attestation-Challenge.
- `POST /api/time-tracking/devices/enrollment/challenge` – Geräte-ID, öffentlicher Schlüssel, Geräte-Metadaten und optionales Attestation-Zertifikat; liefert eine fünf Minuten gültige Challenge.
- `POST /api/time-tracking/devices/enrollment` – signierte Registrierung; erzeugt `pending`.
- `POST /api/time-tracking/terminal/auth/challenge` – kurzlebige, an Request und Body gebundene Geräte-Challenge.
- `POST /api/time-tracking/terminal/device/info` – aktualisiert begrenzte Geräte-Metadaten mit Gerätesignatur.
- `GET /api/time-tracking/terminal/status` – authentifizierter Status- und Objektabruf.
- bestehende Terminalrouten für NFC, Buchung und Batch-Sync – bei neuen Geräten zusätzlich mit derselben Signaturpflicht.
- bestehende Geräteverwaltungsrouten für Details, Verlauf und Statusaktion; `approve` weist das Objekt zu, `activate`, `suspend`/`block`, `revoke` und `reassign` unterliegen der Status- und Rollenprüfung.
- Die additive Migration `db/migrations/008_nfc_tag_discoveries.sql` speichert pro UID erste/letzte Sichtung, Scan-Anzahl, Terminal und Objekt. Erfolgreiche Mitarbeiterbuchungen werden nicht doppelt geloggt; erfasst werden nur unbekannte oder noch nicht zugewiesene NFC-UIDs.
- `POST /api/time-tracking/terminal/nfc/discover` – meldet eine unbekannte oder unzugewiesene NFC-UID von einem aktiven, kryptografisch authentifizierten Terminal. Ungültige UIDs und bereits zugewiesene Tags werden abgelehnt; wiederholte Scans werden aggregiert.
- `GET /api/time-tracking/tag-discoveries` – Scan-Log nur für Geschäftsführung/Administrator, einschließlich aktuellem Registrierungs- und Zuordnungsstatus.
- In **Zeiterfassung → NFC-Ausweis-Scan-Log** sehen Verwaltung/Admin UID, erste/letzte Sichtung, Terminal und Scan-Anzahl. Eine unbekannte UID kann direkt in die Tag-Registrierung übernommen und einem Mitarbeiter zugewiesen werden.
- NFC-Tag-Verwaltung: `POST /api/time-tracking/tags` registriert UID, Typ, optionales Objekt und Mitarbeiterbindung; `PATCH /api/time-tracking/tags/:id` ändert unter anderem die Mitarbeiterbindung.

## Android-Sicherheitsstufen

- Schlüsselalgorithmus: ECDSA P-256 / SHA-256 im Android Keystore; die App exportiert nur den SPKI-öffentlichen Schlüssel.
- `software` / `hardware`: grobe lokale Angabe aus Android `KeyInfo`, nicht attestiert. Die Implementierung behauptet nicht, TEE oder StrongBox unterschieden zu haben.
- `unverified`: Zertifikatskette vorhanden, aber Servervalidierung fehlt.
- `unsupported`: keine Attestation-Zertifikatskette verfügbar.
- `failed`: Kette ungültig, nicht vertrauenswürdig oder Challenge/App-Bindung stimmt nicht – niemals als verifiziert behandelt.
- `verified`: Kette gültig bis zu einem gepinnten Google-Root, Challenge und App-Bindung geprüft; Sicherheitsstufe stammt aus der Attestation.

**Duplikatschutz:** Wiederholt dasselbe Gerät denselben Ereignistyp (z. B. zweimal „Kommen“) innerhalb von 10 Sekunden, antwortet der Server mit `duplicate_scan` und legt keine zweite Buchung an (`DUPLICATE_SCAN_SECONDS`). Zusätzlich serialisiert ein Mitarbeiter-Row-Lock parallele Scans, und die eindeutige Operation-ID verhindert doppelte Retries derselben Anfrage.

## Persönliche Zeiterfassungs-Auswertung

Jeder Mitarbeiter hat eine eigene Auswertung in **Mein Bereich → Meine Zeiterfassung**:

- Kennzahlen für den Monat: geleistete Stunden, geplante Stunden und Saldo.
- Tabelle pro Tag mit **Gekommen**, **Gegangen**, Pause, geleisteten und geplanten Minuten, Saldo und Status (abgeschlossen/läuft/unvollständig).
- Einzelne Buchungen (Ereignis, Zustand, Objekt, Gerät) darunter.

Die Daten stammen aus `GET /api/time-tracking/reports/monthly?from=&to=` (serverseitig bereits auf den eigenen Mitarbeiter gefiltert) und werden mit `summarizeEvents` aus den serverbestätigten Buchungen erzeugt. Disposition, Objektleitung und Geschäftsführung können dieselbe Ansicht je Mitarbeiter über **Mitarbeiter → Zeiten** öffnen. Monatswechsel lädt die Auswertung neu.

## Kommen/Gehen am Terminal

Das Terminal bietet drei Schaltflächen **Kommen**, **Gehen** und **Pause**. Eine Buchung erfolgt **nur nach ausdrücklicher Auswahl**: Ohne gewählte Aktion wird der Ausweis nicht gebucht, sondern das Terminal fordert zur Auswahl auf. Die Auswahl ist ein Wunsch, kein Befehl: Der Server prüft beim Scan Dienstplan, aktuellen Mitarbeiterzustand und erlaubten Übergang. **Pause** startet oder beendet die Pause – welches davon gilt, entscheidet der Serverzustand. Ist der gewünschte Schritt nicht möglich (z. B. „Kommen“ trotz bereits laufender Schicht oder in der Pause), antwortet der Server mit `requested_action_not_allowed` und das Terminal zeigt den Grund; es wird keine Buchung erzeugt. Nach einer bestätigten Buchung wird die Auswahl zurückgesetzt.

**Frühestes Gehen:** Ein „Gehen“ wird nur bis **30 Minuten vor dem regulären Schichtende** akzeptiert. Früher antwortet der Server mit `checkout_too_early` samt verbleibender Minuten und legt keine Buchung an; die Auswahl bleibt erhalten, damit direkt bei Schichtende erneut gescannt werden kann. Die Grenze wird mit `MAX_EARLY_CHECKOUT_MINUTES = 30` in `server/time-tracking/time-tracking-router.js` festgelegt und gilt auch für Nachtschichten über Mitternacht.

Ereignisse werden wie bisher in `time_tracking_events` mit `source='terminal'`, Gerät, Tag, Schicht, Zustand und Serverzeit dokumentiert; abgelehnte Anfragen erzeugen einen Sync-Receipt mit Fehlercode.

## NFC-Lesen auf Android 14+

Das Terminal liest Ausweise im **NFC Reader Mode** (`NfcAdapter.enableReaderMode`), nicht per Foreground Dispatch. Foreground Dispatch liefert Tag-Intents über einen `PendingIntent`; Android 14+ blockiert solche Activity-Starts ohne Opt-in (`BAL_BLOCK`), sodass Scans ohne jede Fehlermeldung verloren gingen. Reader Mode übergibt den Tag direkt an die laufende Aktivität. `onNewIntent()` verarbeitet zusätzlich `NDEF_DISCOVERED`, da NDEF-formatierte Tags unter diesem Intent-Typ eintreffen.

## Verifizierte Tests und offene Abnahme

### Tatsächlich ausgeführt

- `npm test`: **68 Tests bestanden, 0 fehlgeschlagen**.
- `node --check` für `server/index.js`, `server/time-tracking/time-tracking-router.js`, `server/time-tracking/device-security.js` und `public/main-app.js`: alle bestanden.
- `git diff --check`: bestanden.
- `node --test test/time-tracking-device-enrollment.test.js`: Enrollment, einmalige Challenges, ausstehender Status, Freigabe/Aktivierung, Sperre/Reaktivierung, terminaler Widerruf, Metadaten-Update, manipulierte Request-Bodys und Einmalverbrauch einer NFC-Challenge bei abgewiesener Buchung geprüft.
- Migrationen `007_device_identity_security.sql` und `008_nfc_tag_discoveries.sql`: wiederholt bzw. beim Neustart auf der separaten Testdatenbank angewandt. Legacy-Probezeilen wurden korrekt auf `active/active` und `blocked/blocked` abgebildet und anschließend entfernt; die neue Scan-Log-Tabelle ist vorhanden. Die Demo-Datenbank wurde nicht verändert.
- `Temurin JDK 17.0.21.1+2` ist benutzerspezifisch unter `~/.local/share/jdks/temurin-17` installiert; `java`/`javac` sind über `~/.local/bin` erreichbar.
- Nach ausdrücklicher Nutzerfreigabe wurde die Google-Android-SDK-Lizenz akzeptiert. Android Command-line Tools 19, Plattform `android-35`, `platform-tools` und Build-Tools `35.0.0` sind unter `~/.local/share/android-sdk` installiert; `android/local.properties` ist lokal und von Git ignoriert.
- Die isolierte Instanz auf Port `8096` wurde mit dem aktuellen Quellcode neu gestartet. Health und Attestation-Challenge antworten lokal und über Tailscale mit **HTTP 200 / application/json**; die Demo auf `8095` bleibt erreichbar. Der Admin-Scanlog-Clientcode wird über HTTPS ausgeliefert.
- `./gradlew :app:assembleDebug`: **BUILD SUCCESSFUL**. Das APK liegt unter `android/app/build/outputs/apk/debug/app-debug.apk`; es wurde per ADB auf dem Samsung SM-S901B installiert. Setup-Fehler sind sichtbar; jeder NFC-Scan wird authentifiziert an den Scan-Log-Endpunkt gemeldet, ohne die UID auf dem Terminalbildschirm anzuzeigen.
- `./gradlew :app:testDebugUnitTest`: **BUILD SUCCESSFUL**.

### Auf echter Hardware geprüft (Samsung SM-S901B, Android)

- Nach Verbindung per ADB (drahtlos) wurde die App direkt auf dem Gerät installiert und gestartet.
- **NFC-Scan erreichte die App nicht:** Der Log zeigte `NDEF_DISCOVERED`-Intents, die Android 14+ mit `BAL_BLOCK` (Background activity launch blocked) verwarf. Zusätzlich behandelte `onNewIntent()` nur `TAG_DISCOVERED`/`TECH_DISCOVERED`.
- Ein Versuch, die Startfreigabe über `ActivityOptions.setPendingIntentBackgroundActivityStartMode` zu erlauben, führte zum Absturz (`pendingIntentBackgroundActivityStartMode must not be set when creating a PendingIntent`) und ist zurückgenommen.
- Die Aktivität nutzt jetzt **NFC Reader Mode** (`enableReaderMode`/`disableReaderMode`) ohne `PendingIntent`; `onNewIntent()` akzeptiert zusätzlich `NDEF_DISCOVERED`.
- Nach dem Update wurde die gescannte UID `04C32DFC330289` tatsächlich im Scan-Log verzeichnet. Damit sind NFC-Lesefluss und Meldung an den Server auf dem Gerät bestätigt.

### Noch nicht auf echter Hardware abgenommen

Keystore-Schlüsselerzeugung, Hersteller-Attestation, sichere/Standard-NFC-Tags und Offline-Synchronisierung wurden nicht vollständig end-to-end abgenommen. Rollen-Scope mit echten Sitzungen und Postgres ist zusätzlich zu integrieren. Key Attestation bleibt nicht verifiziert, wie oben ausdrücklich beschrieben.

