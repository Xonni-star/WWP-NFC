# Docker-Integration und persistente Daten – reproduzierbarer Manual-Ablauf

**Status dieser Runde:** nicht ausgeführt/grün nicht gemeldet. Der Arbeitsplatz
hat den Docker CLI/Compose v2, aber keinen Zugriff auf den Daemon
(`permission denied`); ein Stack-Lauf wird hier daher nicht behauptet.
Statisch geprüft wurden `docker-compose.yml`, die Persistentes-Verzeichnisse
und die Backup-/Restore-Logik (`docker compose config` mit Test-Env valide,
ohne Container-Lauf). Dieses Dokument ist der reproduzierbare Manual-Ablauf
für eine Docker-fähige Maschine oder einen CI-Runner mit Docker.
Die Docker-Integration aus Commit `33c07b` (Override, Testskript, Flow,
CI-Job) ist umgesetzt, aber nicht grün nachgewiesen: Der CI-Lauf
`51799206898` hat den Docker-Compose-Integration-Job fehlgeschlagen
(Healthcheck, Exit 1); Gesamtlauf nicht grün; Reparatur/neuer Lauf offen.

## 1. Voraussetzungen und Isolation

- Docker Engine/Compose v2 verfügbar; keine Produktivdatenbank, keine
  Produktionsumgebung.
- Ausschließlich die isolierten Testumgebungen/Volumes verwenden (z. B.
  Projektverzeichnis `wwp-docker-test` mit eigenem `.env`).
- Testkonten und Testdaten synthetisch anlegen; keine echten Personendaten.
- Vor dem Start prüfen: `docker compose config`, freie Ports, volumen
  verfügbar, `DMS_STORAGE_DIR`/`WACHBUKH_STORAGE_DIR`/`BACKUP_DIR` auf persistente Pfade
  (`/data/dms`, `/data/wachbuch`, `/data/backups`) zeigen.
- Die Testinstanz darf nicht auf die Produktion zeigen (Health/Config
  kontrollieren).

## 2. Ablauf (vollständiger Neustart + Restore)

1. **Stack starten:** `docker compose up -d --build` (oder der vorhandene
   Compose-Befehl). Warte auf den Health-Check der Anwendung und PostgreSQL.
2. **PostgreSQL initialisieren:** Warten, bis `pg_isready` erfolgreich ist;
   Migrationen laufen beim App-Start (oder explizit ausführen, je nach
   Setup). Prüfen: Tabellen/Versionen vorhanden, keine offenen fehlerhaften
   Migrationen.
3. **Testkonten/testdaten:** Isolierte Admin-/Dispatcher-/Mitarbeiterkonten
   und ein Testobjekt/Testmitarbeiter anlegen (nur Testdatenbank).
4. **DMS-Dokument hochladen:** Ein kleines Testdokument (z. B. PDF) über die
   API oder die Oberfläche hochladen. Notiere Dokument-ID, Namen, Inhalt,
   Größe und SHA-256.
5. **Prüfsumme/Dateiinhalt prüfen:** Herunterladen oder über die API den
   gespeicherten Inhalt lesen und SHA-256 mit dem Upload-Wert vergleichen;
   Prüfung, dass die Dokumentmetadaten (Ordner, Mitarbeiter/Objekt, Status)
   übereinstimmen.
6. **Vollständiges Backup erstellen:** Über die Oberfläche/API ein Backup
   erstellen; Prüfung, dass die Backup-Datei existiert, die Prüfsumme
   stimmt und die referenzierten DMS-Dateien enthalten sind.
7. **Anwendung kontrolliert herunterfahren:** `docker compose stop` (oder
   der vorhandene Stop-Befehl), keine harte Löschung der Volumes.
8. **Container stoppen/neu starten:** `docker compose down` (ohne `-v`) und
   `docker compose up -d`; auf Health-Start warten.
9. **Persistenz prüfen:** Datenbank (Mitarbeiter, Schichten, Dokumentmetadata)
   und DMS-Dateien sind weiterhin vorhanden; Zugriff/Download des Testdokuments
   erfolgreich; Prüfsumme unverändert.
10. **Backup wiederherstellen:** Ein zweites Testbackup (nach einer bekannten
    Änderung) einspielen; Prüfung, dass der Stand zurückgerollt wird und die
    Dateiinhalte/Prüfsummen identisch sind. Sitzung/Neuanmeldung nach dem
    Restore wie vom Verhalten erwartet abwarten.
11. **Anwendung erneut starten:** Nach dem Restore Container/App neu starten
    und die Dokumente, Zuordnungen (Ordner/Mitarbeiter/Objekt) und Prüfsummen
    erneut kontrollieren.
