# Device-Sicherheit

Stand: 25.12.2026 · Commit `33c07b` (Docker-Integration/CI-Job, Parent-Commit;
davor `ee1e80a`, Code `82786c3`). Die 25.12.2026-Runde hat keine
Hardware-/Instrumentationstests ausgeführt; dieses Modell ist serverseitig
und im Code geprüft, keine neue Gerätebestätigung.

Geräteidentität und Freischaltung sind ausführlich in
[`DEVICE_IDENTITY_SECURITY.md`](DEVICE_IDENTITY_SECURITY.md) beschrieben.
Diese Seite fasst das Modell zusammen.

## Identität

- Jedes Terminal hat eine dauerhaft gespeicherte UUID und einen
  ECDSA-P-256-Schlüssel im Android Keystore. Der private Schlüssel verlässt das
  Gerät nie.
- Registrierung über Challenge-Response (`POST /devices/enrollment/challenge`
  und `POST /devices/enrollment`).
- Eine Geräte-ID allein beweist nichts – für jede Anfrage wird eine
  gerätespezifische Signatur über Methode, Pfad und Body-Hash geprüft.

## Statusmodell

| Von | Erlaubte Übergänge |
|---|---|
| `pending` | `approved`, `blocked`, `revoked` |
| `approved` | `active`, `blocked`, `revoked` |
| `active` | `blocked`, `revoked` |
| `blocked` | `active`, `revoked` |
| `revoked` | keine (endgültig) |

Freigabe weist das Objekt zu; die Aktivierung ist ein separater Schritt.
Gesperrte und widerrufene Geräte können nicht buchen.

## Legacy-HMAC

Bestehende HMAC-Geräte bleiben über `legacy_auth_allowed` nutzbar und sind als
`legacy_hmac` erkennbar. Neue HMAC-Geräte lassen sich nicht mehr anlegen
(`POST /devices` → HTTP 410). Der Altbestand sollte ersetzt oder gesperrt werden.

## Attestation

Die Attestation-Prüfung ist in [`KEY_ATTESTATION.md`](KEY_ATTESTATION.md)
beschrieben.
