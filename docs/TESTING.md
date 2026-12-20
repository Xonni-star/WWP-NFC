# Testverfahren und Testnachweise

## Testarten

| Art | Ort | Ausführung |
|---|---|---|
| Server-/Sicherheitsregressionen (node:test) | `test/*.test.js` | `npm test` |
| Android-Unit-Tests (JUnit) | `android/app/src/test` | `cd android && ./gradlew :app:testDebugUnitTest` |
| Android-Build | – | `cd android && ./gradlew :app:assembleDebug` |
| Hardware-Instrumentationstest | `android/app/src/androidTest` | nur auf echtem Gerät (`connectedDebugAndroidTest`) |

Die node:test-Suite enthält auch statische Regressionstests: Sie prüfen
Quelltext und Layout-XML auf konkrete Sicherheitszusagen (z. B. keine
Klartext-Secrets, Pflicht-Auswahl am Terminal, Entity-Filter im Server).

## Aktuelle Nachweise

Auf diesem System tatsächlich ausgeführt:

- `npm test`: vollständige Suite grün (siehe `docs/PRODUCTION_READINESS_REPORT.md` für die Zahl des letzten Laufs).
- `./gradlew :app:assembleDebug :app:testDebugUnitTest`: erfolgreich.
- APK per ADB auf einem Samsung SM-S901B installiert und gestartet; NFC-Scan,
  Karten- und Fehlerpfade dort beobachtet.
- Weboberfläche im Browser (Chromium) unter `https://alfasecuritysoft.com/apleona` geprüft.

## Nicht nachgewiesen

- Kein vollständiger Ende-zu-Ende-Test einer echten Kommen-/Gehen-Buchung auf
  Hardware mit Schichtzuordnung (nur Teilbeobachtungen).
- Keine Attestation-Prüfung auf einem echten Gerät mit gültiger Google-Kette
  als automatischer Nachweis (Implementierung und Unit-Tests vorhanden).
- Kein Querformat-/Tablet-Test auf Hardware.

Hardwaretests gelten nur dann als bestanden, wenn sie tatsächlich auf Hardware
ausgeführt wurden.

## Attestation

`test/key-attestation.test.js` prüft funktional: korrekte Feldpositionen der KeyDescription,
Challenge-Bindung, AttestationApplicationId (Paketname + Digests), RootOfTrust sowie die
Ablehnung manipulierter, unvollständiger und fremder Ketten. Ein positiver Ende-zu-Ende-Test
mit einer echten Google-Attestation fehlt weiterhin (kein Testgerät/Testvektor vorhanden).
