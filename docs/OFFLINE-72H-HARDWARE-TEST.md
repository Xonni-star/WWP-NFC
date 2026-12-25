# 72-Stunden-Hardwaretest Offline-Synchronisierung

> **Status: AUSSTEHEND / NICHT AUSGEFÜHRT.**
> Dieser Dokument beschreibt einen reproduzierbaren Testplan. Der 72-Stunden-Test
> an einem physischen Gerät wurde **nicht** durchgeführt. Es liegen keine
> Buchungs-, Sync- oder Konfliktdaten aus einem echten Testzeitraum vor.
> Beschleunigte Unit- oder Instrumented-Tests ersetzen diesen Hardwaretest nicht
> (siehe „Abgrenzung“ am Ende).

## 1. Zweck und Abgrenzung

Der Test prüft, ob das Android-Terminal über 72 Stunden mit
unterbrochener Internetverbindung zuverlässig bucht, nach Wiederherstellung
sämtliche zulässigen Vorgänge genau einmal synchronisiert und bei
Gerätewiderruch keine Buchung stillschweigend verliert oder als erfolgreich
meldet.

Abgrenzung:

- **Kein Ersatz durch Unit-/Instrumented-Tests.** Die automatisierten Tests
  (`SyncBatchProcessorRegressionTest`, `SyncOfflineIntegrationTest`) laufen
  ohne Hardware und ohne echten Netzwerkunterbruch; sie belegen die
  Entscheidungslogik und die Komponentenzusammenarbeit, nicht 72 Stunden
  realen Betrieb, Aufwärmen, Akku-Verhalten oder NFC-Robustheit.
- **Keine Produktivdaten.** Es gilt eine ausdrücklich freigegebene
  Testumgebung mit Testmitarbeiter, Testausweis und isoliertem Terminal.
- **Keine Abwendung von Sicherheitsprüfungen.** Der Test nutzt ausschließlich
  die freigegebene Testfreigabe; ein Gerätewiderruf wird nur für den
  separaten Revoke-Versuch (Phase 4) serverseitig ausgelöst.

## 2. Voraussetzungen

| Punkt | Anforderung |
|---|---|
| Gerät | ausdrücklich freigegebenes Testgerät (Soll: Samsung Galaxy S22 / SM-S901B, Android-Version dokumentieren) |
| App | debug- oder testfreigegebene Build mit bekannter `versionName`/`versionCode` und Build-ID; Build vor dem Test nicht mehr ändern |
| Testumgebung | isolierte Serverinstanz/Testmandant, keine produktiven Mitarbeiter-, Ausweis- oder Dokumentdaten |
| Testperson | ausgewiesene Testmitarbeiterin/Testmitarbeiter mit eigenem Testausweis |
| Netzwerk | kontrollierbarer Zugriff: WLAN und mobile Datentarife einzeln abschaltbar, eventuell Router-/AP-Isolation; NFC bleibt unabhängig vom Internet nutzbar |
| Zeit | Server- und Gerätezeit prüfen; NTP/UTC-Referenz notieren (die Buchung nutzt die Client-Zeit, der Server setzt die effektive Zeit) |
| Energie | Ladegerät bzw. ausreichend Akku; 72 h ohne Unterbrechung planen; Bildschirmtime/Idle-Einstellungen dokumentieren |
| Protokoll | Tabelle aus Abschnitt 8 ausfüllen, Screenshots/Logs sichern, Zeitstempel UTC + lokale Zeit |
| Diagnose | Terminal-Statuszeile „Sync: … wartend“/„… Konf.“ und „Serverhinweis: …“ sowie `adb logcat` und (Debug-Build) `run-as`-Datenbankdump |

Hinweis: Der Test läuft auf einem Kiosk-Terminal. Sperrbildschirm, Kiosk-Modus
und Befehlslock vorher prüfen, damit kein Testvorgang überzeichnet oder
verloren geht.

## 3. Phase 1 – Vorbereitung

1. Gerät, Android-Version, Build-Nummer und App-Version (`versionName`/
   `versionCode`) dokumentieren; Screenshot des Startbildschirms und der
   Geräteinformationen anlegen.
2. Terminal serverseitig registrieren/freigeben; Gerätestatustechnik
   (`active`) prüfen. Kein neues Gerät während des Tests registrieren.
