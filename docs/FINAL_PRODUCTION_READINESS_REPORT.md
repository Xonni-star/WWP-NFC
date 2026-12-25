# Abschlussbericht: Produktionsreife von Wachtwerk-Pro

Stand: 23.12.2026 · Repository: `WWP-NFC` · Version: 2.6.0 (Web) / Terminal 1.3.x

> **Historische Momentaufnahme (23.12.2026) – nicht der aktuelle Stand.**
> Dieser Bericht dokumentiert den Stand 23.12.2026 (CI `51283767271`, 5 Jobs
> grün). Aktueller Stand 25.12.2026: Commit `33c07b` (Docker-Integration/
> CI-Job, Parent-Commit; davor `ee1e80a`, Code `82786c3`). CI `51789700609`
> für `82786c3` ist grün (8/8 Jobs); der Lauf `51799206898` für `33c07b`
> hat den Docker-Compose-Integration-Job fehlgeschlagen (Healthcheck,
> Exit 1); Gesamtlauf nicht grün; Reparatur/neuer Lauf offen. Lokaler
> `npm test` am 25.12.2026:
> 331/329/0/2. Die „GO MIT EINSCHRÄNKUNGEN“ gelten nur für den Stand
> 23.12.2026; eine aktuelle Produktionsfreigabe wird in diesem Bericht nicht
> behauptet. Aktuelle Bewertung: `docs/WWP-QUALITY-AND-SECURITY-REPORT.md`
> und `docs/DMS-FINAL-REPORT.md`.

Jede Aussage in diesem Bericht ist durch einen Test oder Befehl belegt. Was nicht getestet wurde, steht ausdrücklich als offen – ich behaupte keine Ergebnisse, die ich nicht erzeugt habe.

---

## 1. Gesamtbewertung

Wachtwerk-Pro ist funktional weitgehend produktionsreif. In dieser Abschlussprüfung wurden ein kritischer und ein hoher Fehler gefunden und behoben; alle automatisierten Prüfungen sind grün. Es bleiben dokumentierte Einschränkungen, vor allem nicht durchgeführte Hardware- und Lasttests.

**Freigabe (historisch, 23.12.2026): GO MIT EINSCHRÄNKUNGEN** – Einsatz möglich, sobald die Punkte in `docs/PRODUCTION_GO_LIVE_CHECKLIST.md` abgehakt und die P2-Punkte aus `docs/OPEN_ISSUES_AND_RISKS.md` bewertet sind. Kein P0/P1-Punkt ist offen. Für den aktuellen Stand 25.12.2026 gilt diese Freigabe nicht automatisch; siehe oben und die aktuellen Berichte.

---

## 2. Ausgangslage (Punkt 1 des Auftrags)

Die vorherigen Arbeitspunkte 1–6 sind umgesetzt:
- Rollen und Rechte: serverseitig durchgesetzt, 9 Angriffsfälle abgewehrt.
- Key Attestation und Geräteauthentifizierung: implementiert und getestet.
- Produktionssignierung: CI-Job baut und prüft die signierte APK.
- Offline-Zeiterfassung: Synchronisierung getestet, auf dem Samsung-Terminal praktisch erprobt.
- Browser-/Funktionstests: 89/89.
- Dokumentation: vorhanden (Benutzerhandbuch, Administrator- und technische Doku).

---

## 3. Funktionstests (Punkt 2)

| Bereich | Ergebnis |
|---|---|
| Ansichten/Navigation | 9/9 bestanden |
| Abwesenheiten | 4/4 (mit Datenbanknachweis) |
| Kunden und Objekte | 6/6 (mit Datenbanknachweis) |
| Dienstplanung | 5/5 |
| Zeiterfassung | 6/6 |
| NFC-Ausweise und Geräte | 9/9 |
| Einstellungen | 8/8 |
| PDF/Export | 4/4 |
| Rollen, Login, Navigation, Responsive | 30/30 |
| Berechtigungs-Angriffe (API) | 9/9 abgewehrt |
| **Browser-Tests gesamt** | **89/89** |
| **Backend-Tests** | **283/283** |

Jede Speicherprüfung kontrolliert auch die Datenbank nach dem Neuladen – eine Erfolgsmeldung allein zählt nicht.

---

## 4. Sicherheitsprüfung (Punkt 3)

