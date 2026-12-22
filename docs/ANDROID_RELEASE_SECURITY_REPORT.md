# Android-Release-Sicherheit: Umsetzungsbericht

Stand: 22.12.2026 · Geprüft gegen Quellcode, Builds und Signaturprüfungen.

## 1. Bisheriger Signierungsprozess

- `android/app/build.gradle.kts` signierte den Release **nur bedingt**: fehlten Keystore oder Passwortdatei, entstand stillschweigend eine **unsignierte** Release-APK.
- Keystore und Passwort lagen lokal unter `~/.config/wachtwerk/keys/` (ausserhalb des Repositories).
- Die GitHub-CI baute nur eine **unsignierte** Release-APK (`Android release build (unsigned, CI check)`).

## 2. Produktionsschlüssel und Fingerprint

| Angabe | Wert |
|---|---|
| Keystore | `~/.config/wachtwerk/keys/wachtwerk-release.keystore` |
| Alias | `wachtwerk` (RSA 4096, SHA384withRSA) |
| Gültig bis | 2054 |
| Zertifikat | `CN=Alfa Security Soft, O=Alfa Security Soft, L=Berlin, C=DE` |
| SHA-256-Fingerprint | `2e01701c6f215d88d25111cc51503adeddf512f99ac7d245c6bbf4f172df2943` |

Der Fingerprint wurde mit `keytool -list -v` (Keystore) und
`apksigner verify --print-certs` (Release-APK) ermittelt – **beide stimmen überein**.
Der Schlüssel ist unverändert erhalten; es wurde kein neuer erzeugt.
Dateirechte: Verzeichnis `700`, Keystore und Passwortdatei `600`.

## 3. Neue Build-Konfiguration

- **Debug:** unverändert, mit Debug-Schlüssel, ohne Produktionsschlüssel.
- **Release:** Signierung ist jetzt **verbindlich**. Fehlen Keystore oder Passwort,
  bricht der Build mit verständlicher Fehlermeldung ab (`GradleException`) –
  eine unsignierte Release-APK entsteht nicht mehr.
- Zugangsdaten aus Umgebungsvariablen (`ANDROID_KEYSTORE_PATH`,
  `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) mit
  Rückfall auf die bisherige lokale Konfiguration. Keystore- und
  Schlüsselpasswort dürfen verschieden sein.
- Keine Geheimnisse im Code, keine Schlüssel im Repository.

## 4. GitHub-Secrets und Environment

Job `android-release` nutzt das geschützte Environment **`android-production`**:

| Name | Art |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | Secret |
| `ANDROID_KEYSTORE_PASSWORD` | Secret |
| `ANDROID_KEY_ALIAS` | Secret |
| `ANDROID_KEY_PASSWORD` | Secret |
| `ANDROID_SIGNING_SHA256` | Environment-Variable (öffentlicher Fingerprint) |

Ablauf: Keystore ausserhalb des Repository-Verzeichnisses ablegen (`$RUNNER_TEMP`,
Rechte `700`/`600`), signierten Build erzeugen, Signatur mit `apksigner` prüfen,
Fingerprint vergleichen, nur bei Erfolg veröffentlichen, Schlüsseldateien in jedem
Fall löschen. Pull Requests laden keine Produktionsgeheimnisse.

**Hinweis:** Die Secrets selbst müssen im GitHub-Environment noch hinterlegt werden –
das ist eine Einstellung im GitHub-Konto und nicht im Repository ablegbar.

## 5. Verbindliche SHA-256-Prüfung

- `server/time-tracking/production-config.js` prüft den Digest (normalisiert:
  Doppelpunkte entfernt, Kleinschreibung, genau 64 hexadezimale Zeichen).
- Bei `NODE_ENV=production` ist `ANDROID_SIGNING_SHA256` **Pflicht** – der Server
  startet nicht ohne gültigen Wert (`server/index.js`, fail-closed).
- In der Produktionskonfiguration ist der Wert gesetzt (Release-APK-Digest).

## 6. Backend-Änderungen

- Startprüfung der Produktionskonfiguration (kein stilles Überspringen der Signaturprüfung mehr).
- Key Attestation prüft den Signatur-Digest gegen `ANDROID_SIGNING_SHA256` (bestehende Prüfung, jetzt verpflichtend konfiguriert).
- Versionskontrolle: `checkAndroidVersion()` weist Registrierungen mit zu alten oder unbekannten App-Versionen ab (HTTP 426 mit Begründung).

## 7. Versionskontrolle

- Mindestversion: `MIN_ANDROID_VERSION_CODE = 13` (Terminal 1.3.0).
- Aktueller Stand im Repository: `versionCode = 14`, `versionName = 1.4.0`.
- Die Version stammt, wenn attestiert, aus der Attestation – nicht aus einem frei übermittelten Client-Text.
- Ein Client-Feld `versionCode` wird in den normalisierten Metadaten geführt und serverseitig geprüft.

## 8. Update- und Schlüsselrotationsverfahren

- Das Terminal lädt Updates über die Homepage (`terminal-version.json` mit Version
  und SHA-256) und installiert sie nach Bestätigung. Die Prüfsumme wird geprüft.
- Der Keystore-Schlüssel bleibt bei App-Updates erhalten (Alias unverändert).
- **Schlüsselrotation:** Der Auftrag verlangt eine sichere Rotation, wenn die
  Attestation nur die Version zum Zeitpunkt der Schlüsselerstellung nachweist.
  Das ist hier der Fall (die Attestation steckt im Keystore-Schlüssel).
  **Umgesetzt:** `POST /terminal/key/rotate` – der bestehende Geräteschlüssel
  autorisiert den Wechsel, die neue Attestation wird bytegenau gegen eine
  frische, gerätegebundene Challenge geprüft (plus Signatur-Digest und
  App-Version), und erst danach wird `public_key_pem` atomar ersetzt. Geräte-ID,
  Objektzuordnung und Freigabestatus bleiben erhalten; bei Fehlern bleibt der
  alte Schlüssel gültig. Im Terminal erzeugt `DeviceIdentity.createRotationKey`
  den neuen Schlüssel unter einem eigenen Alias, `finishRotation` übernimmt ihn
  erst nach Serverbestätigung, `abortRotation` verwirft ihn sonst.
  Regressionstest: `test/key-rotation.test.js`.

## 9. Testergebnisse

| Prüfung | Ergebnis |
|---|---|
| Backend-Tests (`npm test`) | **264/264 bestanden** |
| Android-Unit-Tests | bestanden |
| Android-Debug-Build | erfolgreich |
| Signierter Release-Build | erfolgreich, `apksigner verify` gültig |
| Fingerprint-Abgleich | `2e01701c…2943` stimmt mit Keystore und Serverkonfiguration überein |
| `npm audit --omit=dev` | 0 Schwachstellen |
| CI-Workflow (YAML) | gültig, Job `android-release` mit Environment `android-production` |

Ein Lauf der GitHub-Actions selbst wurde nicht abgewartet; die Konfiguration ist
aber YAML-geprüft.

## 10. Offene Sicherheitsrisiken

- GitHub-Secrets müssen im Environment `android-production` noch hinterlegt werden.
- Die Version stammt in der Attestation aus `AttestationApplicationId`; ein Client ohne diese Angabe fällt auf den übermittelten `versionCode` zurück (serverseitig geprüft, aber schwächer).
- Der alte Xiaomi-Geräteeintrag aus dem Attestation-Test bleibt aktiv (bewusst nicht geändert).