3. Testmitarbeiter und Testausweis zuordnen; Schichtplan für die Testzeit
   anlegen (mehrere Tage, damit Übergänge und Mehrdeutigkeiten prüfbar sind).
4. Serverzustand kontrollieren: Erreichbarkeit, letzte Syncs, Fehlerlogs,
   aktuelle Buchungszahlen. Ausgangsbestand dokumentieren:
   - Anzahl offener lokaler Buchungen (muss 0 sein),
   - Anzahl Konflikte/Rejections (muss 0 sein),
   - Anzahl Server-Buchungen im Testmandant (Referenzwert).
5. Lokale Warteschlange einmal manuell leeren bzw. auf „0 wartend“ bringen,
   bevor die Offline-Phase beginnt. Sonst sind spätere Ergebnisse nicht
   zuordenbar.
6. Protokollkopie anlegen (Abschnitt 8), Startzeitpunkt notieren.

Abbruchkriterium Phase 1: Wenn Ausgangsbestand nicht 0/0/Referenz ist, keine
Offline-Phase starten, sondern zuerst bereinigen und den Ausgang erneut
dokumentieren.

## 4. Phase 2 – Offline-Betrieb (ca. 72 h)

1. Internet des Testgeräts unterbrechen (z. B. Flugmodus oder WLAN/mobile
   Daten getrennt abschalten). Zugriffscheck: Terminal zeigt „Server:
   offline“/„Sync: N wartend“.
2. Gezielte Buchungen durchführen. Rhythmus und Umfang dokumentieren, z. B.:
   - Dauerbetrieb mit Check-in/Check-out-Paaren über den kompletten Zeitraum,
   - zusätzlich Pausen/Übergänge, sofern im Testzeitraum vorgesehen,
   - mindestens eine Buchung pro Schicht und mehrere Schichten über Tage.
3. Jede Buchung protokollieren: Zeit (Client/Server), Mitarbeiter, Ausweis,
   Aktion, Ergebnis der App (Offline-Hinweis), lokale Warteschlangenanzahl
   davor/nachher. Die serverseitige Operation-ID steht nicht zwingend in der
   Oberfläche; im Debug-Build über die lokale Datenbank auslesen
   (`run-as com.wachtwerk.timetracking databases …` bzw. SQLite-Dump) und zu
   der Uhrzeit zuordnen. Ohne Debug-Build ist die Operation-ID nicht
   sichtbar – dann ist das als Protokolllücke zu kennzeichnen, nicht zu
   schätzen.
4. Regelmäßig (z. B. alle 4–6 h) die lokale Warteschlange prüfen: Die Anzahl
   muss der Zahl der seit dem letzten Sync gebuchten Vorgänge entsprechen;
   es dürfen keine Vorgänge verschwinden oder doppelt auftauchen.
   Screenshot der Statuszeile machen.
5. Mindestens einmal die App vollständig beenden und neu starten (Ausnahme
   im Kiosk-Modus nur mit freigegebenem Vorgehen); danach prüfen, dass alle
   Buchungen noch in der Warteschlange sind.
6. Einen Geräte-Neustart durchführen, sofern das Testgerät und das Kiosk-
   Vorgehen es zulassen. Danach erneut prüfen: lokale Warteschlange vollständig
   vorhanden, keine doppelten Einträge, Terminal erreicht den Startzustand.
7. Belastbare Unterbrechungen dokumentieren (Akku, Neustart, Zeitumstellung,
   NFC-Fehler). Jede Abweichung mit Uhrzeit und Wirkung in das Protokoll
   aufnehmen.

Erwartung in Phase 2: Keine Buchung wird akzeptiert (kein Internet), keine
lokale Buchung geht verloren, es entstehen keine Duplikate durch wiederholte
Scans (stabile Operation-ID), die Warteschlange wächst um genau die
durchgeführten Buchungen.

## 5. Phase 3 – Synchronisierung nach Wiederherstellung

1. Internet wiederherstellen. Beobachten, ob eine sofortige Synchronisierung
   startet (Reconnect/Foreground) und ob der periodische Sync (15 Minuten) folgt.
