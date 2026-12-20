# Android-Terminal UI-Redesign

Bericht zum Redesign der Terminal-Oberfläche (Wachtwerk-Pro). Stand: 18. Dezember 2026.

## Ausgangslage

- UI-Technik: klassisches Android XML-Layout (`activity_main.xml`) mit einer `AppCompatActivity` (`MainActivity.kt`), Material 3 Theme, keine Compose-Einführung.
- Bestehende Logik blieb unangetastet: NFC Reader Mode, Keystore-Geräteidentität, signierte Requests, Kommen/Gehen-Auswahl, Offline-Queue (`SyncQueue`), Lock-Task/Kiosk.
- Vorheriger Zustand: helle Testoberfläche, übergroßer violetter NFC-Button, unstrukturierte Statuszeilen.

## Designsystem

| Baustein | Umsetzung |
|---|---|
| Farben (`values/colors.xml`) | Navy-Hintergrund `#0A1120`, Flächen `#121C30`/`#182642`, Rahmen `#273A5C`, Text `#F5F8FF`/`#A8B6D2`/`#7486A6`, NFC-Akzent Violett `#8B7BFF`, Kommen Grün `#3DDC97`, Gehen Orange `#FF9F5A`, Warnung `#F7C948`, Fehler `#FF7A7A` |
| Typografie | System-Sans (Material), Uhr als Monospace mit `includeFontPadding=false`; Skalen über `dimens.xml` |
| Abmessungen (`values/dimens.xml`, `values-sw600dp/dimens.xml`) | Kartenradius 20dp, Abstände, Uhr 54sp/76sp, Aktionshöhe 76dp/96dp, NFC-Fläche 210dp/300dp |
| Formen/Drawables | `bg_card`, `bg_chip_*`, `bg_action_*` (Selector mit disabled/selected/pressed), `bg_nfc_zone`, `bg_nfc_icon`, `bg_input`, `bg_primary_button`, Vektor-Icons `ic_nfc`, `ic_feedback_*` |
| Theme (`values/themes.xml`) | `Theme.Material3.Dark.NoActionBar` mit Navy-Status-/Navigationsleiste |

## Aufbau des Hauptbildschirms

- **Kopf:** „Wachtwerk Pro“, Eyebrow „ZEITERFASSUNGSTERMINAL“, Status-Chip „Server: online/offline“.
- **Objekt:** dynamischer Objektname aus der bestehenden Serverkonfiguration.
- **Uhr/Datum:** zentrale Monospace-Uhr sekundengenau, Datum mit Wochentag.
- **Status-Chips:** Gerätestatus und Sync (wartende Offline-Buchungen, Konflikte) mit Grün/Gelb/Rot-Semantik.
- **NFC-Bereich:** zentrale Karte mit NFC-Icon, „Ausweis bitte vorhalten“, „Bereit zur Zeiterfassung“ und Haltehinweis.
- **Kommen/Gehen:** zwei große Touch-Flächen; aktive Auswahl grün bzw. orange markiert; Zusatztext beschreibt die Auswahl. Ohne Auswahl bleibt die automatische Ermittlung aktiv.
- **Rückmeldung:** Karte mit Icon, Titel und Detail für Erfolg, Fehler, Offline und Verarbeitung.
- **Diagnosezeile:** technischer Statustext bleibt erhalten.

## Animationen

- Pulsieren des NFC-Icons (Scale/Alpha, 1,6 s, Infinite Reverse).
- Einblenden der Rückmeldung (Alpha, 220 ms).
- Beide Animationen sind deaktiviert, wenn Android „Animationsdauer“ auf 0 setzt (`Settings.Global.ANIMATOR_DURATION_SCALE`); auf dem Testgerät ist das der Fall.
- Animationen laufen auf UI-Threads und berühren den NFC-Lesefluss nicht.

## Startsequenz

- **System-Splash (Android 12+):** `Theme.WachtwerkTimeTracking.Splash` (AndroidX `core-splashscreen`) zeigt das bestehende W-Logo (`ic_launcher_foreground`) auf Navy, ohne neue Markenidentität. Für ältere Versionen greift `values/themes-splash.xml` als Fallback.
- **In-App-Sequenz:** Overlay im bestehenden Layout (`splashOverlay`) mit Radial-Glow-Hintergrund, Logo mit Ring, Schriftzug „Wachtwerk-Pro“, Untertitel „Mobile NFC-Zeiterfassung“ und dezentem Ladebalken. Phasen: Hintergrund (statisch eingeblendet), Logo-Fade/Scale (420 ms), Schriftzug (ab 260 ms), Untertitel (ab 380 ms), Ladeanzeige (ab 520 ms).
- **Kein künstliches Warten:** Das Overlay wird ausgeblendet, sobald die erste Terminal-Statusantwort vorliegt (bzw. nach dem ersten Frame in der Einrichtungsansicht oder bei einem Fehler). Es blockiert keine Netz-, NFC- oder Datenbankoperation.
- **Reduzierte Animationen:** Bei Animationsskala 0 wird die Sequenz sofort beendet; es gibt keine Bewegung und keinen Verzögerungseffekt.