12. **Testdaten vollständig aufräumen:** Testdokument/Versionen, Backup-Datei,
    Testkonten/Testdaten in der isolierten Datenbank löschen; Volumes/Container
    des Teststacks entfernen. Keine Restdaten in der Produktionsdatenbank.

## 3. Fehlerfälle

- **Fehlendes DB-Volume:** Stack starten; prüfen, dass die App klar
  fehlschlägt/warnt und keine Daten in den flüchtigen Container schreibt.
- **Fehlendes DMS-Speicherverzeichnis:** Start/Restore; prüfen, dass der
  Upload/Restore abgelehnt wird und keine halben Dateien entstehen.
- **Beschädigte Dokumentdatei:** Datei im Storage verändern; Upload/Download/
  Restore prüfen; Fehleranzeige und keine stillen Korrekturen.
- **Ungültige Prüfsumme:** Manipulierte Datei/Backup ablehnen; der
  Restore darf nicht über die fehlerhafte Datei hinweggehen.
- **Unvollständiges Backup:** Fehlende referenzierte Datei/Prüfsumme; Upload/
  Restore ablehnen (wie im Backup-Integrationstest erwartet).
- **Abbruch während Restore:** Prozess/Container während des Restore
  beenden; danach Start/Restore erneut; Prüfen, dass kein inkonsistenter
  Stand sichtbar wird und die Advisory-Lock/Schutzmechanismen greifen.
- **Container-Neustart nach abgebrochenem Restore:** Wie oben; Integrität
  und Wiederholbarkeit prüfen.
- **Wiederherstellung nach fehlgeschlagenem Datei-Rollback:** Rollback/
  Fallback prüfen; keine verlorenen guten Dateien, klare Fehlermeldung.
- **Mehrere gleichzeitige Restore-Anfragen:** Parallel zwei Restores
  starten; die Advisory-Lock-Absicherung muss seriell arbeiten, ein Restore
  gewinnt, der zweite wird klar abgelehnt/gewartet; kein Doppel-Restore
  mit inkonsistentem Ergebnis.
- **Advisory-Lock im praktischen Betrieb:** Zwei Instanzen/Prozesse mit
  derselben Datenbank/Backup-Verzeichnis; prüfen, dass der Lock die
  konkurrierenden Restore-/Backup-Operationen serialisiert.

## 4. Persistenz-Prüfung

- Wichtige Daten dürfen nicht ausschließlich im flüchtigen Container-
  Dateisystem liegen. Prüfe die persistenten Speicherorte gegen die
  Compose-Konfiguration: Datenbank-Volume, DMS-Speicher, Backup-Verzeichnis.
- Nach `docker compose down` (ohne `-v`) und neuem Start müssen Datenbank
  und DMS-Dateien erhalten bleiben; `down -v` ist als bewusster
  Testdaten-Verlust zu kennzeichnen und nicht im Normalablauf.
- Prüfe, dass Backups auf einem persistenten/getrennten Ziel liegen und
  nicht nur im Container-Volume des Anwendungscontainers.

## 5. Bewertung / Nachweis

- **Ausgeführt in dieser Runde:** nein. Docker CLI/Compose v2 ist vorhanden,
  der Daemon ist ohne Rechte nicht nutzbar (`permission denied`); ein
  Stack-Lauf wurde nicht behauptet. Der neue Test aus `33c07b`
  (`scripts/docker-integration-test.sh`, `tests/docker/docker-flow.cjs`,
  `docker-compose.docker-test.yml`) ist implementiert, aber nicht grün
  nachgewiesen; der CI-Lauf `51799206898` hat den Docker-Job fehlgeschlagen
  (Healthcheck, Exit 1), Gesamtlauf nicht grün; Reparatur/neuer Lauf offen.
- **Statisch geprüft:** Compose-Konfiguration
  (`docker compose config` mit Test-Env valide, ohne Container-Lauf),
  Persistentes-Verzeichnisse, Backup-/Restore-Logik und die vorhandenen
  Backup-/Restore-Unit-Tests (30/30); lokaler Gesamtlauf `npm test`
  331/329/0/2 (die frühen 8 Backup-Fehler traten nicht mehr auf).
- **Nächster Schritt:** Diesen Ablauf auf einer Docker-fähigen Maschine oder
  in einem CI-Job mit Docker ausführen; Ergebnis (Bestanden/Fehlgeschlagen/
  Übersprungen mit Grund) hier aktualisieren. Ein grüner Container-Build ist
  kein Nachweis dauerhafter Persistenz; erst der Neustart/Restore-Test ist
  der Nachweis.