2. Sobald „Sync: 0 wartend“/„0 Konf.“ erscheint, die Serverantworten und
   Sync-Receipts kontrollieren: pro Batch die Antwort (HTTP-Status, pro
   Operation `accepted`/`duplicate` und `eventId`) protokollieren.
3. Lokale Warteschlange mit den serverseitig gespeicherten Buchungen vergleichen:
   - Anzahl lokal nach Sync: 0 offene (bzw. nur bewusst behaltene Konflikte),
   - Anzahl neuer Server-Buchungen: exakt die Zahl der Offline-Buchungen,
   - keine doppelte Buchung pro Operation-ID (Serverseitige Idempotenz),
   - keine fehlende Buchung (jede lokale Operation muss ein Receipt/einen
     Event haben),
   - abgelehnte Vorgänge: Anzahl, Code und Serverantwort dokumentieren; sie
     dürfen nicht als erfolgreich gewertet werden.
4. Bei Teilabweichungen: nicht manuell korrigieren, sondern den Fehler
   reproduzieren, Logs/Receipts sichern und den Fall dem Fehlerbericht
   zuordnen. Eine stille Korrektur (Löschen/Neubuchung) ist unzulässig.
5. Zweite Sync-Läufe beobachten: Bereits bestätigte Vorgänge dürfen nicht
   erneut gebucht werden; der Server antwortet dann mit Dublett/Receipt.

Erwartung in Phase 3: Alle zulässigen Offline-Buchungen sind genau einmal
vorhanden, es gibt keine doppelten Buchungen und keine stillen Verluste.
Abgelehnte Vorgänge sind nachvollziehbar markiert.

## 6. Phase 4 – Gerätewiderruf (separater Versuch, eigenes Gerät)

1. Ein separates, für diesen Versuch ausdrücklich freigegebenes Testgerät
   verwenden (nicht das Haupttestgerät).
2. Am Gerät Offline-Buchungen durchführen (mindestens mehrere, idealerweise
   über einen längeren Zeitraum).
3. Gerät während der Offline-Phase serverseitig widerrufen/sperren
   (`revoked`/`blocked`), Zeitpunkt und Befehl dokumentieren.
4. Internet wiederherstellen und die Synchronisierung beobachten.
5. Prüfen:
   - Der Server akzeptiert keine neuen Buchungen widerruferter Geräte
     (erwartet 401/403, kein Event, kein Receipt),
   - die bereits gespeicherten lokalen Vorgänge bleiben erhalten und sind als
     Konflikt zur Prüfung markiert (nicht still gelöscht),
   - es gibt keine falsche Erfolgsmeldung (Terminal zeigt Konflikte/Serverhinweis,
     Work endet nicht still als Erfolg),
   - nach Wiederherstellung der Freigabe (falls gewollt) kann eine neue
     Synchronisierung die Konflikte transparent abarbeiten; das Verhalten wird
     separat dokumentiert.
6. Falls der Widerruf nur vorübergehend ist: Wiederherstellung der Freigabe
   und erneuter Sync, um zu zeigen, dass die Buchungen anschließend korrekt
   verarbeitet werden (ohne doppelte Buchungen).

Erwartung in Phase 4: Keine stille Löschung, keine falsche Erfolgsmeldung,
alle betroffenen Vorgänge nachvollziehbar als Konflikt.

## 7. Auswertung und Abnahme

Die Auswertung verwendet ausschließlich tatsächlich erhobene Werte:

| Kennzahl | Wert |
|---|---|
| Geplante/Testzeitraum | 72 h (von … bis …) |
| Durchgeführter Zeitraum (tatsächlich) | … |
| Durchgeführte Offline-Buchungen | … |
| Synchronisierte Buchungen | … |
| Doppelte Buchungen (muss 0 sein) | … |
| Fehlende Buchungen (muss 0 sein) | … |
| Abgelehnte Buchungen | … |
| Nicht aufgelöste Konflikte | … |
| App-Neustarts / Geräte-Neustarts | … / … |
| Abweichungen/Störungen | … |

Abnahmekriterien für den Hardwaretest:

- 72 h (oder dokumentierter, kürzerer Freigabe-Zeitraum mit Begründung) ohne
  unerklärlichen Verlust,