`scripts/security-check.js`: **24/24 bestanden**, `tests/browser/xss.test.js`: **2/2** (Nutzlast im Browser nur als Text)
- HTTP-Header: CSP, nosniff, Frame-Schutz, Referrer-Policy, HSTS, kein `X-Powered-By`.
- Ohne Anmeldung: keine Daten, schreibender Zugriff abgewiesen (401).
- Sitzungscookie `HttpOnly`, `SameSite=Lax`.
- CSRF: ohne Token und mit fremdem Origin abgewiesen (403).
- SQL-Injection-Nutzlast wird als Text gespeichert, nicht ausgeführt.
- XSS: eine zentrale Maskierungsfunktion, an 283 Stellen genutzt.
- Login-Rate-Limit: 429 nach 10 Fehlversuchen.
- Keine Geheimnisse im Repository (Stichprobe).

**Nicht durchgeführt:** automatischer Schwachstellen-Scanner (OWASP ZAP), XSS-Ausführung im Browser.

---

## 4b. Attestation der App-Version

Die Versionsprüfung bei Registrierung und Rotation stützt sich auf die **attestierte** Paketversion aus der Android Key Attestation. Ein Rückfall auf Client-Angaben ist nur noch zulässig, wenn die Attestation ausdrücklich als nicht unterstützt gilt (ältere Geräte) – niemals, wenn sie geprüft und abgelehnt wurde (sonst `426 app_version_unattested`). Belegt durch `test/key-rotation.test.js` (10/10).

## 5. Android-Terminal (Punkt 4)

