# Android-Terminal

## Aufbau

Eine `MainActivity` (XML-Layout, Material 3) mit Unterstützung durch:

| Datei | Aufgabe |
|---|---|
| `MainActivity.kt` | Terminal-Oberfläche, NFC-Verarbeitung, Statusabfrage, Kommen/Gehen/Pause |
| `api/TimeTrackingApi.kt` | Signierte HTTP-Aufrufe (OkHttp) |
| `auth/DeviceIdentity.kt` | Keystore-Schlüssel, Attestation-Kette, Metadaten |
| `auth/AuthSession.kt` | Verschlüsselte lokale Speicherung (EncryptedSharedPreferences) |
| `offline/*` | Offline-Warteschlange (Room), Sync-Worker, Scheduler |
| `nfc/*` | Tag-UID und HMAC-Proof für sichere Tags |

## Geräteidentität

- UUID + ECDSA-P-256-Schlüssel im Android Keystore (nicht exportierbar).
- Neue Installation = neue Identität; eine Kopie der Geräte-ID allein ist wertlos,
  weil die Signatur mit dem privaten Schlüssel geprüft wird.
- App-Updates verlieren die Identität nicht (gleiche App-ID, Keystore bleibt).

## Terminalbetrieb

- Reader Mode (kein Foreground-Dispatch-PendingIntent), da Android 14+ solche
  Starts blockiert.
- Kommen/Gehen/Pause: Die Buchungsart muss gewählt werden; der Server entscheidet
  über den gültigen Übergang.
- Frühes Gehen ist erst 30 Minuten vor Schichtende erlaubt.
- Vollbild/Kiosk über Lock-Task, sofern per Device-Owner provisioniert.

## Versionen

`minSdk 26`, `targetSdk 35`, `compileSdk 35`, Kotlin 2.1.

## Grenzen

- Hardwaretests (NFC, Keystore, Attestation) sind nur auf echten Geräten gültig;
  auf dem SM-S901B wurden NFC-Scan und UI geprüft.
- Kein Mitarbeiter-Login in der App (bewusst). Identifikation erfolgt über den NFC-Ausweis.