## Display und Kiosk

- Vollbild über Immersive-Sticky-Modus in `onCreate` und `onWindowFocusChanged`.
- Hochformat optimiert. Das Wurzel-Layout ist ein vertikales `LinearLayout`: Kopf, Uhr, Chips und Kommen/Gehen haben feste Höhen, der NFC-Bereich füllt den freien Rest (`layout_weight=1`). Dadurch bleibt die untere Rückmelde-Karte auf kleinen Displays vollständig sichtbar (auf dem SM-S901B verifiziert); ein früherer `ScrollView`-Aufbau schob sie unter die Navigationsleiste.
- Die Einrichtungsansicht behält ihren eigenen `ScrollView` (`setupScroll`).
- Skalierte Dimensionen für Tablets (`sw600dp`).
- Lock-Task/Device-Owner-Logik unverändert.

## Pausen-Erinnerung (ab 1.2.1)

- Der Server liefert in `/terminal/status` `breakReminder` aus
  `server/time-tracking/break-reminder.js`: `onBreak`, `minutes`,
  `overdue` (ab 30 Minuten), `stale` (ab 8 Stunden). Maßgeblich ist der
  letzte Zustand je Mitarbeiter; eine beendete Pause mahnt nicht mehr.
- Das Terminal übernimmt nur das Serverergebnis: Bei `overdue` zeigt es
  „Pause seit X Minuten nicht beendet – bitte Pause beenden!“ und spielt
  zwei Alarmtöne (`ToneGenerator`, `STREAM_ALARM`, je 700 ms, Abstand
  900 ms). Die Wiederholung ist auf max. 1×/Minute begrenzt.
- Der Status wird im Vordergrund alle 60 Sekunden neu abgefragt; die
  Pausendauer bleibt servergestempelt. Nach 8 Stunden ist die Pause
  „stale“: kein endloses Alarmen, sondern Hinweis an die Verwaltung.
- Tests: `test/break-reminder.test.js` (7 Tests, inkl. genau 30 Minuten,
  beendeter Pause, ungültiger Zeitstempel und 8-Stunden-Grenze). Der
  Debug-Build 1.2.3 enthält `playBreakReminderTone`.

## Geänderte Dateien

- `android/app/src/main/java/com/wachtwerk/timetracking/MainActivity.kt`
- `android/app/src/main/res/layout/activity_main.xml`
- `android/app/src/main/res/values/strings.xml`
- `android/app/src/main/res/values/themes.xml`
- Neu: `android/app/src/main/res/values/colors.xml`, `dimens.xml`, `styles.xml`, `values-sw600dp/dimens.xml`, 13 Drawables

## Verifikation

- `./gradlew :app:assembleDebug :app:testDebugUnitTest`: erfolgreich.
- `npm test` (Server, UI- und Sicherheitsregressionen): **90/90 bestanden**.
- ADB-Verbindung zum Samsung SM-S901B über Tailscale, APK per ADB installiert und gestartet; App läuft ohne Absturz, Terminal `Gerät: aktiv`, Objekt „Kooperative Leitstelle der Polizei Berlin“.
- Screenshots vom Gerät: Bereitschaftszustand mit vollständig sichtbarer Rückmelde-Karte; „Kommen“/„Gehen“-Auswahl im Browser-/ADB-Test (Auswahl-Markierung grün/orange); Startsequenz (System-Splash mit W-Logo und nahtloser Übergang in den Terminal-Bildschirm, kein Absturz).

## Bekannte Einschränkungen

- Die In-App-Startsequenz ist so kurz wie der echte Start und deshalb schwer zu fotografieren: Sie endet mit der ersten Serverantwort. Auf dem Testgerät mit Animationsskala 0 wird sie gemäß Vorgabe sogar vollständig übersprungen. Die Animationen selbst (Fade/Scale) sind deshalb nicht als Standbild belegt.
- Screenshots für erfolgreiche Buchung, Fehler und Offline-Zustand konnten nicht erzeugt werden: Auf dem Testgerät gibt es keine für heute passende Schicht, und der Offline-Test war nicht möglich, weil das Abschalten von WLAN/Flugmodus per ADB die Tailscale-Verbindung des Handys unterbrochen hat. Die Darstellung dieser Zustände ist implementiert und per Quelltext-Tests abgedeckt, aber nicht auf dem Gerät fotografiert.
- Nach dem Offline-Test war das Handy zwischenzeitlich nicht erreichbar; WLAN/Flugmodus wurden per ADB wieder eingeschaltet.
- Reduzierte Animationen wurden nur auf dem Testgerät (Animationsskala 0) geprüft.
