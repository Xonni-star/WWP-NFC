# Key Attestation: Umsetzungsbericht

Stand: 22.12.2026 · Geprüft gegen Quellcode und Testausführung.

## 1. Ursprünglicher Fehler

Die Android-App verwendete zwei verschiedene Challenges:

1. `/devices/enrollment/attestation-challenge` → Challenge für den Keystore-Schlüssel.
2. `/devices/enrollment/challenge` → eine **zweite**, neue Challenge.

Der Server verglich bei der Abschlussprüfung die Attestation gegen Challenge 2,
im Zertifikat steht aber Challenge 1. Eine gültige Hardware-Attestation konnte
deshalb nie als `verified` gelten.

## 2. Technische Fehlerursache

- Challenge 1 wurde nur zufällig erzeugt und dem Server **nicht bekannt**
  (`res.json({ challenge: crypto.randomBytes(32)… })` ohne Speicherung).
- Challenge 2 wurde neu erzeugt und der Attestation-Vergleich nutzte deren Nonce
  (`expectedChallenge: challenge.rows[0].nonce`).
- Zusätzlich wurde der Besitznachweis über die **gespeicherten** Metadaten
  gebildet, inklusive interner Felder (`publicKey`, `attestationChain`), die der
  Client so nicht signiert.

## 3. Vorheriger Registrierungsablauf

App → attestation-challenge (ungeprüfte Challenge) → Keystore-Schlüssel →
enrollment/challenge (neue Challenge) → Signatur über Geräte-ID, Challenge-ID,
Nonce, Schlüssel, Metadaten → enrollment → Server prüft Signatur und Attestation
gegen Challenge 2 → **Attestation kann nicht stimmen**.

## 4. Neuer Registrierungsablauf

1. App → `attestation-challenge` mit Geräte-ID und öffentlichem Schlüssel.
2. Server erzeugt 32-Byte-Challenge, speichert sie (`purpose='attestation'`,
   5 Minuten, einmalig, gerätegebunden) und gibt `challengeId` + `challenge` zurück.
3. App erzeugt den Keystore-Schlüssel mit dieser Challenge (nur wenn noch kein
   Schlüssel existiert; ein registriertes Gerät behält seine Identität).
4. App → `enrollment/challenge` mit `attestationChallengeId`; der Server erzeugt
   keine neue Challenge, sondern übernimmt die Nonce der Attestation-Challenge.
5. App signiert den Besitznachweis, sendet Geräte-ID, Challenge-ID und Signatur.
6. Server prüft Signatur über normalisierte Metadaten, prüft die Attestation
   bytegenau gegen die gespeicherte Attestation-Challenge und legt das Gerät mit
   Status `pending` an. Beide Challenges werden atomar verbraucht.

## 5. Challenge-Lifecycle

| Eigenschaft | Umsetzung |
|---|---|
| Länge | 32 zufällige Bytes (`crypto.randomBytes(32)`) |
| ID | `crypto.randomUUID()` |
| Speicherung | `time_tracking_device_auth_challenges` |
| Gültigkeit | 5 Minuten (`expires_at`) |
| Einmalig | `consumed_at`, `FOR UPDATE` beim Verbrauch |
| Gerätebindung | `device_id=$2` in jeder Abfrage |
| Replay | verbrauchte/abgelaufene Challenges werden abgewiesen (409) |
| Gleichzeitigkeit | Transaktion + `FOR UPDATE` → nur ein Versuch erfolgreich |
| Bereinigung | abgelaufene Challenges werden sofort gelöscht |

## 6. Änderungen an Android und Backend

**Backend** (`server/time-tracking/time-tracking-router.js`)
- `attestation-challenge` speichert die Challenge (vorher: keine Speicherung).
- `enrollment/challenge` verlangt `attestationChallengeId` und prüft sie.
- `enrollment` prüft die Attestation gegen die Attestation-Challenge, verbraucht
  sie atomar und lehnt ab, wenn sie fehlt, abgelaufen oder verbraucht ist.