- alle Offline-Buchungen nach Sync vorhanden und genau einmal,
- keine doppelten Buchungen,
- Gerätewiderruf: keine Akzeptanz, keine Löschung, Konflikte sichtbar,
- vollständiger Protokoll-/Receipt-Nachweis.

Solange diese Punkte nicht mit Daten erfüllt sind, bleibt der Test
„ausstehend“. Ein grüner CI-/Unit-Lauf ist kein Hardware-Nachweis.

## 8. Protokollvorlage

**Booking-Log** (je Vorgang eine Zeile):

| Zeit (UTC) | Zeit (lokal) | Mitarbeiter | Ausweis | Aktion | App-Ergebnis | Lokale Queue davor/nachher | Operation-ID (Debug-Dump) | Notiz |
|---|---|---|---|---|---|---|---|---|
| | | | | | | | | |

**Sync-Log** (je Versuch):

| Zeit (UTC) | Trigger (manuell/Reconnect/periodisch) | Anzahl Operationen | HTTP/Antwort | Receipts (eventIds) | Lokaler Stand danach | Fehler/Notiz |
|---|---|---|---|---|---|---|
| | | | | | | |

**Neustarts:**

| Art (App/Gerät) | Zeit (UTC) | Vorher: offen/Konflikte | Nachher: offen/Konflikte | Beobachtung |
|---|---|---|---|---|
| | | | | |

**Revoke-Versuch:**

| Zeit (UTC) | Schritt | Gerätestatustechnik | Lokale Vorgänge | Server-Ereignisse | Konflikte | Notiz |
|---|---|---|---|---|---|---|
| | | | | | | |

## 9. Diagnose und Sicherung

- Terminal-Statuszeile dokumentieren: „Server: online/offline“,
  „Sync: N wartend“ bzw. „N · M Konf.“, „Serverhinweis: …“.
- `adb logcat` über den gesamten Testzeitraum aufbewahren (Tag, Zeitstempel,
  Filter auf die Paket-ID), zusätzlich bei Sync-Versuchen und Fehlern.
- Debug-Build: lokale Datenbank auslesen (`run-as`) und die
  `pending_operations`-Tabelle (Operation-ID, Status, Receipt, Serverantwort,
  Zeitstempel) sichern. Produktion: kein Zugriff auf die DB; dann sind
  Operation-ID und Receipt nur über Server/Logs nachweisbar.
- Serverantworten/Receipts aus der isolierten Testumgebung exportieren und
  mit dem lokalen Stand vergleichen (Prüfsummen/Zahlen, keine Kopie
  produktiver Daten).
- Alle Dateien mit Zeitstempel und Test-ID ablegen; vor der Abnahme auf
  Vertraulichkeit prüfen (keine Mitarbeiterdaten aus Produktion).

## 10. Automatisierte Tests (Ersatz- bzw. Ergänzungsnachweis, kein Hardwaretest)

- `SyncBatchProcessorRegressionTest` (Unit): Receipt-Pflicht, Dedupe,
  unbekannte IDs, 202/204, Statuscode-Matrix, gemischte Batches, verlorene
  Antwort danach Dublett.
- `SyncOfflineIntegrationTest` (instrumentiert, echte Room/Queue/WorkManager/Fake-
  Transport-Kombination): online, offline, mehrere Buchungen, Reopen/Neustart,
  teilweiser Batch, dauerhafte Fehler, Gerätewiderruf 403, Abbruch nach Commit
  plus späteres Dublett, unbekannte Ergebniszeilen.
  Auf einem Emulator (Android 15/API 35, x86_64) sind alle 8 Fälle grün gelaufen
  (6,6 s); das ist eine Instrumentierung, kein Hardware- und kein 72-Stunden-
  Nachweis.
- Beide Tests ersetzen den 72-Stunden-Hardwaretest nicht; sie sind der
  automatische Nachweis für die Logik und die Komponentenzusammenarbeit.

## 11. Offener Punkt

Der 72-Stunden-Hardwaretest ist **ausstehend**. Ausgeführt werden kann er,
wenn (a) das Testgerät online und per ADB erreichbar/entsperrt ist, (b) die
isolierte Testumgebung mit Testperson/Testausweis bereitsteht und (c) der
volle Zeitraum freigegeben wird. Bis dahin dürfen keine Ergebnisse als
erfolgreich gemeldet werden.