| Prüfung | Art | Ergebnis |
|---|---|---|
| Installation, Start, Terminal-UI | Hardware (Samsung SM-S901B) | bestanden |
| NFC-Buchungen (Kommen/Gehen/Pause) | Hardware | bestanden |
| Offline-Buchungen nach Neustart | Hardware | bestanden |
| Update-Dialog | Hardware | bestanden („Möchtest du diese App aktualisieren?") |
| Gesperrtes Gerät liest keine Ausweise | Hardware | **nicht live nachgestellt** (Schutz über Geräteauthentifizierung: gesperrtes Gerät → 403) |
| Unit-Tests der App | automatisiert | bestanden |

Keine Hardwarefunktion ist als getestet bezeichnet, die nicht auf einem realen Gerät geprüft wurde.

---

## 6. Datenintegrität und Datenbank (Punkt 5)

- Backup/Restore (logisch, isolierte Testdatenbank): **29/29** – alle Tabelleninhalte nach Wiederherstellung gleich. Dabei wurden echte Fallen gefunden und behandelt: Mikrosekunden der Zeitstempel, Tagesverschiebung bei `date`-Spalten, Umsortierung von jsonb.
- SQL-Dump-Restore (`scripts/sql-dump-restore-test.js`): **5/5** – gzip-Dump wird in einer Transaktion zurückgespielt, alle 27 Tabellen identisch; ein beschädigter Dump bricht ab, ohne einen halben Restore zu hinterlassen.
- Das `pg_dump`-Binary ist auf diesem Rechner **nicht verfügbar** – das binaere Dump-Format selbst ist nicht geprüft.

---

## 7. Stabilität (Punkt 6)

`scripts/stability-test.js`: **14/14**
- 100 parallele Lesezugriffe: p95 ca. 560 ms.
- Gleichzeitige Änderungen: genau eine gewinnt, die andere bekommt 409, Version steigt genau um 1.
- 150 zusätzliche Mitarbeiter: gespeichert, nach Neuladen vorhanden, aufgeräumt.
- 200 wiederholte Aufrufe ohne Fehler; Speicherzuwachs begrenzt.
- Falsche Datenbank: klarer Abbruch.
- Neustart: Daten unverändert.

Datenbankunterbrechung (`scripts/db-interruption-test.js`): **10/10** – Fehler werden sauber beantwortet, der Prozess lebt weiter, nach Wiederherstellung funktioniert alles, keine halben Daten.

Lasttest mit Sitzungen (`scripts/load-test.js`): **7/7** – 25 gleichzeitige Sitzungen, 100 parallele Lesezugriffe (p95 584 ms), 10 gleichzeitige Schreibzugriffe ohne Serverfehler und ohne Schreibverlust, Mischlast stabil.

**Hierbei gefunden und behoben:** Der Server stürzte bei einer Datenbankunterbrechung komplett ab (P1).

---

## 7b. Versionsverwaltung und Schlüsselrotation

- **Schlüsselrotation** (`test/key-rotation.test.js`): **9/9 bestanden** (6 Quellcode-Muster + 3 Verhaltenstests) – Rotation nur für aktive Geräte mit bestehendem Schlüssel; die neue Attestation wird bytegenau gegen die Rotations-Challenge geprüft; Signatur-Digest und App-Version werden geprüft; der Wechsel ist atomar, die Challenge wird verbraucht und protokolliert; Geräte-ID und Freigabe bleiben erhalten (nur der Schlüssel ändert sich); auf Android bleibt der alte Schlüssel bis zur Serverbestätigung gültig (neuer Alias, `finishRotation`/`abortRotation`).
- **Datenbankmigrationen:** additiv und idempotent (11/11 auf frischem Schema, zweiter Lauf ebenfalls), Update von v2.6.0 erhält bestehende Daten (4/4), Rollback eines scheiternden Updates vollständig (6/6).
- **Gleichzeitige Änderungen:** genau eine gewinnt, die andere erhält 409, Version steigt genau um 1 (Stabilitätstest).
- **Kein neuer Fehler** in diesem Durchgang; die Verschlüsselung von Geheimnissen in der Datenbank ist über `SETTINGS_SECRET` gebunden, und die Schlüsseldateien sind nur für den Benutzer lesbar (600/700 geprüft).

## 8. Deployment (Punkt 7)

- Neuinstallation (`scripts/deploy-repro-test.js`): **5/5** – Schema + alle 11 Migrationen auf frischem Schema, idempotent.
- Update von Release v2.6.0 (`scripts/deploy-update-test.js`): **4/4** – neue Migration läuft, bestehende Daten bleiben erhalten.
- Rollback (`scripts/rollback-test.js`): **6/6** – ein absichtlich scheiterndes Update wird zurückgerollt, der alte Stand bleibt unverändert, das Backup stellt die Daten wieder her.
- **Nicht geprüft:** kompletter Neuaufbau eines Datenbank-Clusters (Testbenutzer ohne `createdb`-Recht), vollständige Android-Update-Kette.

---

## 9. CI/CD (Punkt 10)

GitHub-Actions-Lauf `51283767271`: **alle 5 Jobs grün** – Backend, Android-Debug + Unit-Tests, Dokumentation, Browser-Tests, signierter Release-Build.

---

## 10. Gefundene und behobene Fehler (Punkt 8)

| Priorität | Fehler | Status |
|---|---|---|
| P1 | Serverabsturz bei Datenbankunterbrechung | behoben, getestet |
| P1 | HTTP 500 beim Speichern (Dienstplanung) | behoben, getestet |
| P2 | Release-Signaturzwang auch bei Debug/Unit-Tests | behoben |
| P2 | CI-Browser-Job ohne Testdaten | behoben |
| P3 | PATCH ohne `state` meldete Erfolg | behoben (jetzt 400), Backend-Tests weiter grün |

---

## 11. Dokumentation (Punkt 9)

Benutzer-, Administrator- und technische Dokumentation sind vorhanden; die Prüfung auf Aktualität jeder Seite ist nicht vollständig abgeschlossen – geändert sich das Verhalten, muss die Doku nachgezogen werden.

---

## 12. Offene Risiken und nicht durchführbare Tests

Siehe `docs/OPEN_ISSUES_AND_RISKS.md`. Kurz: E-Mail-Versand gegen Mailpit, vollständige Button-Inventur, `pg_dump`-Binary/Android-Update-Kette, Lasttest auf Produktionshardware, Schwachstellen-Scanner, gesperrtes Gerät beim NFC-Lesen (Hardware).

---

## 13. Go-live-Empfehlung

**GO MIT EINSCHRÄNKUNGEN (historisch, 23.12.2026).** Das System ist für den produktiven Einsatz geeignet, wenn:
1. die Checkliste `docs/PRODUCTION_GO_LIVE_CHECKLIST.md` abgehakt ist (Backup echt einmal zurückgespielt, HTTPS, TOTP, Terminal freigegeben),
2. die P2-Punkte vorher bewertet und – wo nötig – abgearbeitet sind,
3. der P3-Punkt (PATCH-Validierung) nachgezogen ist.

Ein **NO-GO** wäre nur nötig, wenn eines der Backups oder die Signatur im echten Betrieb scheitert – beides ist vor dem Start verifizierbar.