- Besitznachweis über normalisierte Metadaten.

**Android** (`api/TimeTrackingApi.kt`)
- Holt zuerst die Attestation-Challenge und sendet deren `challengeId` beim Registrierungsaufruf mit.
- Erzeugt nur dann einen neuen Schlüssel, wenn noch keiner existiert.

**Tests** (`test/time-tracking-device-enrollment.test.js`)
- Bilden den echten Ablauf ab; die Test-Dopplung speichert die drei
  Challenge-Arten getrennt und prüft Ablauf und Verbrauch wie die echte Tabelle.

## 7. Datenbankänderungen

Keine. Die Challenge-Tabelle hatte alle nötigen Spalten
(`purpose`, `nonce`, `public_key_pem`, `metadata`, `expires_at`, `consumed_at`).

## 8. Sicherheitsverbesserungen

- Replay-Schutz durch einmaligen, atomaren Verbrauch.
- Keine Attestation-Erfolgsmeldung ohne echte Prüfung (Fail-closed).
- Eine registrierte Geräte-ID erhält keine neue Identität (409 → Status prüfen).
- Interne Metadatenfelder fließen nicht mehr in den Besitznachweis ein.

## 9. Automatisierte Testergebnisse

| Prüfung | Ergebnis |
|---|---|
| `npm test` | **259/259 bestanden** |
| Android Unit-Tests | bestanden |
| Android Debug-Build | erfolgreich |
| Android Release-Build | erfolgreich |
| `npm audit --omit=dev` | 0 Schwachstellen |
| Syntaxprüfung Server/App | erfolgreich |

## 10. Tatsächliche Hardwaretestergebnisse

**Durchgeführt am Xiaomi 24117RN76E (Android-Terminal), 22.12.2026.**

| Schritt | Ergebnis |
|---|---|
| Neue Registrierung (App-Daten zuvor gesichert und zurückgesetzt) | gestartet |
| Server-Challenge | 32 Bytes, `challengeId` + `challenge` erhalten |
| Android-Keystore-Schlüssel und Attestation-Kette | erzeugt |
| Servervalidierung der Attestation | **`verified`** |
| Sicherheitsstufe | **`hardware`** |
| Status nach der Registrierung | `pending` (keine automatische Freigabe) |
| Manuelle Freigabe und Aktivierung durch einen Administrator | durchgeführt |
| Terminal danach | „Gerät: aktiv", „Server: online", Sync 0 wartend |

Damit ist auf echter Hardware belegt, dass die Challenge, mit der der Schlüssel
erzeugt wurde, dieselbe ist, die der Server abschließend verifiziert.

Nebenbefunde, die dabei behoben wurden:
- Der Produktionsprozess lief noch mit altem Code → neu gestartet.
- Die Datenbank erlaubte den Challenge-Zweck `attestation` nicht →
  Migration `012_attestation_challenge_purpose.sql`.
- Der erste Registrierungsversuch las den öffentlichen Schlüssel vor der
  Schlüsselerzeugung („öffentlicher Geräteschlüssel fehlt") → korrigiert.

Nicht am Samsung SM-S901B wiederholt (dort hängen 140 Buchungen an der
Geräte-ID); das Xiaomi diente als Testgerät.

## 11. Offene Punkte und Restrisiken

- Der alte Geräteeintrag des Xiaomi (vor dem Test) bleibt aktiv – bewusst nicht geändert.
- `ANDROID_SIGNING_SHA256` ist jetzt in der Produktionskonfiguration gesetzt
  (Digest der Release-APK: `2e01701c…2943`). Fehlt der Wert, prüft der Server
  den Signatur-Digest nicht – deshalb muss er bei jedem Schlüsselwechsel angepasst werden.
  Konsequenz: Nur noch die Release-APK verteilen; die Debug-APK (Debug-Schlüssel)
  kann sich mit gesetztem Digest nicht mehr registrieren.
- Das Update der gepinnten Google-Attestation-Roots ist ein manueller, dokumentierter Vorgang.
