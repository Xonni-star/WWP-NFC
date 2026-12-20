---
title: "Wachtwerk Pro – Bedienungsanleitung"
subtitle: "Dienstplanung und NFC-Zeiterfassung für Sicherheitsdienste"
author: "ALFA Security Soft"
date: "20. Dezember 2026"
version: "2.3.0 (Web) / 1.2.0 (Android-Terminal)"
lang: de
---

<div class="title-page">
  <div class="title-brand">
    <div class="title-logo">W</div>
    <div>
      <div class="title-product">Wachtwerk <span>Pro</span></div>
      <div class="title-sub">Dienstplanung und NFC-Zeiterfassung für Sicherheitsdienste</div>
    </div>
  </div>
  <div class="title-rule"></div>
  <h1 class="title-head">Bedienungsanleitung</h1>
  <p class="title-meta">
    Vollständige Anleitung für die Webverwaltung und das Android-Terminal<br>
    Stand: 20. Dezember 2026<br>
    Version 2.3.0 (Web) / 1.2.0 (Android-Terminal)
  </p>
  <div class="title-company">
    <b>ALFA Security Soft</b><br>
    Pionierstraße 185 · 13589 Berlin<br>
    Tel. 0176 24957905 · info@alfasecuritysoft.de
  </div>
  <div class="title-foot">
    Ausgabe für Kunden und Anwender · Testdaten, keine echten Personaldaten
  </div>
</div>

<div class="page-break"></div>

# Dokumentenkontrolle

| Merkmal | Angabe |
|---|---|
| Dokumenttitel | Wachtwerk Pro – Bedienungsanleitung |
| Produkt | Wachtwerk Pro (Webverwaltung) und Wachtwerk Zeiterfassung (Android-Terminal) |
| Version | 2.3.0 (Web) / 1.2.0 (Android-Terminal) |
| Stand | 20. Dezember 2026 |
| Hersteller | ALFA Security Soft, Pionierstraße 185, 13589 Berlin |
| Kontakt | info@alfasecuritysoft.de · Tel. 0176 24957905 |
| Zielgruppe | Disposition, Objektleitung, Administration, Mitarbeiter, IT-Betrieb |
| Sprache | Deutsch |
| Dateinamen | `Wachtwerk-Pro-Bedienungsanleitung.pdf`/`.md` (offiziell);
`WWP-NFC-Bedienungsanleitung.pdf`/`.md` (vom Auftrag vorgegebene Aliase) |

<div class="hint">
<b>Hinweis zu den Dateinamen:</b> Die offiziellen Dateien heißen
<b>Wachtwerk-Pro-Bedienungsanleitung</b>. Die Namen mit `WWP-NFC-…` sind nur
die vom Auftrag vorgegebenen Aliase und enthalten denselben Inhalt. Dokumentiert
wird tatsächlich die Software <b>Wachtwerk Pro</b> mit dem Android-Terminal
<b>Wachtwerk Zeiterfassung</b>. Die Abkürzung WWP-NFC bezeichnet nicht den
Produktnamen, sondern nur den ursprünglichen Auftragstitel.
</div>

<div class="warning">
<b>Wichtig:</b> Diese Anleitung beschreibt ausschließlich Funktionen, die in der
genannten Version tatsächlich vorhanden sind. Es werden keine erfundenen Menüpunkte,
Schaltflächen oder Abläufe dargestellt. Nicht implementierte Fähigkeiten – etwa
SSO/OIDC, Mandantenfähigkeit, Lohnabrechnung oder eine automatische
Qualifikationsprüfung – werden ausdrücklich als nicht vorhanden benannt.
</div>

<div class="tip">
<b>Für die Prüfung:</b> Alle Screenshots stammen aus der laufenden Testinstanz mit
synthetischen Demo-Daten. Es wurden keine echten Personaldaten, Zugangsdaten oder
Geheimnisse verwendet. Die Testdaten sind als solche erkennbar und werden vor dem
Produktivbetrieb durch echte Stammdaten ersetzt.
</div>

## Aufbau dieses Dokuments

Die Anleitung ist in 13 Kapitel und zwei Anhänge gegliedert. Kapitel 1 bis 3
führen Einsteiger ein, Kapitel 4 bis 9 erklären die Arbeitsoberflächen und
Funktionen, Kapitel 10 bis 13 behandeln Fehler, Sicherheit, FAQ und Support.
Die Anhänge enthalten den Abschlussbericht und einen Screenshot-Index.

Jeder wichtige Ablauf folgt möglichst demselben Muster:

- **Ziel:** Was soll erreicht werden?
- **Voraussetzungen:** Was muss vorher erfüllt sein?
- **Schritt 1, 2, 3 …:** Was wird geklickt oder eingegeben?
- **Ergebnis:** Woran erkennt der Anwender den Erfolg?
- **Hinweis:** Welche Besonderheiten sind zu beachten?

<div class="page-break"></div>

# Inhaltsverzeichnis

[TOC]

<div class="page-break"></div>

# 1 Einführung

## 1.1 Was ist Wachtwerk Pro?

Wachtwerk Pro ist eine Software für Sicherheitsdienste, die zwei Aufgaben
vernetzt: die **Dienstplanung** und die **NFC-Zeiterfassung**. Die
Webverwaltung dient der Disposition, der Objektleitung und der Administration.
Das Android-Terminal wird an einem Einsatzort betrieben und erfasst über einen
NFC-Ausweis die Anwesenheit von Mitarbeitenden.

Die Kombination ist gedacht für den Alltag eines Sicherheitsdienstes: Ein
Disponent plant Schichten je Objekt, eine Objektleitung prüft die Besetzung,
und am Terminal wird gebucht, wenn ein Mitarbeiter mit seinem Ausweis
ankommt oder geht. Der Server bleibt bei jeder Buchung maßgeblich; das
Terminal kann keine Buchungsart oder keinen Zustand einfach erfinden.

Wachtwerk Pro ist keine Lohnabrechnung und kein Voll-ERP. Es ersetzt keine
Personalverwaltung im Sinne einer Gehaltsabrechnung, sondern liefert
Planstunden, Besetzungsstände und serverseitig bestätigte Zeiterfassungsevents.
Die weiteren Abläufe – Lohn, Abrechnung, Tarifrecht – bleiben Aufgabe der
betreuenden Fachbereiche und externer Systeme.

<div class="hint">
<b>Abgrenzung:</b> Die Anleitung beschreibt Wachtwerk Pro in Version 2.3.0
(Web) und 1.2.0 (Android-Terminal). Ältere Versionen können andere Menübezeichnungen
oder fehlende Funktionen haben. Prüfen Sie die Version in der Anwendung bzw. im
Release-Notizsystem, bevor Sie Inhalte aus einer älteren Anleitung übernehmen.
</div>

## 1.2 Wofür wird die Software verwendet?

Wachtwerk Pro wird für typische Abläufe im Sicherheitsdienst eingesetzt:

- **Monatsplanung:** Mitarbeitende und Schichtmodelle je Objekt planen,
  Besetzungen prüfen und Lücken sichtbar machen.
- **Stammdaten:** Kunden, Objekte, Adressen, Objektleitungen, erforderliche
  Qualifikationen und feste Dienste (Frühdienst, Spätdienst, Nacht) pflegen.
- **Abwesenheiten:** Urlaub, Krankmeldungen, Wunschfrei und Sonstiges erfassen
  und Anträge freigeben oder ablehnen.
- **Zeiterfassung:** Am Terminal kommen/gehen/pause buchen, den Servereingang
  prüfen und Nachschreibungen nachtragen.
- **Geräte und Ausweise:** Terminals registrieren, freischalten, zuordnen,
  sperren und NFC-Ausweise Mitarbeitenden zuweisen.
- **Auswertung:** Planstunden, Besetzung, Schichten je Objekt und Monat
  anzeigen sowie CSV-Exporte erzeugen.
- **Dokumentation:** PDF-Matrizen und Stundenzettel für die Praxis verwenden.
  Die genaue Verfügbarkeit je Rolle und Funktion wird in den Kapiteln beschrieben.

Die Software unterstützt **keine** Mandanten, kein SSO/OIDC und keine
Lohnabrechnung. Es gibt ein Unternehmen pro Installation. Wenn mehrere
Unternehmen in einer Instanz geführt werden sollen, ist das kein vorhandener
Funktionsumfang.

<div class="warning">
<b>Keine Lohn- oder Abrechnungs Funktion:</b> Wachtwerk Pro berechnet keine
Löhne, keine Mehrstundensätze und keine Steuerbeträge. Die gezeigten
Monatsstunden sind Plan- bzw. Kontowerte, keine Abrechnungsgrundlage nach
§ 162 EStG oder einem Tarifvertrag. Der Betreiber muss Abrechnung und
Dokumente eigenständig verknüpfen.
</div>

## 1.3 Für welche Anwendergruppen ist die Software gedacht?

| Anwendergruppe | Typische Aufgaben | Welcher Zugang |
|---|---|---|
| Geschäftsführung | Gesamtübersicht, Freigaben, Benutzer, Einstellungen, Berichte | Rolle `management` |
| Administrator | Technische Verwaltung, Benutzer, Geräte, Einstellungen | Rolle `admin` |
| Disposition / Verwaltung | Planung, Mitarbeiter, Objekte, Nachbuchung | Rolle `dispatcher` |
| Objektleitung | Planung und Besetzung der zugewiesenen Objekte | Rolle `site_lead` |
| Mitarbeiter | Eigenes Profil, eigener Dienstplan, eigene Zeiterfassung | Rolle `employee` |
| IT-/Betriebspersonal | Server, Backups, Updates, Terminalbetrieb | Abhängig von Rolle und Betreiber |

Die Rollen werden serverseitig durchgesetzt. Die Oberfläche blendet nicht
zugelassene Aktionen nur aus, sie prüft auch beim Absenden die Berechtigung.
Ein Mitarbeiterkonto kann kein Gerät freischalten und keinen Ausweis
verwalten. Eine Objektleitung sieht nur ihre zugewiesenen Objekte, sofern
keine befristete Vertretung besteht.

## 1.4 Überblick über den Funktionsumfang

| Bereich | Funktionen | Kapitel |
|---|---|---|
| Anmeldung | E-Mail/Passwort, Pflicht-TOTP, TOTP-Einrichtung, Sitzung | 3 |
| Web-UI | Überblick, Dienstplanung, Personal, Kunden/Objekte, Benutzer, Abwesenheiten, Zeiterfassung, Berichte, Einstellungen | 4 bis 9 |
| Dienstplanung | Monatsmatrix, Schichtmodelle, Stammdienste, einzelne Schichten, Konfliktprüfung, PDF/CSV | 4, 5, 10 |
| Personal | Mitarbeiterstammdaten, Qualifikationen, Objektzuweisungen, NFC-Ausweis | 4, 5, 7 |
| Kunden/Objekte | Kunden, Objekte, Adressen, Schichtmodelle, Anforderungen | 4, 7 |
| Benutzer/Rollen | Konten, Rollen, Objektbereiche, Vertretungen | 7 |
| Abwesenheiten | Urlaub, Krank, Wunschfrei, Sonstiges, Anträge, Monatskalender | 4, 7, 10 |
| Zeiterfassung | Geräte, NFC-Tags, Buchungsereignisse, Korrekturen, Zeitkonten | 5, 6, 8, 9 |
| Android-Terminal | Geräteregistrierung, NFC-Scan, Kommen/Gehen/Pause, Offline-Queue | 2, 5, 6, 8 |
| Berichte | Monatsauswertung, Besetzung je Objekt, CSV/PDF | 4, 8, 9 |
| Einstellungen | Unternehmensdaten, Domain, SMTP, Testmail | 9 |
| Sicherheit | Sitzungen, CSRF, Rate-Limits, scrypt, TOTP, Gerätesignatur, Attestation | 11 |
| Betrieb | Docker/Node/PostgreSQL, Backups, Updates, Logs | 2, 8, 13 |

<div class="tip">
<b>Wichtig für die Erwartung:</b> Die Webverwaltung zeigt bei der
Zeiterfassung vor allem die **Ergebnisse** der Terminalbuchungen. Kommen,
Gehen und Pause werden normalerweise am Terminal gemacht, nicht in der
Weboberfläche. In der Weboberfläche lassen sich Nachschreibungen, Korrekturen
und Zeitkonten pflegen.
</div>

## 1.5 Webverwaltung und Android-Terminal

Die Installation besteht aus zwei Teilen:

1. **Webverwaltung:** Eine Webanwendung im Browser. Sie läuft auf einem
   Server und ist für mehrere Nutzer gleichzeitig gedacht. Sie wird über
   HTTPS erreichbar; der erste Zugang kann über einen SSH-Tunnel erfolgen.
2. **Android-Terminal:** Eine Android-App für ein festes Einsatzgerät. Sie
   regelt sich selbst beim ersten Start, erzeugt eine Geräteidentität und
   registriert sich beim Server. Nach der Freigabe durch die Verwaltung kann
   das Terminal NFC-Ausweise lesen und buchen.

Das Terminal ist **kein** normales Handy für Mitarbeitende. Es wird als
Kiosk/Terminal betrieben, idealerweise mit Lock-Task oder Device-Owner, falls
die Betriebsablaufes das verlangen. Die genaue Einrichtung von Kiosk/Lock-Task
ist geräte- und Herstellerabhängig und nicht Teil der Software selbst.

<div class="hint">
<b>Zwei Ebenen:</b> Die Webverwaltung ist die Verwaltungsoberfläche. Das
Android-Terminal ist die Erfassungseinheit. Änderungen am Gerät (Freigabe,
Sperre, Objekt) wirken in der Webverwaltung; Buchungen am Terminal erscheinen
danach in der Zeiterfassung.
</div>

## 1.6 Version, Testdaten und Datenschutz

Die dokumentierte Version ist **2.3.0 (Web)** und **1.2.0 (Android-Terminal)**.
Die App zeigt die Version im Gesundheits-Endpunkt `/api/health`; die
bewusste Produktprüfung kann diese Information nutzen.

Für diese Anleitung wurde eine separate Testinstanz mit synthetischen Daten
verwendet. Die Namen, Telefonnummern und E-Mail-Adressen sind
Beispiel-Daten (Domain `example`/`nordwacht.example`) und keine echten
Personen. Vor dem Produktivbetrieb sind alle Testkonten zu entfernen und
eigene, starke Zugangsdaten zu setzen.

<div class="warning">
<b>Datenschutz:</b> Personaldaten sind besonders sensibel. Wachtwerk Pro
speichert Namens-, Kontakt-, Plan- und Zeiterfassungsdaten. Gesundheitsdaten
werden bewusst nicht erfasst: Eine Krankmeldung wird nur als Art und Zeitraum
gespeichert, ohne Diagnose oder medizinische Details. Der Betreiber ist für
Löschkonzept, Zugriffsrechte und Auftragsverarbeitungen verantwortlich.
</div>

<div class="page-break"></div>

# 2 Systemvoraussetzungen und Installation

## 2.1 Überblick über die Komponenten

Wachtwerk Pro besteht aus:

- **Web-Client:** HTML/JavaScript im Browser, keine separate Desktop-Installation.
- **Server:** Node.js mit Express, PostgreSQL als Datenbank.
- **Optional TLS-Reverse-Proxy:** Caddy oder nginx für HTTPS und Unterpfad.
- **Android-Terminal:** Android-App mit NFC-Reader Mode, Keystore und Offline-Datenbank.
- **Optional SMTP:** E-Mail-Versand für Testmails und Benachrichtigungen, konfiguriert in der App.

Die genaue Minimal- und Empfehlungskonfiguration hängt vom Betrieb ab. Die
folgenden Werte sind bewährte Startwerte für einen kleinen bis mittleren
Sicherheitsdienst; sie ersetzen keine lastgerechte Planung.

## 2.2 Anforderungen an den Server

| Komponente | Minimum | Empfohlen | Hinweis |
|---|---|---|---|
| CPU | 2 vCPU | 2–4 vCPU | Planung, Exporte, Sync |
| RAM | 2 GB | 4 GB | PostgreSQL + Node |
| Speicher | 20 GB | 40 GB+ | Datenbank, Backups, Logs |
| Docker | Docker Engine 24+, Compose v2 | aktuelle Version | Alternative: Node/PostgreSQL direkt |
| Node.js | 22 (soweit unterstützt) | aktuelle LTS | siehe `package.json` |
| PostgreSQL | 16 | 16 | keine externe Managed-Provider-Vorgabe |
| Netzwerk | HTTPS 443, HTTP 80 für Redirect | statisches LAN/VPN | DB nicht aus dem Internet erreichbar |
| SMTP | Zugang für Testmail | Provider mit STARTTLS | erst in der App eintragen |

Der Server sollte in der EU betrieben werden, wenn die Datenverarbeitung
DSGVO-konform bleiben soll. Die Datenbank gehört nicht in das öffentliche
Netz. Firewall-Regeln sollten SSH (22), HTTP (80) und HTTPS (443) öffnen und
alle anderen Ports einschränken.

<div class="hint">
<b>Unterpfad:</b> Die Produktion kann unter `https://alfasecuritysoft.com/apleona`
betrieben werden. Der Server und der Proxy müssen den Unterpfad korrekt
weiterreichen; eine feste Basis-URL wird in den Einstellungen gespeichert.
</div>

## 2.3 Unterstützte Geräte und Browser

| Plattform | Unterstützung | Hinweis |
|---|---|---|
| Desktop-Browser | aktuelle Chrome, Edge, Firefox, Safari | WebGL/ES6 notwendig; keine Sonderausstattung |
| Tablet | Browser, responsive Layout | Quer- und Hochformat; Tablets mit NFC sind nicht die Terminal-Plattform |
| Smartphone | Browser, responsive Layout | Navigation als Hamburger-Menü |
| Android-Terminal | Android 8+ bzw. je nach APK-Minimum (siehe `build.gradle`) | NFC-Hardware und aktiviertes NFC erforderlich |
| iOS-Terminal | nicht vorhanden | Die Zeiterfassung ist Android-spezifisch |

Der Browser muss moderne JavaScript-Features und `fetch` unterstützen.
Veraltete Browser können Layout oder Funktionalität beeinträchtigen. Für die
Erstellung von PDFs im Browser genügt der integrierte Druckdialog; eine
separate PDF-Bibliothek ist für die Webverwaltung nicht nötig.

Das Android-Terminal wird als APK ausgeliefert. Die Installation erfolgt
typischerweise per ADB, Side-Loading oder über das von der Firma bereitgestellte
Update-Verfahren. Eine Play-Store-Veröffentlichung ist keine Zusatzannahme
dieser Anleitung. Die App benötigt Berechtigungen für NFC, ggf. Vorrichtungs-
führung/Device Admin für Kiosk und ggf. Benachrichtigungen; genaue Anforderungen
stehen in der Manifest-/Installationsanleitung der ausgelieferten Version.

<div class="warning">
<b>NFC ist keine Softwareoption:</b> Ein Android-Gerät ohne NFC-Hardware kann
keine Ausweise lesen. Auch ein aktiviertes NFC-Modul muss zugelassen sein.
Der Terminal-Screen zeigt einen fertigungsbezogenen Hinweis, wenn die
Voraussetzungen nicht erfüllt sind.
</div>

## 2.4 Installation mit Docker Compose (Test und Produktion)

Die Anwendung wird mit Docker Compose betrieben. Die Vorlagen liegen im
Projekt: `docker-compose.yml` (Basis/Test) und `docker-compose.prod.yml`
(Produktions-Overrides). Die Variablen werden aus `.env` gelesen.

### 2.4.1 Testumgebung auf einem eigenen Server

1. Voraussetzungen prüfen: Docker, Compose, freier Port (z. B. 8099), PostgreSQL
   im Container, Mailpit im Testprofil.
2. Repository clonen und in das Projektwechseln.
3. `.env` aus der Vorlage erstellen und Platzhalter ersetzen. Pflicht sind
   `POSTGRES_PASSWORD`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` (mind. 16 Zeichen),
   `SETTINGS_SECRET` (mind. 32 Zeichen), `TEST_DATA_PASSWORD` (mind. 16 Zeichen)
   und `APP_PORT`.
4. Testdaten aktivieren, falls eine Testdatenbank gewünscht ist:
   `SEED_TEST_DATA=true`.
5. Starten:
   ```sh
   docker compose --profile test up -d --build
   ```
6. Prüfen:
   ```sh
   curl -fsS http://127.0.0.1:8099/api/health
   ```
   Die Antwort sollte `ok: true` enthalten. Das Mailpit-Postfach liegt unter
   `http://127.0.0.1:8025`.

<div class="hint">
<b>Testdaten:</b> `SEED_TEST_DATA=true` legt synthetische Mitarbeiter, Kunden,
Objekte, Schichten und Konten an. Das ist für Demonstrationen und Tests
geeignet, nicht für den Produktivbetrieb. Nach dem ersten Start mit Testdaten
sollen die Testkonten ersetzt oder gelöscht werden.
</div>

### 2.4.2 Produktion

1. Server vorbereiten: Docker/Compose, DNS-A-Record, Firewall, TLS-Ziel.
2. `.env` aus `.env.production.example` erstellen. Setzen:
   - `ADMIN_EMAIL`, `ADMIN_PASSWORD` (mind. 16 Zeichen),
   - `POSTGRES_PASSWORD` (mind. 20 Zeichen), `SETTINGS_SECRET` (mind. 32 Zeichen),
   - `SEED_TEST_DATA=false`, `COOKIE_SECURE=true`.
3. Starten:
   ```sh
   docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile public up -d --build
   ```
4. Gesundheit prüfen:
   ```sh
   curl -fsS http://127.0.0.1:8095/api/health
   ```
5. Ersten Login über SSH-Tunnel, solange noch keine Domain eingetragen ist:
   ```sh
   ssh -L 8095:127.0.0.1:8095 benutzer@server
   ```
   Danach `http://127.0.0.1:8095` öffnen und TOTP einrichten.
6. In der App **Einstellungen → Domain & E-Mail-Versand** die öffentliche
   Adresse und den SMTP-Zugang eintragen. Danach Testmail senden.
7. Produktionscheck `./scripts/prod-check.sh` ausführen und DNS/TLS prüfen.

<div class="warning">
<b>Keine Testdaten in Produktion:</b> `SEED_TEST_DATA` muss `false` sein. Testkonten
und Demo-Stammdaten dürfen nicht in einer produktiven Datenbank verbleiben.
Der Produktionscheck prüft diese Einstellung.
</div>

### 2.4.3 Betrieb ohne Docker

Alternativ kann Node.js und PostgreSQL direkt betrieben werden. Die Umgebungs-
variable `DATABASE_URL` muss auf eine erreichbare PostgreSQL-16-Datenbank zeigen.
Der Server startet mit `node server/index.js` und wendet die Migrationen an.
Für Produktionszwecke sind systemd-, Container- oder Prozessmanager-Lösungen
sowie ein Reverse-Proxy mit TLS vorzusehen. Diese Anleitung beschreibt den
Docker-Standard; eine Direktinstallation ist möglich, aber nicht der
dokumentierte Standard.

## 2.5 Erster Programmstart und Admin-Login

Nach dem Start ist der Server über die konfigurierte URL erreichbar. Der
erste Login erfolgt mit dem administrativen Konto aus `.env`:

1. Öffnen Sie die Startseite. Es erscheint das Anmeldeformular mit
   **E-Mail** und **Passwort**.
2. E-Mail und Passwort eingeben und **Anmelden** wählen.
3. Ist TOTP noch nicht aktiviert, wechselt die Anwendung zur
   **TOTP-Einrichtung**. Ein QR-Code und ein otpauth-Link werden angezeigt.
4. Die Authenticator-App scannen bzw. den Secret manuell eingeben.
5. den 6-stelligen Code eingeben und **Aktivieren**.
6. Danach sind bei jeder Anmeldung E-Mail, Passwort und aktueller TOTP-Code
   erforderlich.

Der TOTP-Code ist zeitbasiert (30-Sekunden-Raster) und wird serverseitig
geprüft. Ein bereits verwendeter Code wird als Replay abgelehnt. Bei fünf
ungültigen Codes wird das TOTP für 15 Minuten gesperrt.

<div class="hint">
<b>Keine Wiederherstellungscode-Liste:</b> Für diese Version ist keine
separate Wiederherstellungscode-Liste dokumentiert. Verlieren Sie den
Authenticator, muss der Administrator das Konto über die Datenbank bzw. die
betriebliche Notfallprozedur neu einrichten. Informieren Sie sich vorher mit
Ihr IT-Betrieb, welche Notfallprozedur gilt.
</div>

## 2.6 Erforderliche Berechtigungen und erste Rollen

Der Administrator kann nach dem ersten Login Benutzer anlegen und Rollen
zuweisen. Die initiale Rolle ist `admin`. Weitere Rollen werden in Kapitel 7
beschrieben. Ein Mitarbeiterkonto muss an ein Mitarbeiterprofil geknüpft sein,
damit Urlaubsanträge und die persönliche Zeiterfassung zugeordnet werden können.

Für die NFC-Terminallösung sind zusätzlich zwei Ebenen nötig:

- **Verwaltung:** Ein Benutzer mit `management` oder `admin` darf Geräte
  freischalten, Objekte zuweisen, sperren und widerrufen.
- **Terminal:** Das Gerät benötigt eine eigene Geräteidentität und einen
  Freigabestatus. Eine normale Mitarbeiteranmeldung am Terminal ist nicht
  vorgesehen; die Identifikation erfolgt über den NFC-Ausweis.

## 2.7 NFC-Terminal vorbereiten

### 2.7.1 App auf dem Gerät

1. Die Android-APK für die Zielversion bereitstellen (z. B. per ADB oder
   freigegebener Datei).
2. Auf dem Terminal die App installieren und starten.
3. Beim ersten Start erscheint die Einrichtungsansicht **Gerät registrieren**.
4. Die HTTPS-URL des Servers eintragen, z. B.
   `https://dienstplan.deine-firma.de` (ohne `/apleona`, sofern die App
   gegen den Basis-URL läuft; der Unterpfad muss zur Installation passen).
5. Auf **Sicher registrieren** tippen. Die App erzeugt eine Geräte-UUID und
   einen Schlüssel im Android Keystore; der private Schlüssel verlässt das
   Gerät nicht.
6. Der Server antwortet mit einem Registrierungsstatus **pending**. Das
   Gerät ist noch nicht freigegeben und kann noch nicht buchen.

### 2.7.2 Freigabe in der Webverwaltung

1. Webverwaltung anmelden und zu **Zeiterfassung → Geräte** wechseln.
2. Das Gerät mit Status **pending** finden.
3. **Freigeben & Objekt** wählen und das feste Objekt auswählen.
4. Danach **Aktivieren** wählen, damit der Betrieb beginnt.
5. Kontrolle: Status **active**, Objekt zugewiesen, letzte Aktivität sichtbar.

Die Zustandsübergänge sind begrenzt: `pending → approved → active` bzw.
`pending → blocked/revoked`. Ein freigegebenes Gerät kann gesperrt werden;
ein Widerruf ist endgültig. Details in Kapitel 5.

### 2.7.3 Kiosk und Display

Für einen Einsatzort wird das Terminal möglichst als Kiosk betrieben. Die App
unterstützt Lock-Task/Device-Owner, sofern die Geräteprovisionierung das
ermöglicht. Der Bildschirm ist im Hochformat optimiert; Kommen/Gehen/Pause
und die NFC-Fläche bleiben bedienbar. Eine genaue Geräteprovisionierung ist
herstellerspezifisch und nicht Teil der Anwendung.

<div class="hint">
<b>Testausweis:</b> Verwenden Sie für Tests einen NFC-Tag oder ein gestrecktes
NFC-Kartechen. Ein UID-basierter Standardtag reicht für die Funktion; er ist
aber nicht kryptografisch geschützt. Sichere Tags erfordern zusätzlich
Challenge/Proof und eine reale Hardwareabnahme.
</div>

## 2.8 NFC-Voraussetzungen

- Android-Gerät mit funktionierendem NFC-Modul und aktiviertem NFC.
- Ausweis/Tag mit lesbarer UID; für sichere Tags zusätzlich Challenge/Proof.
- Freigegebenes und aktives Terminal mit zugewiesenem Objekt.
- Mitarbeiter mit passender Schichtzuweisung zum Zeitpunkt der Buchung.
- Konto der Verwaltung mit Rechten zur Geräteverwaltung.
- Stabiler Netzwerkverbindung für synchronisierte Buchungen; offline
  möglich, dann mit Warteschlange (Kapitel 8).

## 2.9 Akustische Pausen-Erinnerung im Terminal

### Ziel

Der Anwender soll auch dann hinweisen, wenn ein Mitarbeiter nach einer Pause
nicht zurückgemeldet hat und die Pause länger als 30 Minuten läuft. Die
Erinnerung soll akustisch und im Statusbildschirm erfolgen.

### Voraussetzungen

- Terminal 1.2.1 oder neuer (versionCode 4 oder 5) mit aktivem Gerät und
  zugewiesenem Objekt.
- Server mit `server/time-tracking/break-reminder.js` und der
  `/terminal/status`-Antwort.
- Die Pause wurde am Terminal mit **Pause beginnen** begonnen; der Server
  führt den offenen Zustand.

### Funktionsweise

1. Der Server ermittelt für das Objekt den letzten Zustand je Mitarbeiter aus
   `time_tracking_events` (servergestempelt).
2. Ist der letzte Zustand `on_break` und die Pause mindestens 30 Minuten alt
   und weniger als 8 Stunden, liefert `/terminal/status`
   `breakReminder.overdue = true` und `minutes`.
3. Das Terminal zeigt in der Statuszeile:
   **„Pause seit X Minuten nicht beendet – bitte Pause beenden!“** und spielt
   zwei Alarmtöne (`STREAM_ALARM`, je 700 ms, Abstand 900 ms).
4. Solange die Pause überfällig ist, wiederholt das Terminal das Signal
   höchstens einmal pro Minute.
5. Nach 8 Stunden gilt die Pause als „vergessen“ (`stale`): Es wird nicht
   endlos gemahnt, sondern die Verwaltung soll informieren/korrigieren.
6. Beendet der Mitarbeiter die Pause (**Pause beenden**) oder korrigiert die
   Verwaltung, ist der offene Zustand weg; der nächste Statusabruf schaltet
   die Erinnerung ab.

| Situation | Serverantwort | Terminal |
|---|---|---|
| Pause unter 30 Minuten | `overdue: false` | keine Warnung |
| 30 bis unter 8 Stunden | `overdue: true`, `minutes` | Text + zwei Töne alle 60 s |
| 8 Stunden oder länger | `stale: true` | Text „bitte Verwaltung informieren“, kein endloses Alarmen |

### Hinweise

- Maßgeblich ist die Serverzeit; die Handy-Uhr entscheidet nicht über die
  Pausendauer.
- Der Hinweis ist objektbezogen. Bei mehreren offenen Pausen im Objekt wird
  die älteste Pause gemeldet; der Mitarbeiter wird nicht automatisch namentlich
  genannt.
- Die Abfrage läuft im Vordergrund im 60-Sekunden-Takt. Im Kiosk/Betrieb ist
  das Terminal im Vordergrund. Bei Serverausfall bleibt der zuletzt gemeldete
  Zustand erhalten; die Erinnerung kann daher kurzzeitig weiterlaufen.
- Der Ton ist ein Alarmton (`STREAM_ALARM`). Bei stummem Gerät bleibt der
  Statushinweis sichtbar.

<div class="page-break"></div>

# 3 Erster Start und Anmeldung

## 3.1 Starten der Anwendung

Die Webverwaltung wird über den Browser geöffnet. Es gibt keine lokale
Desktop-Installation; der Server bereitstellt die Seite. Nach dem Start erscheint
die Anmeldeseite mit dem Wachtwerk-Logo, dem Produktnamen und dem Formular
**Anmelden**.

Die Android-App wird separat gestartet. Nach dem Systemstart erscheint ein
Startbildschirm mit dem W-Logo und dem Wortmarke; anschließend wechselt die
App in den Terminal- oder Einrichtungsbildschirm. Die genaue Dauer hängt von
Serverantwort und Gerät ab; es wird kein künstliches Warten erzeugt.

<div class="hint">
<b>Erster Zugang:</b> Solange noch keine öffentliche Domain eingetragen ist,
kann der erste Web-Login über einen SSH-Tunnel erfolgen. Nach dem Tragen der
Domain in den Einstellungen ist die öffentliche HTTPS-Adresse nutzbar.
</div>

## 3.2 Anmeldung

### Ziel

Sie möchten eine benutzerspezifische Sitzung in der Wachtwerk-Pro-Webverwaltung
öffnen.

### Voraussetzungen

- Aktives Benutzerkonto mit gültiger E-Mail-Adresse.
- Passwort.
- Bei bereits eingerichtetem Konto: Authenticator-App mit dem TOTP-Secret.
- Für den ersten Login: Möglichkeit zur TOTP-Einrichtung.

### Schritte

1. Öffnen Sie die Anmeldeseite.
2. Geben Sie Ihre **E-Mail-Adresse** ein. Groß-/Kleinschreibung wird für die
   Zuordnung ignoriert.
3. Geben Sie Ihr **Passwort** ein.
4. Wählen Sie **Anmelden**.
5. Ist die TOTP-Einrichtung noch offen, wird der Bildschirm **TOTP einrichten**
   angezeigt. Scannen Sie den QR-Code mit Ihrer Authenticator-App oder geben
   Sie den Secret manuell ein.
6. Geben Sie den angezeigten 6-stelligen Code ein und wählen Sie **Aktivieren**.
7. Bei bereits aktivem TOTP geben Sie nach dem ersten Schritt den aktuellen
   Code ein und wählen Sie **Bestätigen**.
8. Warten Sie, bis die Übersicht **Überblick** geladen ist.

### Ergebnis

Die Anmeldung erfolgreich: Die Oberfläche zeigt Ihren Namen, Ihre Rolle und den
Arbeitsbereich. Die Navigation enthält nur die für Ihre Rolle sichtbaren
Menüpunkte. Die Übersicht ist der Startpunkt; bei Mitarbeitenden wird
automatisch **Mein Dienstplan** bzw. die persönliche Zeiterfassung gezeigt.

### Hinweis

Das Passwort wird serverseitig mit scrypt gehasht; im Klartext wird es nicht
gespeichert. Der TOTP-Secret wird ebenfalls verschlüsselt/gesichert gemäß der
Implementierung und wird im Browser nicht dauerhaft gespeichert. Ein
Sitzungstoken ist HttpOnly; das Cookies kann nicht von JavaScript gelesen werden.

<div class="warning">
<b>Niemals Zugangsdaten weitergeben:</b> Weder der Hersteller noch der Support
fragt nach Ihrem Passwort oder einem TOTP-Code per Telefon/E-Mail. Seien Sie
vorsichtig bei Nachfragen, die auf eine Anmeldung deuten.
</div>

## 3.3 TOTP: Einrichtung und Nutzung

TOTP steht für Time-based One-Time Password. Der Server und die
Authenticator-App teilen sich ein Secret; daraus wird je 30 Sekunden ein
6-stelliger Code. Der Code ist kein Geheimnis, das dauerhaft notiert werden
soll; er muss aus der App stammen.

### Einrichtung

1. Melden Sie sich das erste Mal an, ohne TOTP aktiviert.
2. Wählen Sie auf dem Einrichtungsbildschirm die Authenticator-App.
3. Scannen Sie den QR-Code. Alternativ können Sie den otpauth-Link öffnen
   bzw. den Secret manuell eingeben.
4. Bestätigen Sie den von der App angezeigten 6-stelligen Code mit
   **Aktivieren**.
5. Prüfen Sie, dass Sie sich ab jetzt mit E-Mail, Passwort und Code
   anmelden können.

### Nutzung

1. E-Mail und Passwort eingeben, **Anmelden** wählen.
2. Bei **Bestätigung** den aktuellen 6-stelligen Code eingeben.
3. **Bestätigen** wählen.
4. Nach Erfolg erscheint die gewählte Ansicht.

### Fehler und Sperre

| Situation | Meldung/Verhalten | Maßnahme |
|---|---|---|
| Falsch code | „Code ungültig“ | Code neu prüfen, Zeit der App prüfen, erneut versuchen |
| Code bereits verwendet | Replay-Warnung | Nächsten Code verwenden; nicht denselben Code erneut senden |
| Viele falsche Codes | TOTP für 15 Minuten gesperrt | Warten; bei Bedarf Administrator/Notfallprozedur |
| Authenticator verloren | Kein Code möglich | Administrator/Notfallprozedur; Konto neu einrichten |

<div class="hint">
<b>Zeitverschiebung:</b> Die Authenticator-App nutzt die Systemzeit. Eine
starke Abweichung kann Codes ungültig machen. Stellen Sie die Uhr automatisch
nach Zeit ein.
</div>

## 3.4 Erste Orientierung

Nach der Anmeldung sehen Sie je nach Rolle:

- **Geschäftsführung/Administrator:** Überblick, Dienstplanung, Personal,
  Kunden & Objekte, Benutzer & Rechte, Einstellungen, Abwesenheiten,
  Zeiterfassung, Berichte.
- **Disposition:** dieselben Verwaltungsbereiche ohne Benutzer-/System-
  Einstellungen, je nach Rechtekonzept.
- **Objektleitung:** nur zugewiesene Objekte, Planung/Besetzung, Nachbuchung
  im Bereich; keine globalen Benutzer-/Systemeinstellungen.
- **Mitarbeiter:** Mein Dienstplan und Meine Zeiterfassung; keine
  Verwaltungsmenüs.

Die Seitenleiste ist in Bereiche gegliedert: Arbeitsbereich, Mein Bereich,
Verwaltung und Auswertung. Ein Badge bei **Dienstplanung** zeigt offene
Schichten. Die Kopfzeile enthält Datum, Benachrichtigungen und den
Benutzermaustext.

### Überblick (Dashboard)

Die Übersicht fasst den Tagesstand zusammen:

- Anzahl Mitarbeiter, aktiv/abwesend.
- Aktive Kunden/Objekte.
- Einsätze heute, besetzt/offen.
- Offene Schichten und Hinweise.
- Objektstatus mit Besetzung 0/2 etc.
- Heutige Einsätze und Abwesenheiten.

Die Zahlen sind Momentaufnahmen. Ein Klick auf die jeweilige Navigation führt
zur Detailansicht. Unterbesetzte Objekte werden orange/markiert dargestellt.

<div class="tip">
<b>Erster Blick:</b> Prüfen Sie nach dem Login zuerst die Übersicht auf
offene Schichten und Hinweise. Dann öffnen Sie die Dienstplanung für das
aktuelle Objekt und Monat.
</div>

## 3.5 Abmelden und Sitzung

1. Wählen Sie im Benutzermenü/der Kopfzeile **Abmelden**.
2. Die Sitzung wird serverseitig beendet; der Browser returnt zur Anmeldung.
3. Bei gemeinsam genutzten Geräten: immer abmelden, bevor das Gerät
   überggeben wird.

Die Sitzung hat eine begrenzte Gültigkeit (Konfiguration `SESSION_HOURS`,
Standard 8 Stunden). Bei Ablauf wird eine neue Anmeldung erforderlich. Ein
Abmelden ist keine Sicherung gegen externe Kompromittierung; verwenden Sie
bei Geräten mit fremden Zugriffsrechten zusätzlich einen Bildschirmsperre-
oder Kiosk-Status.

<div class="page-break"></div>
# 4 Benutzeroberfläche

## 4.1 Aufbau der Oberfläche

Die Webverwaltung ist eine einseitige Anwendung mit fester Seitenleiste, Kopfzeile
und Inhaltsfläche. Es gibt keine klassischen Menüs in mehreren Ebenen; die
Navigation erfolgt über die Seitenleiste. Je nach Rolle werden einzelne
Menüpunkte ausgeblendet.

```text
┌───────────────┬────────────────────────────────────────────────────────────┐
│ Seitenleiste  │ Kopfzeile: Unternehmen / Crumb · Datum · Benachrichtigung  │
│ - Überblick   ├────────────────────────────────────────────────────────────┤
│ - Dienstplanung│ Seite: Überschrift, Beschreibung, Aktionen, Inhalt        │
│ - Mein Bz.    │                                                            │
│ - Verwaltung  │                                                            │
│ - Auswertung  │                                                            │
│               │                                                            │
│ Hilfe/User    │ Footer: Impressum/Datenschutz                              │
└───────────────┴────────────────────────────────────────────────────────────┘
```

Die Seitenleiste enthält:

- **Unternehmen:** Firmenname und „Disposition · Stadt“.
- **ARBEITSBEREICH:** Überblick, Dienstplanung.
- **MEIN BEREICH:** Mein Dienstplan, Meine Zeiterfassung (nur Mitarbeitende).
- **VERWALTUNG:** Mitarbeiter, Kunden & Objekte, Benutzer & Rechte,
  Einstellungen, Abwesenheiten, Zeiterfassung.
- **AUSWERTUNG:** Berichte.
- **Hilfe-Karte:** „Fragen zur Disposition?“ mit **Leitfaden ansehen**.
- **Benutzerkarte:** Initialen, Name, Rolle, Auswahlmenü **···**.

Die Kopfzeile enthält das Breadcrumb „Unternehmen / Überblick“, das aktuelle
Datum, eine Benachrichtigungsschaltfläche mit unzählbarem Hinweis und einen
kleinen Avatar. Auf schmalen Displays erscheint eine Menüschaltfläche **☰**.

<figure>
<img src="WWP-NFC-Screenshots/02-ueberblick.png" alt="Überblick">
<figcaption>Abbild 1: Überblick nach der Anmeldung als Administrator. Die Karten
zeigen Personal, Kunden/Objekte, Einsätze, offene Schichten und den Objektstatus.</figcaption>
</figure>

## 4.2 Navigation und Rollen

Die Navigation ist rollenbezogen. Die folgenden Tabellen fassen die sichtbaren
Bereiche zusammen. Die tatsächliche Sichtbarkeit wird zusätzlich serverseitig
geprüft.

| Rolle | Sichtbare Bereiche (typisch) | Hinweis |
|---|---|---|
| Geschäftsführung | alle Bereiche | inkl. Benutzer/Rechte, Einstellungen, Berichte |
| Administrator | alle Bereiche | technische Verwaltung, Einstellungen |
| Disposition | Überblick, Dienstplanung, Personal, Kunden/Objekte, Abwesenheiten, Zeiterfassung, Berichte | keine Benutzer-/Systemeinstellungen |
| Objektleitung | Überblick, Dienstplanung, Personal (begrenzt), Kunden/Objekte (begrenzt), Abwesenheiten, Zeiterfassung (begrenzt) | nur zugewiesene Objekte/Vertretung |
| Mitarbeiter | Mein Dienstplan, Meine Zeiterfassung | keine Verwaltung |

Ein Benutzer kann mehrere Rollen nicht gleichzeitig haben; die Rolle wird im
Konto gepflegt. Objektbereiche sind bei `site_lead` zusätzlich begrenzt.
`dispatcher` und höher sehen alle Objekte, sofern das Konto nicht
begrenzt wird. Die genaue Umsetzung hängt von den gespeicherten Objekt- und
Personenzuordnungen ab.

<div class="hint">
<b>Mitarbeiterkonto:</b> Ein Mitarbeiterkonto muss mit einem Mitarbeiterprofil
verknüpft sein. Ohne Verknüpfung sind persönliche Dienste und Anträge nicht
vollständig nutzbar. Die Verknüpfung erfolgt in **Benutzer & Rechte**.
</div>

## 4.3 Symbole, Statusanzeigen und Badges

Die Oberfläche verwendet Emojis/Icons und Farbstatus. Die Bedeutung ist jeweils
im Kontext beschrieben; nicht alle Symbole sind standardisierte
Icons-Fonts.

| Element | Bedeutung |
|---|---|
| ▦ / ▤ / ♙ / ⌂ / ♧ / ⚙ / ▥ | Navigationsicons je Bereich |
| Badge bei Dienstplanung | offene Schichten (keine Besetzung) |
| grün/grau/orange/red Pill | Status wie aktiv, pending, gesperrt, widerrufen |
| ✓ / ! / Ⅱ / ◷ | Status-/Feedback-Symbole in der Zeiterfassung |
| „Offline“ / „online“ | Verbindungsstatus der Geräte bzw. Synchronisation |
| „—“ | keine Information vorhanden |
| „—“ in Planung | frei/unbesetzt |
| „F/S/N/U/K“ | Dienstkürzel bzw. Abwesenheitsart |

Statusfarben sind Hinweise, keine rechtsverbindlichen Beweise. Bei kritischen
Abläufen (z. B. gesperrtes Gerät, offene Korrektur) erscheinen zusätzlich
Text und Aktionen.

## 4.4 Schaltflächen, Eingabefelder und Dialoge

Häufige Schaltflächen:

- **＋ Dienst anlegen** / **＋ Schicht speichern**: neue oder geänderte Schicht.
- **＋ Mitarbeiter anlegen**, **＋ Kunde**, **＋ Objekt**, **＋ Benutzer anlegen**,
  **＋ Abwesenheit eintragen**, **＋ NFC-Tag**, **＋ Zeitkonto**, **＋ Nachbuchung**.
- **Speichern** / **Änderungen speichern**: bestätigt das Formular.
- **Abbrechen**: schließt das Dialogfenster ohne Änderung.
- **Löschen** / **Widerrufen**: destruktive Aktion, meist mit Bestätigung.
- **Drucken** / **PDF exportieren / drucken**: öffnet den Browserdruck oder
  erzeugt einen PDF-Export, je nach Bereich.
- **CSV-Export**: lädt eine Datei mit den aktuell sichtbaren/gefilterten Daten.

Dialoge werden über `#modal-root` geöffnet. Sie haben Kopf, Schließen **×**,
inhalt und Footer mit **Abbrechen**/**Speichern**. Manche Dialoge enthalten
zusätzlich destruktive Aktionen (z. B. „Zeitraum löschen“, „Schicht löschen“).
Ein Dialog schließt sich nicht automatisch nach dem Speichern; die Anwendung
aktualisiert die Ansicht und zeigt eine Bestätigung im Benachrichtigungsbereich.

Eingabefelder werden mit Pflichtmarker `*` gekennzeichnet. Datumsfelder
verlangen ein gültiges Datum, Zeitfelder ein gültige Uhrzeit. Bei Mehrfachauswahl
mit Strg/Cmd können mehrere Objekte/Personen ausgewählt werden. Die Oberfläche
erklärt die Grenzen der Auswahl, z. B. „Das ist keine echte Berechtigungsprüfung“
bei Objektzuweisungen; die serverseitige Prüfung bleibt maßgeblich.

## 4.5 Responsive Design und Mobile-Nutzung

Auf Desktop und Tablet erscheint die Seitenleiste als feste Leiste. Auf
Smartphones schaltet die Anwendung auf ein einspaltiges Layout mit
Hamburger-Menü **☰** links oben. Die Inhalte werden verkleinert, Tabellen
können horizontal scrollen oder gestapelt dargestellt, je nach Komponente.

<figure>
<img src="WWP-NFC-Screenshots/mobile/01-smartphone-menu.png" alt="Smartphone-Menü">
<figcaption>Abbild 2: Smartphone-Ansicht mit geöffnetem Hamburger-Menü.</figcaption>
</figure>

<figure>
<img src="WWP-NFC-Screenshots/mobile/02-smartphone.png" alt="Smartphone-Überblick">
<figcaption>Abbild 3: Smartphone-Überblick im einspaltigen Layout.</figcaption>
</figure>

<div class="hint">
<b>Praxis-Tipp:</b> Für die Terminplanung ist ein Desktop- oder Tablet-Browser
bequemer, weil Tabellen und Auswahlfelder mehr Platz benötigen. Das
Smartphone eignet sich für kurze Prüfungen, Nachrichten und die Orientierung.
</div>

## 4.6 Leitfaden, Rechtstexte und Benachrichtigungen

- **Leitfaden:** Die Hilfskarte öffnet einen Kurzleitfaden zu Stammdaten,
  Personal, Dienstplanung und Berichten. Er ist eine Zusammenfassung, keine
  vollständige Alternative zu dieser Anleitung.
- **Impressum/Datenschutz:** Der Footer enthält Hersteller- und
  Unternehmensangaben. Die Unternehmensdaten werden in den Einstellungen
  gepflegt; fehlen Pflichtangaben, erscheinen Platzhalter.
- **Benachrichtigungen:** Die Schaltfläche in der Kopfzeile öffnet
  Disposition-Hinweise, z. B. offene Schichten oder Unterbesetzungen. Die
  genaue Menge hängt von Daten und Rollen ab.
- **Änderungsprotokoll:** In der Dienstplanung werden Änderungen mit Zeit,
  Objekt, Mitarbeiter, Änderung, Grund und Anzeige von Änderungen erfasst.
  Mitarbeitende sehen dieses Protokoll nicht; Disposition/Objektleitung schon.

## 4.7 Persönliche Ansichten: Mein Dienstplan und Meine Zeiterfassung

Mitarbeitende sehen statt der Verwaltung ihre persönlichen Ansichten. Der
**Mein Dienstplan** zeigt die eigenen Schichten und Monatsnavigation. Die
**Meine Zeiterfassung** zeigt die eigenen Geräte/Ausweise, Buchungen und
Status, soweit für das eigene Konto relevant. Geräte- und Ausweisverwaltung
bleibt der Verwaltung vorbehalten.

<figure>
<img src="WWP-NFC-Screenshots/04b-mein-dienstplan.png" alt="Mein Dienstplan">
<figcaption>Abbild 4: Persönliche Ansicht „Mein Dienstplan“ eines Mitarbeiters.</figcaption>
</figure>

<figure>
<img src="WWP-NFC-Screenshots/09f-meine-zeiterfassung.png" alt="Meine Zeiterfassung">
<figcaption>Abbild 5: Persönliche Ansicht „Meine Zeiterfassung“ eines Mitarbeiters.</figcaption>
</figure>

<div class="warning">
<b>Keine überpersönlichen Daten:</b> Die persönlichen Ansichten zeigen bewusst
nur die eigenen Daten. Weitere Mitarbeitende, Geräte oder Ausweise sind für
Mitarbeitende nicht zugänglich.
</div>

# 5 Geräteverwaltung

## 5.1 Zweck und Überblick

Die Geräteverwaltung dient der Registrierung, Freigabe, Zuordnung, Aktivierung,
Sperrung und Widerrufung von NFC-Terminals. Ein Terminal ist ein technisches
Gefäß mit eigener Identität; es ersetzt keinen Benutzeraccount. Die Verwaltung
sichert, dass nur freigegebene Geräte an einem freigegebenen Objekt buchen
können.

Die Webverwaltung zeigt die Geräteliste unter **Zeiterfassung → Geräte**.
Entscheidend sind:

- **Verbindung:** online/offline (letzte Kommunikation).
- **Freigabe/Sperrstatus:** pending, approved, active, blocked, revoked bzw.
  suspended/disabled.
- **Objekt:** festes Objekt oder noch keine Zuordnung.
- **App-Version** und letzte Aktivität.
- **Aktionen:** Details, Verlauf, Freigeben & Objekt, Objekt ändern,
  Aktivieren, Sperren, Widerrufen.

<figure>
<img src="WWP-NFC-Screenshots/09-zeiterfassung.png" alt="Zeiterfassung">
<figcaption>Abbild 6: Zeiterfassung mit Geräten, NFC-Tags, Buchungen, Korrekturen
und Zeitkonten. Die oberste Zeile enthält die zentralen Aktionen.</figcaption>
</figure>

## 5.2 Geräte registrieren (Android-Terminal)

Ein Gerät registriert sich selbst. Eine normaler Benutzer kann kein neues
Gerät „erfinden“; die Registrierung erfolgt über die App und eine
Gerätechallenge.

### Schritte

1. Die Android-App starten und die Server-URL eintragen.
2. **Sicher registrieren** wählen. Die App erzeugt eine UUID und einen
   EC-Schlüssel im Android Keystore.
3. Die App sendet die öffentliche Schlüsselinformation und Metadaten
   (Hersteller, Modell, Android-Version, App-Version, ggf. Attestation).
4. Der Server legt das Gerät mit Status **pending/suspended** und
   Sicherheitsstatus **pending** an.
5. Das Gerät erscheint in der Webverwaltung unter **Geräte**.
6. Die Verwaltung prüft die Angaben und gibt das Gerät frei.

### Ergebnis

Das Gerät ist sichtbar, aber noch nicht freigegeben. Es kann noch nicht
buchen. Die genaue Bezeichnung hängt von der Version ab; typisch ist
„pending“ bzw. „suspended“.

### Hinweis

Ohne gültige Attestation bleibt der Sicherheitsstatus „unknown“ bzw.
„not_provided“, solange keine gültige Kette vorliegt. Das ist kein Fehler im
Wortlaut, sondern eine ehrliche Sicherheitsstufe: Der Server kann die
Hardware-Identität nicht gegen Google-Roots verifizieren. Registrierung und
Betrieb sind trotzdem möglich, sofern die Betriebsregeln das zulassen.

## 5.3 Freigeben und Objekt zuweisen

1. Wechseln Sie zu **Zeiterfassung → Geräte**.
2. Finden Sie das Gerät mit Status **pending**.
3. Wählen Sie **Freigeben & Objekt**.
4. Wählen Sie das **feste Objekt**, an dem das Terminal betrieben wird.
5. Bestätigen Sie mit **Freigeben**.

Der Server prüft die Rechte (Management/Admin, ggf. Objektleitung im
eigenen Bereich) und weist das Gerät zu. Das Gerät bleibt nach der Freigabe
in der Regel noch gesperrt, bis es aktiviert wird. Die Trennung von Freigabe
und Aktivierung verhindert, dass ein gerätlich registriertes, aber nicht
freigegebenes Gerät sofort buchen kann.

<figure>
<img src="WWP-NFC-Screenshots/09b-gerat-freigeben.png" alt="Gerät freigeben">
<figcaption>Abbild 7: Dialog „Freigeben & Objekt zuweisen“ mit der Auswahl
des festen Objekts.</figcaption>
</figure>

### Nach der Freigabe: Aktivieren

1. Öffnen Sie die Geräteliste bzw. die Details des Geräts.
2. Wählen Sie **Aktivieren**, sofern der Status noch nicht „active“ ist.
3. Prüfen Sie: Verbindung/letzte Aktivität, Objekt, Status „active“.

Ein freigegebenes, aber nicht aktiviertes Gerät ist für Buchungen nicht
nutzbar. Die Aktivierung ist ein separater Schritt.

## 5.4 Sperren und Widerrufen

| Aktion | Bedeutung | Wiederherstellbar? |
|---|---|---|
| **Sperren** | Gerät darf nicht buchen; Status gesperrt/blocked | in der Regel ja, über Freigabe/Aktivierung je nach Modell |
| **Widerrufen** | Zugang wird endgültig beendet | nein, endgültig; neues Gerät nötig |
| **Objekt ändern** | Zuordnung zu einem anderen Objekt | ja, mit Berechtigung |
| **Aktivieren** | freigegebenes Gerät in den Betrieb nehmen | ja, solange nicht widerrufen |

Sperren ist typischerweise vorübergehend (z. B. Verdacht, Verlust, Wartung).
Der Widerruf ist für den Fall der Diebstahl/Kompromittierung gedacht. Ein
widerrufenes Gerät kann nicht mehr synchronisieren; bereits offline gesicherte
Buchungen werden beim nächsten Sync nicht akzeptiert, sofern der Zugang
geschlossen ist. Der Betreiber muss ein Ersatzgerät registrieren.

<div class="warning">
<b>Widerruf nicht fälschlich:</b> Ein Widerruf wirkt auf das Gerät, nicht
automatisch auf alle NFC-Ausweise. Ausweise können separat gesperrt werden.
Prüfen Sie vorher, ob der Ausweis an ein anderes Gerät/einen anderen Einsatz
soll.
</div>

## 5.5 Gerätedetails und Verlauf

**Details** zeigt die technischen Metadaten: Geräte-ID, Objekt, Hersteller/
Modell, Android-ID, Android-Version, App-Version, Sicherheits-Patch,
Schlüssel-Sicherheitsstufe, Key Attestation, Registrierungs-/Freigabezeit,
letzte Authentifizierung, letzte Synchronisation, letzte Aktivität, letzte
Buchungen und Sync-Receipts.

**Verlauf** zeigt die Geräte-Ereignisse (Registrierung, Freigabe,
Aktivierung, Sperre, Widerrufen etc.) mit Zeit und Aktor. Beides dient der
Nachvollziehbarkeit und der Fehlersuche.

<figure>
<img src="WWP-NFC-Screenshots/09a-geraete-details.png" alt="Gerätedetails">
<figcaption>Abbild 8: Gerätedetails eines noch nicht freigegebenen Terminals
mit Metadaten, Status und leeren Aktivitätslisten.</figcaption>
</figure>

## 5.6 Geräteidentität und Sicherheitsstufe

Jedes Terminal erhält:

- eine **dauerhafte Geräte-UUID**;
- einen **ECDSA-P-256-Schlüssel** im Android Keystore; der private Schlüssel
  verlässt das Gerät nicht;
- bei Bedarf eine **Key Attestation** gegen gepinnte Google-Roots.

Jede Anfrage wird signiert. Die Serverprüfung bindet Methode, Pfad und
Body-Hash an eine Challenge; die Challenge ist zeitlich begrenzt und
einmalig. Dadurch kann ein erfolgreich gestohlener Gerätekey nicht beliebig
anfragen. Die genaue Sicherheitsstufe wird aus der Attestation abgeleitet;
ohne Attestation bleibt sie „unknown“/„not_provided“.

### Legacy-HMAC

Ältere Geräte mit HMAC-Authentifizierung können weiterhin nutzbar sein, falls
die Konfiguration es zulässt. Sie werden als `legacy_hmac` erkannt. Neue
HMAC-Geräte lassen sich nach dem Übergang nicht mehr anlegen; der Altbestand
sollte ersetzt oder gesperrt werden. Prüfen Sie den Bestand, bevor Sie
Legacy-Zugänge dauerhaft belieben.

## 5.7 Nicht autorisierte Geräte und Scan-Log

Unbekannte oder nicht zugewiesene NFC-UIDs, die an einem freigeschalteten
Terminal gelesen werden, werden im **NFC-Ausweis-Scan-Log** erfasst. Der Log
zeigt UID/UUID, ersten/zuletzt Scan, Terminal, Anzahl und Status. Ein unbekannter
Ausweis kann registriert bzw. einem Mitarbeiter zugewiesen werden; ein
gesperrter oder nicht existierender Ausweis führt nicht zu einer Buchung.

Der Scan-Log ist ein Werkzeug zur Missbrauchsprävention. Er ersetzt keine
Authentication des Ausweises: Bei Standard-Tags ist die UID kopierbar. Die
Schutzschicht liegt in der serverseitigen Prüfung von Gerät, Objekt, Schicht
und Zustand.

## 5.8 Geräteverwaltung Schritt für Schritt

### Ziel: Ein neues Terminal betreiben

**Voraussetzungen:** Android-Terminal mit NFC, Server-URL, freigegebene
Verwaltungsrechte, festes Objekt, ggf. Kiosk-Provisionierung.

1. Terminal registrieren (Kapitel 5.2).
2. In der Webverwaltung **Zeiterfassung → Geräte** öffnen.
3. Gerät mit Status **pending** suchen.
4. **Freigeben & Objekt** und Objekt wählen.
5. **Aktivieren** wählen.
6. Kontrollieren: Status aktiv, Objekt korrekt, letzte Aktivität.
7. Am Terminal testen: Ausweis vorhalten, Kommen/Gehen/Pause wählen,
   Erfolgsmeldung prüfen.
8. Bei Problemen: Details/Verlauf ansehen, Netzwerk prüfen, Terminal-App
   aktualisieren.

### Ergebnis

Das Terminal kann nach dem Test erfolgreich buchen. Die Buchung erscheint in
**Buchungsereignisse** und in der persönlichen Ansicht des Mitarbeiters.

### Hinweis

Nie ein Gerät „auf eigene Faust“ als aktiv betrachten, solange die Freigabe
nicht bestätigt ist. Ein Gerät kann offline sein und trotzdem korrekt
registriert sein; „offline“ ist kein automatischer Fehler.

## 5.9 Typische Fehler und Behebung

| Problem | Mögliche Ursache | Erste Schritte |
|---|---|---|
| Gerät nicht sichtbar | Registrierung abgelehnt, falsche URL, TLS-Problem, Rate-Limit | App-Log/Stand prüfen, URL/TLS, Zeit, Administrator |
| Status bleibt pending | Freigabe nicht erfolgt, Rechte fehlen | Geräteliste, Freigabe & Objekt, Rolle prüfen |
| Gerät kann nicht buchen | nicht aktiviert, gesperrt/widerrufen, Objekt/Schicht fehlt | Status, Objekt, Schicht, Ausweis zuordnen |
| Verbindung offline | Netzwerk, Server, Firewall, Terminal im Flugmodus | Netzwerk/Proxy, Server-/api/health, Terminal neu starten |
| Details unvollständig | alte App-Version, fehlende Metadaten | App aktualisieren, erneut registrieren ggf. |
| Attestation „not_provided“ | keine Kette übermittelt | Hardware-/App-Konfiguration prüfen; Sicherheitsstufe ehrlich anzeigen |

<div class="hint">
<b>Support-Informationen:</b> Notieren Sie Geräte-ID, Zeitpunkt, Status,
Objekt, App-Version und die genaue Meldung. Ohne diese Angaben ist eine
Fehleranalyse erschwert.
</div>

# 6 NFC-Funktionen

## 6.1 Voraussetzungen und Ausweistypen

Für eine Buchung am Terminal müssen folgende Bedingungen erfüllt sein:

- das Gerät ist registriert, freigegeben und aktiv;
- das Gerät ist einem Objekt zugeordnet;
- der Ausweis ist aktiv und ggf. dem Mitarbeiter/Objekt zugeordnet;
- es besteht zum Zeitpunkt eine passende Schichtzuweisung (oder die Buchung
  ist als Nachschreibung zulässig);
- das Terminal kann mit dem Server kommunizieren oder die Buchung wird
  offline gesichert und später synchronisiert;

Es gibt zwei Ausweistypen:

| Typ | Sicherheit | Verhalten |
|---|---|---|
| Standard-NFC-Tag | UID-basiert, keine kryptografische Authentisierung | UID wird serverseitig an Mitarbeiter/Objekt gebunden; leicht kopierbar |
| Sicherer NFC-Tag | Challenge/Proof, Signatur mit Geräte-/Tag-Schlüssel | zusätzlicher kryptografischer Nachweis, reale Hardwareabnahme erforderlich |

<div class="warning">
<b>Standardtag ist kein Identitätsnachweis:</b> Ein Standardtag kann kopiert
werden. Die Software schützt nicht durch den Tag allein, sondern durch die
Bindung an Gerät, Objekt, Schicht und Zustand. Für hohe Sicherheitsanforderungen
sind sichere Tags bzw. weitere Kontrollen erforderlich.
</div>

## 6.2 NFC-Tags verwalten

In der Webverwaltung kann die Verwaltung:

- einen Tag mit **Tag-ID/UID**, Typ, Bezeichnung, Objekt, Mitarbeiterbindung
  und Status registrieren;
- einen Tag einem Mitarbeiter zuweisen oder die Zuordnung entfernen;
- einen Tag sperren oder wieder aktivieren;
- einen Tag löschen, sofern er nicht noch referenziert wird; bei Referenzen
  wird auf Sperren verwiesen.

Die Tag-Registrierung prüft die UID-Länge/Formatierung je nach Implementierung.
Die App akzeptiert gültige UIDs; die genaue Längenregel ist versionsabhängig.
Für die Praxis: die UID exakt aus dem Tag/Scanner übernehmen, ohne Leerzeichen
oder zusätzliche Zeichen, sofern das Formular dies nicht verlangt.

<figure>
<img src="WWP-NFC-Screenshots/09c-nfc-tag-registrieren.png" alt="NFC-Tag registrieren">
<figcaption>Abbild 9: Dialog zum Registrieren eines NFC-Tags mit Typ, Objekt,
Mitarbeiterbindung und Status.</figcaption>
</figure>

### Tag sperren/löschen

Sperren ist die sichere Wahl, wenn ein Ausweis verloren geht oder Kompromittierung
verdient wird. Löschen ist nur möglich, wenn keine Buchungsreferenzen bestehen;
andernfalls wird der Sperren-Weg angezeigt. Ein gesperrter Ausweis kann nicht
buchen, bleibt aber für die Nachvollziehbarkeit erhalten.

## 6.3 Buchung am Terminal: Ablauf

### Ziel

Mitarbeitende melden ihre Anwesenheit am Einsatzort nach, indem sie ihren
NFC-Ausweis am Terminal vorhalten.

### Voraussetzungen

- Terminal aktiv und mit Objekt verbunden.
- Ausweis aktiv und zugeordnet.
- Passende Schicht/Planung oder zulässige Nachschreibung.
- Netzwerk oder Offline-Bereitschaft.

### Schritte

1. Starten Sie das Terminal und warten Sie, bis Server/Gerät/Sync
   sinnvoll dargestellt sind.
2. Wählen Sie die Aktion **Kommen**, **Gehen** oder **Pause**. Ohne Auswahl
   kann die App den nächsten Schritt automatisch ermitteln; die Auswahl
   macht die Absicht eindeutig.
3. Halten Sie den Ausweis an das NFC-Lesefeld. Die App gibt Hinweise wie
   „Karte an die Rückseite des Geräts halten“.
4. Die App liest die UID, prüft die Geräteidentität und sendet eine
   signierte Anfrage an den Server.
5. Der Server prüft Gerät, Objekt, Ausweis, Mitarbeiter, Schicht und
   Zustandsübergang.
6. Bei Erfolg zeigt die App **Buchung bestätigt** mit Details. Bei Fehler
   zeigt sie **Buchung nicht möglich** mit Gründetails; bei Offline
   **Offline gespeichert** mit dem Hinweis, dass die Buchung später geprüft
   wird.

<figure>
<img src="WWP-NFC-Screenshots/terminal/terminal-login.png" alt="Terminal Einrichtung">
<figcaption>Abbild 10: Terminal-Einrichtung/Registrierung (Testgerät).</figcaption>
</figure>

<figure>
<img src="WWP-NFC-Screenshots/terminal/terminal-device-management.png" alt="Terminal Betrieb">
<figcaption>Abbild 11: Terminal-Betrieb/Device-Status auf dem Testgerät.</figcaption>
</figure>

### Zustandsmodell

Der Server führt einen endlichen Zustand:

| Aktueller Zustand | Erlaubte Aktionen | Nächster Zustand |
|---|---|---|
| keine/ausgecheckt | Kommen | eingecheckt |
| eingecheckt | Pause beginnen, Gehen | in Pause / ausgecheckt |
| in Pause | Pause beenden, Gehen | eingecheckt / ausgecheckt |

Eine unzulässige Folge (z. B. zweimal Kommen) wird abgelehnt. Eine Pause wird
mit einem Doppelklick/aktionsbezogenem Scan begonnen oder beendet; die App
macht daraus den gültigen Übergang. Der Zeitpunkt bleibt serverseitig
maßgeblich.

## 6.4 Reaktion der Anwendung und Erfolgskontrolle

Nach einer Buchung:

- Die Terminal-Rückmeldung bestätigt oder begründet die Ablehnung.
- Die Webverwaltung zeigt das Ereignis in **Buchungsereignisse** mit Zeit,
  Mitarbeiter, Objekt, Ereignis, Zustand und Gerät.
- Die persönliche Ansicht des Mitarbeiters zeigt die Buchung.
- Die Statistik (Im Dienst, In Pause, Dienst beendet) aktualisiert sich,
  sofern die Daten aktuell sind.

Ein erfolgreicher Scan ist nicht nur eine grüne Meldung, sondern sollte in
der Webverwaltung nachvollziehbar sein. Prüfen Sie bei kritischen Zeiten
den Buchungslisteintrag.

## 6.5 Erfolgreiche und fehlgeschlagene Vorgänge

| Fall | Verhalten | Behebung |
|---|---|---|
| Erfolgreich | Bestätigung, Event mit `accepted` | keine Aktion; ggf. Kontrolle in Web |
| Unbekannter Ausweis | Ablehnung, Scan-Log | Tag registrieren/zuweisen oder Ausweis prüfen |
| Ausweis gesperrt | Ablehnung | Sperre aufheben, falls berechtigt |
| Gerät nicht freigegeben/aktiv | Ablehnung | Freigabe/Aktivierung in Web |
| Objekt-/Mitarbeiterfehler | `tag_site_mismatch`/`tag_employee_required` | Tag/Objekt/Mitarbeiter korrigieren |
| Keine passende Schicht | Ablehnung bzw. Nachschreibung | Planung prüfen, Nachbuchung mit Grund |
| Doppelscan in 10 s | als Duplikat behandelt | kurz warten, erneut scannen |
| Offline | lokal gespeichert, später Sync | Netzwerk herstellen, Sync prüfen |
| Gerät gesperrt/widerrufen | Ablehnung, kein stilles Akzeptieren | Ersatzgerät/Registrierung |

<figure>
<img src="WWP-NFC-Screenshots/09d-nachbuchung.png" alt="Nachbuchung">
<figcaption>Abbild 12: Dialog „Nachbuchung erfassen“ mit Mitarbeiter,
Buchungsart, Objekt, Zeitpunkt und Pflichtgrund.</figcaption>
</figure>

## 6.6 Typische NFC-Fehler und ihre Behebung

1. **Ausweis wird nicht erkannt:** NFC-Funktion prüfen, Tag positionieren,
   andere Fläche/Handposition versuchen, Terminal neustarten.
2. **UID falsch/Format:** Tag-ID in der Webverwaltung prüfen, exakt
   übertragen, ggf. Tag neu registrieren.
3. **Tag schon registered/fremd zugeordnet:** Mitarbeiter/Objekt prüfen;
   ggf. alte Zuordnung entfernen und neu zuweisen.
4. **Keine Schicht:** Dienstplan für Datum/Objekt prüfen; ggf.
   Nachbuchung mit Grund erstellen.
5. **Gerät nicht freigegeben:** Freigabe/Aktivierung in der
   Geräteverwaltung ausführen.
6. **Offline:** Netzwerk/Proxy prüfen; die Buchung bleibt in der
   Offline-Warteschlange und wird nach Verbindung synchronisiert.
7. **Konsolenspiegel/Anzeige:** Terminal neustarten, App-Status prüfen,
   bei wiederholtem Fehler Gerätedetails/Verlauf und Support.

<div class="hint">
<b>Doppeltes Scannen:</b> Ein Ausweis, den man zu lange hält, kann mehrere
Reads erzeugen. Der Server behandelt denselben Vorgang innerhalb von 10
Sekunden als Duplikat. Warten Sie kurz, bevor Sie erneut scannen.
</div>

## 6.7 Sicherheitsgrenzen der NFC-Nutzung

- Standard-Tags sind kopierbar; die UID ist kein kryptografischer Beweis.
- Sichere Tags erhöhen den Schutz, benötigen aber reale Hardwareabnahme und
  eine funktionierende Challenge/Proof-Implementierung.
- Das Terminal schützt den privaten Schlüssel im Keystore; ein kompromittiertes
  Gerät kann trotzdem als Gerät auftreten, wenn es nicht gesperrt/widerrufen
  wird.
- Die 10-Sekunden-Doppelscan-Grenze ist eine Konfigurationsgröße, keine
  kryptografische Sperre.
- Serverautoritative Logik und Gerätesignaturen sind der zentrale Schutz;
  der Ausweis allein ersetzt keine Gerätefreigabe.

<div class="page-break"></div>
# 7 Benutzer und Rollen

## 7.1 Zweck und Benutzerübersicht

**Benutzer & Rechte** verwaltet Konten, Rollen, Status und Objektbereiche. Die
Webverwaltung zeigt die Konten, die zugeordneten Mitarbeiterprofile und die
Rollenprofile. Die Verwaltung ist nur für Geschäftsführung und
Administrator vorgesehen; andere Rollen sehen diesen Menüpunkt nicht.

Die Übersicht umfasst typischerweise:

- Benutzername/Anzeigename und Login-E-Mail.
- Rolle (Geschäftsführung, Administrator, Disposition/Verwaltung,
  Objektleitung, Mitarbeiter).
- Vorgebener Objektbereich (alle Objekte oder bestimmte Objekte).
- Status (Aktiv/Deaktiviert).
- Verknüpftes Mitarbeiterprofil (Personalnummer/Name), falls vorhanden.
- Aktionen (bearbeiten/löschen, je nach Rolle).

<figure>
<img src="WWP-NFC-Screenshots/06-benutzer-rechte.png" alt="Benutzer und Rechte">
<figcaption>Abbild 13: Benutzerkonten, Rollen, Objektbereiche, Vertretungen
und Rollenübersicht.</figcaption>
</figure>

## 7.2 Rollen und Berechtigungen

| Rolle | Umfang | Typische Aktionen |
|---|---|---|
| Geschäftsführung (`management`) | unternehmensweit | Freigaben, Berichte, Benutzer, Einstellungen, Gesamtübersicht |
| Administrator (`admin`) | unternehmensweit technisch | Benutzer, Geräte, Ausweise, Einstellungen, System |
| Disposition/Verwaltung (`dispatcher`) | unternehmensweit planend | Schichten, Personal, Objekte, Nachbuchung, Abwesenheiten |
| Objektleitung (`site_lead`) | nur zugewiesene Objekte + Vertretung | Planung/Besetzung, Abwesenheiten, Nachbuchung im Bereich |
| Mitarbeiter (`employee`) | eigenes Profil | eigener Dienstplan, eigene Zeiterfassung, eigene Anträge |

Die Berechtigungen werden serverseitig durchgesetzt. Die Oberfläche blendet
Menüpunkte und Schaltflächen aus; beim Absenden prüft der Server erneut.
Ein Mitarbeiter kann kein Gerät freischalten, keinen Ausweis verwalten und
keine fremden Nachschreibungen erstellen.

<div class="hint">
<b>Trennung von Benutzerverwaltung und Systemeinstellungen:</b> In der aktuellen
Version sind Benutzer & Rechte und Einstellungen getrennte Bereiche. Die
Genauigkeit der Rechte pro Rolle wird im Betrieb an Hand der Testdaten/
Sicherheitsanforderungen geprüft; die Anleitung beschreibt die implementierten
Rollen, nicht eine erfundene feinere Rechtematrix.
</div>

## 7.3 Benutzer anlegen und bearbeiten

### Ziel: Ein neues Konto mit passender Rolle und Objektbereich anlegen

**Voraussetzungen:** Rechte zur Benutzerverwaltung (Geschäftsführung/Admin),
gültige E-Mail-Adresse, initiales Passwort mit mind. 12 Zeichen, ggf.
Mitarbeiterprofil und Objektbereiche.

### Schritte

1. Öffnen Sie **Benutzer & Rechte**.
2. Wählen Sie **＋ Benutzer anlegen**.
3. Erfassen Sie **Anzeigename**, **Login-E-Mail** und ein **Initialpasswort**
   (leer ist beim Anlegen nicht zulässig; beim Bearbeiten kann das Feld leer
   bleiben, dann bleibt das Passwort unverändert).
4. Wählen Sie die **Rolle** und den **Kontostatus** (Aktiv/Deaktiviert).
5. Verknüpfen Sie bei Bedarf ein **Mitarbeiterprofil**.
6. Bei Objektleitung/gerätebezogenen Rollen wählen Sie die **Objektbereiche**
   (Mehrfachauswahl).
7. Speichern Sie mit **Benutzer speichern** bzw. **Änderungen speichern**.
8. Übergiben Sie das Initialpasswort an die Person; veranlassen Sie die
   Änderung des Passworts und die TOTP-Einrichtung.

### Ergebnis

Das Konto erscheint in der Liste. Bei Aktiv und korrekter Rolle kann die Person
sich anmelden. Das erste Passwort sollte sofort geändert werden; TOTP ist
Pflicht.

### Hinweis

Es werden in dieser Version **keine automatischen Einladungs-E-Mails** versendet.
Die Verwaltung muss die Zugangsdaten über einen separaten, sicheren Kanal
übergeben. Die E-Mail-Adresse ist eindeutig; doppelte E-Mails werden abgelehnt.

<figure>
<img src="WWP-NFC-Screenshots/06a-benutzer-anlegen.png" alt="Benutzer anlegen">
<figcaption>Abbild 14: Dialog „Benutzer anlegen“ mit Name, E-Mail, Passwort,
Rolle, Status, Mitarbeiterprofil und Objektbereich.</figcaption>
</figure>

### Bearbeiten und deaktivieren

1. Öffnen Sie das Konto über die Aktionen in der Liste.
2. Ändern Sie Name, E-Mail, Rolle, Status, Mitarbeiterprofil oder Objektbereiche.
3. Um ein Konto zu beenden: Status **Deaktiviert** setzen. Das Konto kann sich
   danach nicht mehr anmelden; bestehende Sitzungen werden nach deren Ablauf/
   Invalidierung wirkungslos. Prüfen Sie die betriebliche Regel für sofortige
   Sitzungsbeendigung.
4. Löschen ist ein separater, meist nicht vorgesehener Schritt. Bevorzugen
   Sie Deaktivierung, um Zuordnungen und Historie zu erhalten. Ob ein Konto
   gelöscht werden kann, hängt von Referenzen ab; die Anwendung weist darauf
   hin.

## 7.4 Mitarbeiterprofile und NFC-Ausweise

Ein Benutzerkonto kann mit einem Mitarbeiterprofil verknüpft werden. Dieses
enthält Vorname/Nachname, Personalnummer, Funktion, Kontakt, Vertragsstunden,
Status, Qualifikationen, Objektzuweisungen und gegebenenfalls die
NFC-Ausweis-UID.

- **NFC-Ausweis zuordnen:** In der Mitarbeiterbearbeitung die UID im Feld
  „NFC-Ausweis-UID“ eingeben und speichern. Die Zuordnung wird direkt am
  Ausweis gespeichert. Leeres Feld entfernt die Zuordnung.
- **Ausweise separat:** Die Geräteverwaltung unter Zeiterfassung verwaltet
  Tags, Typ, Objekt, Mitarbeiter und Status. Ein Tag kann einem Mitarbeiter
  zugewiesen oder getrennt werden.
- **Qualifikationen:** Mehrfachauswahl; eine automatische Gültigkeits- und
  Nachweisprüfung ist nicht enthalten. Objektqualifikationen sind Soll-Profil,
  keine automatische Prüfung.
- **Zeitliche Objektzuweisungen:** befristete Zuweisungen für Vertretungen/
  befristete Einsätze; nach dem Zeitraum erscheint die Person dort nicht mehr.

<figure>
<img src="WWP-NFC-Screenshots/04-mitarbeiter.png" alt="Mitarbeiter">
<figcaption>Abbild 15: Personalübersicht mit Stammdaten, Objektzuweisungen,
Status und NFC-Ausweis-Spalte.</figcaption>
</figure>

## 7.5 Krankheitsvertretung / Objektbereiche

Die **Krankheitsvertretung** erlaubt einer Objektleitung für einen Zeitraum
Zugriff auf ein Objekt (lesen und planen). Das ist eine befristete
Objektberechtigung, keine dauerhafte Rollenänderung.

### Schritte

1. Wechseln Sie zu **Benutzer & Rechte** → **Krankheitsvertretung**.
2. Wählen Sie **＋ Vertretung eintragen**.
3. Wählen Sie die **Objektleitung** (aktiv, Rolle Objektleitung), das **Objekt**
   und **Von/Bis**.
4. Optional einen **Grund/Notiz** eingeben (z. B. Krankheit).
5. Speichern.

Während des Zeitraums erhält die Objektleitung Zugriff auf das Objekt; danach
gilt automatisch wieder der eigene Bereich. Die Vertretung ist an Objektleitungen
gebunden. Für andere Rollen ist dieser Bereich nicht vorgesehen.

<div class="hint">
<b>Rechteprüfung:</b> Die Vertretung ersetzt keine Freigabe für Fremde
allgemein. Prüfen Sie, ob die Objektleitung für den Zeitraum und Objekt
tatsächlich die benötigten Rechte hat. Die Anwendung begrenzt die Vertretung
auf die gespeicherten Objekte/Zeiträume.
</div>

## 7.6 Typische Verwaltungsaufgaben

- **Neuen Mitarbeiter aufnehmen:** Stammdaten, Profil, Objekte, ggf.
  NFC-Ausweis; erst danach Benutzerkonto mit Rolle `employee`.
- **Benutzer deaktivieren:** beim Austritt/Verlust der Zugänge; Geschichte
  erhalten, Zugang beenden.
- **Passwort zurücksetzen:** in der Version ist das Bearbeiten eines Benutzers
  mit leerem Passwortfeld eine „unverändert“-Option; ein eigenes Reset-
  Verfahren/Notfallprozedur ist separat zu regeln. Der Support sollte keine
  Passwörter aushändigen.
- **TOTP neu einrichten:** Wenn der Authenticator verloren geht, ist die
  Notfallprozedur des Betreibers maßgeblich; die Anwendung bietet keine
  offene „TOTP zurücksetzen“-Funktion für alle Rollen.
- **Objektbereich ändern:** bei Umzug/Stellenweite; die Änderung wirkt für
  künftige Zugriffe, nicht rückwirkend auf historische Protokolle.

## 7.7 Fehler bei Benutzerverwaltung

| Problem | Ursache | Lösung |
|---|---|---|
| E-Mail bereits vorhanden | Eindeutigkeit | andere E-Mail/Konto prüfen |
| Passwort zu kurz | Mindestens 12 Zeichen für Neukonten | längeres Passwort verwenden |
| Rolle nicht erlaubt | fehlende Rechte | Administrator/Geschäftsführung anfragen |
| Konto kann nicht anmelden | deaktiviert, falsche Zugangsdaten, TOTP-Sperre | Status/Passwort/TOTP prüfen; Notfallprozedur |
| Mitarbeiterprofil fehlt | keine Verknüpfung | Profil anlegen/verknüpfen |
| Objektbereich zu eng | gespeicherte Bereiche | Bereich in der Benutzerbearbeitung erweitern |

<div class="warning">
<b>Keine Passwort-Perle:</b> Passwörter werden mit scrypt gehasht und nicht im
Klartext gespeichert. Der Support kann kein Passwort herausfinden; eine
Neueinstellung erfolgt über die vorgesehene Verwaltung/Notfallprozedur.
</div>

# 8 Daten und Synchronisierung

## 8.1 Speicherung von Daten

Wachtwerk Pro speichert Geschäftsdaten in einer PostgreSQL-Datenbank. Stammdaten
(Mitarbeiter, Kunden, Objekte, Schichten, Abwesenheiten) liegen in
relationalen Tabellen mit JSONB-Daten; die Zeiterfassung hat eigene Tabellen
für Geräte, Ausweise, Ereignisse, Korrekturen, Zeitkonten, Scan-Log und
Sync-Receipts. Der Server ist die zentrale Datenquelle; das Android-Terminal
hält eine lokale Offline-Datenbank für noch nicht übertragene Vorgänge.

Die genaue Schema- und Migrationsstruktur ist dokumentiert (z. B.
`docs/DATABASE.md`, Migrationen unter `db/migrations`). Anwender sollten die
Datenbank nicht direkt ändern; Änderungen laufen über die Anwendung, damit
Prüfungen, Audits und Konsistenz gewahrt bleiben.

### Wesentliche Tabellen (Auszug)

| Tabelle | Inhalt |
|---|---|
| `employees`, `customers`, `sites`, `shifts`, `absences`, `requests`, `coverages` | Stammdaten, Planung, Anträge, Vertretungen |
| `users`, `sessions` | Konten, Rollen, Sitzungen |
| `time_tracking_devices` | Terminal-Identität, Status, Objekt, Metadaten |
| `time_tracking_tags` | NFC-Ausweise, Typ, Zuordnung, Status |
| `time_tracking_events` | bestätigte Kommen/Gehen/Pause-Ereignisse |
| `time_tracking_event_corrections` | Korrekturanträge und Entscheidungen |
| `time_tracking_time_accounts` | MonatsSoll, Überstunden, Urlaubssaldo |
| `time_tracking_tag_discoveries` | unbekannte/früher gescannte UIDs |
| `time_tracking_sync_receipts` | Idempotenz/Nachweis übertragener Operationen |

<div class="hint">
<b>Kein direkter Datenbankzugriff für Anwender:</b> Wenn ein Datensatz nicht
korrekt erscheint, zuerst die Anwendung und die Rollen/Bereiche prüfen. Ein
manueller SQL-Eingriff kann Prüfungen, Audits und Abhängigkeiten zerstören.
</div>

## 8.2 Offline-Funktionen und lokale Warteschlange

Das Android-Terminal arbeitet offline-fähig. Lokal werden noch nicht bestätigte
Vorgänge in einer Room-Datenbank (`pending_operations`) gehalten. Der Datensatz
enthält eine unveränderliche `operationId`, eine fortlaufende `sequenceNo`, den
Payload, den Status (`pending`, `rejected`, `confirmed`), Fehlercode/Serverantwort
und Zeitstempel. Die Datenbank liegt im privaten App-Speicher und ist per
`allowBackup=false` von Geräte-Backups ausgeschlossen.

### Synchronisierung

- WorkManager läuft periodisch (Konfiguration 15 Minuten) und sofort nach
  einer Offline-Buchung.
- Vorgänge werden strikt nach `sequenceNo` verarbeitet; eine spätere Buchung
  wird nicht vor einer offenen früheren übertragen.
- Der Server empfängt einen Batch (`/terminal/sync/batch`), prüft
  Gerätefreigabe, Idempotenz über Operation-ID und Sync-Receipts und antwortet
  je Operation.
- Erfolgreiche/duplikate Operationen werden entfernt; der Serverbeleg ist der
  Nachweis.

### Ergebnisse und Behandlung

| Serverantwort | Verhalten |
|---|---|
| `accepted` / `duplicate` | Operation wird entfernt; Serverreceipt ist Nachweis |
| 408/429/5xx | bleibt `pending`, Retry mit Backoff |
| deterministische Ablehnung (400/403/409/422) | wird `rejected` mit Serverantwort aufbewahrt (7 Tage), Grund wird am Terminal angezeigt, nicht erneut gesendet |
| Gerät gesperrt/widerrufen (401–403) | wird nicht eingereiht; Terminal zeigt Status |
| Offline/Netzwerk | bleibt `pending`, späterer Versuch |

<div class="warning">
<b>Kein stilles Akzeptieren:</b> Ein widerrufenes Gerät erhält beim Sync einen
Ablehnungsstatus; offline gesicherte Buchungen werden nicht stillschweigend
akzeptiert. Der Betreiber muss das Gerät sperren/widerrufen und ein Ersatzgerät
registrieren.
</div>

## 8.3 Zeitstempel und Konflikte

Die Client-Zeit wird übernommen, aber der Server setzt die effektive Zeit
und prüft die Schichtzuordnung. Gerätezeit allein ist nicht verbindlich.
Der Server schützt Doppelscans und Zustandsübergänge. Wenn zwei Geräte
dieselbe Person/ denselben Ausweis nutzen, kann es zu Konflikten kommen; die
Anwendung ordnet über Gerät, Ausweis, Zeit und Schicht. Eine manuelle
Korrektur ist nur mit Berechtigung und Grund möglich.

<div class="hint">
<b>Zeitzone:</b> Die Anwendung verwendet die Server-/Anwendungseinstellung für
Anzeige und Planung; das Terminal überträgt Zeitstempel. Prüfen Sie bei
Mehr-Zeitzonen-Betrieb die Konfiguration, damit Schichten und Buchungen
nicht um einen Tag verschoben werden.
</div>

## 8.4 Verbindung wiederherstellen und Sync prüfen

1. Prüfen Sie am Terminal die Chips **Server/Gerät/Sync** und die Meldung
   „ausstehend“/„Konflikte“.
2. Stellen Sie Netzwerk/Proxy/Wi-Fi her, öffnen Sie die Server-URL im Browser
   bzw. prüfen Sie `GET /api/health`.
3. Starten Sie die App neu oder warten Sie auf den automatischen Sync.
4. Prüfen Sie in der Webverwaltung **Buchungsereignisse** und
   **Zeitkorrekturen**; die Buchung sollte erscheinen.
5. Prüfen Sie den Gerätestatus (active/blocked/revoked) und die letzte
   Synchronisation.
6. Bei weiterhin offenen Vorgängen: Details/Verlauf, Fehlercode, Geräte-
   status, App-Version und Zeitpunkt sammeln; Support informieren.

### Typische Sync-Probleme

| Symptom | Mögliche Ursache | Erste Schritte |
|---|---|---|
| „ausstehend“ bleibt | kein Netzwerk, Server nicht erreichbar, Auth fehlt | Netzwerk/URL/TLS, Terminal neustart |
| „Konflikte“ | Zustand/Doppelscan/Schicht | Vorgang prüfen, ggf. Korrektur/Nachbuchung |
| Ablehnung mit Grund | deterministische Validierung | Grund lesen, Daten korrigieren, erneut buchen |
| Buchung fehlt in Web | Sync noch nicht fertig, falscher Mitarbeiter/Objekt | Sync abwarten, Filter/Ansicht prüfen |
| Gerät nicht synchronisierend | gesperrt/widerrufen | Freigabe/Ersatzgerät |

## 8.5 Backups und Wiederherstellung

Das Repository enthält `scripts/backup.sh` und `scripts/restore.sh`. Das Backup
erzeugt eine komprimierte SQL-Datei und löscht Dateien älter als 14 Tage
(je nach Implementierung). Empfohlen: täglicher Backup, verschlüsselte
Offsite-Kopie, regelmäßiger Restore-Test.

### Backup

```sh
./scripts/backup.sh
```

### Restore

```sh
./scripts/restore.sh backups/wachtwerk-YYYYMMDD-HHMMSS.sql.gz
```

Der Restore verlangt eine Bestätigung mit `JA`. Vorher testen – ein ungetestetes
Backup ist kein Backup. Prüfen Sie, dass die Zielumgebung auf dieselbe
Datenbank-/Migrationsstruktur kommt und dass Anwendungsdaten nach dem Restore
konsistent sind. Die Sicherung umfasst die Datenbank; Secrets/Keys sind
getrennt zu behandeln. SMTP-Passwörter sind verschlüsselt gespeichert; ein
Restore kann sie je nach Modell nicht automatisch im Klartext verfügbar machen.

<div class="warning">
<b>Backup ist keine Garantie:</b> Prüfen Sie Regelmäßigkeit, Verschlüsselung,
Aufbewahrung und Restore. Bei Personaldaten gelten Lösch- und
Vertraulichkeitsanforderungen. Verwalten Sie Backups zugriffsbeschränkt.
</div>

## 8.6 Datenverwaltung und Aufbewahrung

Der Betreiber bestimmt Löschfristen, Aufbewahrung und Zugriffe. Wachtwerk
bietet Verwaltungsfunktionen (Konten deaktivieren, Geräte sperren/widerrufen,
Ausweise sperren/löschen), aber keine automatische echte „Löschung aller
Kopien“; Backups können historische Daten enthalten, bis sie nach der
eigenen Aufbewahrung gelöscht werden. Prüfen Sie VVT/AVV, Löschkonzept und
die Rechte der Beschäftigten mit Ihrer Datenschutzverantwortung.

Die Anwendung erfasst bei Bedarf Änderungsprotokolle und Geräteereignisse.
Diese sind für Nachvollziehbarkeit wichtig und sollten nicht willkürlich
gelöscht werden. Gesundheitsdaten werden nicht erfasst; Krankmeldungen sind
Art/Zeitraum.

## 8.7 Grenzen der Synchronisierung

- Mehrtägige Offline-Szenarien sind durch Quelltext-Tests abgedeckt, nicht
  im Betrieb auf jeder Hardware belegt. Ein positiver E2E-Nachweis auf echter
  Hardware kann offen sein.
- Ein Gerät, das über längere Zeit ohne Sync genutzt wird, kann eine große
  Warteschlange erzeugen; die Verarbeitung ist sequenziell und kann daher
  dauern.
- Wenn der Server während der Offline-Zeit das Gerät sperrt oder widerruft,
  werden Buchungen nicht akzeptiert.
- Das Terminal ist kein Ersatz für eine vollständige Wartung der Serverdaten;
  bei Datenverlust im Server ist ein Restore erforderlich.

<div class="page-break"></div>

# 9 Einstellungen

## 9.1 Zweck und Zugriff

**Einstellungen** pflegt Unternehmensdaten für Impressum, Datenschutz,
Seitenkopf/PDF-Kopf und den E-Mail-Versand (Domain/SMTP). Der Bereich ist
nur für Geschäftsführung und Administrator freigegeben; andere Rollen werden
nicht zu diesem Bereich geleitet. Die Einstellungen werden serverseitig
gespeichert; sensibliche SMTP-Daten sind verschlüsselt.

<figure>
<img src="WWP-NFC-Screenshots/10-einstellungen.png" alt="Einstellungen">
<figcaption>Abbild 16: Einstellungen mit Unternehmensdaten, Domain/
E-Mail-Versand und Hinweisen zu Pflichtfeldern.</figcaption>
</figure>

## 9.2 Unternehmensdaten

Der Bereich „Unternehmen“ enthält Angaben für die rechtlichen Dokumente und
die Präsentation:

- Firmierung/Anschrift: Firmenname, Rechtsform, Straße/Hausnummer, PLZ, Ort,
  Land.
- Kontakt: Telefon, E-Mail, Website.
- Vertretung/Register: Geschäftsführung/Inhaber, Registergericht,
  Registernummer, USt-IdNr.
- Sicherheitsgewerbe: Erlaubnisbehörde, Aktenzeichen, IHK, Versicherer,
  Versicherungsanschrift, räumlicher Geltungsbereich.
- Firmenlogo: PNG/JPG/WebP/SVG, wird auf max. 360 × 140 px verkleinert und
  im Firmenprofil gespeichert; erscheint oben rechts in Dienstplänen/PDF.

Pflichtfelder sind mit `*` markiert. Fehlen Pflichtangaben, erscheinen in
Impressum/Datenschutz Platzhalter; die Anwendung meldet die Anzahl der
fehlenden Pflichtangaben. Prüfen Sie die Angaben nach dem Speichern in den
rechtlichen Seiten.

### Auswirkungen

- Firmenname/Anschrift erscheinen in Footer, Impressum, Datenschutz und
  ggf. Dokumenten.
- Das Logo erscheint in Dienstplänen/PDF-Druck, sofern die jeweilige
  Darstellung es verwendet.
- Änderungen können bereits erzeugte Dokumente nicht rückwirkend ändern;
  erzeugen Sie PDF/Matrizen nach der Korrektur neu.

## 9.3 Domain & E-Mail-Versand

Der Bereich „Domain & E-Mail-Versand“ enthält:

- **Öffentliche Adresse:** vollständige Adresse mit `https://`, z. B.
  `https://dienstplan.deine-firma.de`. Leer lassen, solange keine Domain
  steht; sie wird für Origin-Schutz/Links genutzt.
- **SMTP-Server, Port, Benutzer, Passwort, Absenderadresse, Absendername.**
  Bei Port 465 kann „Implizites TLS“ aktiviert werden; für 587 ist STARTTLS
  automatisiert, TLS dort i. d. R. ausgeschaltet.
- **Testmail senden:** prüft den Versand; der Eingang muss im Postfach
  angekommen sein.
- **Gespeichertes Passwort löschen:** entfernt das gespeicherte SMTP-Passwort;
  danach kann kein Versand mehr erfolgen, bis es erneut eingetragen wird.

Die SMTP-Daten werden serverseitig gespeichert; das Passwort wird mit
AES-256-GCM verschlüsselt und nicht im Browser zurückgegeben. E-Mail-
Schaltflächen erscheinen erst, wenn SMTP konfiguriert ist. Die App unterstützt
keinen Mailversand ohne konfigurierten Server/Absender.

### Auswirkungen und Empfehlungen

- Öffentliche Adresse: erst eintragen, wenn DNS/TLS passt; sonst können
  Links/Origin-Prüfungen fehlschlagen.
- SMTP: Verwendung eines dedizierten Accounts/Apps, starke Zugangsdaten,
  TLS, minimale Berechtigungen; Passwort nicht im Klartext in Tickets.
- Testmail nach jeder Änderung senden und impachen.
- Nach dem Absenden der Domain prüfen, ob HTTPS/Zertifikat und Erreichbarkeit
  stimmen; danach echte Stammdaten/Konten anlegen.

## 9.4 Server-Einstellungen und weiter

Der Bereich enthält zusätzlich Server-Einstellungen (z. B. Testmail über
Server, Löschen des gespeicherten SMTP-Passworts). Je nach Version können
Felder/Buttons abweichen. Prüfen Sie die sichtbaren Beschriftungen; die
Anwendung erklärt die Wirkung in den Hilfetexten.

### Empfohlene Vorgehensweise

1. Unternehmensdaten vollständig und korrekt pflegen; Pflichtfelder prüfen.
2. Logo in empfohlener Größe/Format hochladen; Vorschaubild prüfen.
3. Domain eintragen, DNS/TLS testen.
4. SMTP-Zugang eintragen, Testmail senden und im Postfach bestätigen.
5. Bei Änderungen erneut testen; betroffene Dokumente neu erzeugen.
6. Zugriffsrechte auf Einstellungen eng halten (nur Management/Admin).

<div class="warning">
<b>Keine Geheimnisse in Screenshots/Anleitungen:</b> SMTP-Passwörter, TOTP-
Secrets, Schlüssel und Session-Tokens dürfen nicht in Screenshots, Tickets
oder dem Quelltext sichtbar sein. In der Testanlage wurden keine echten
Geheimnisse verwendet; das ist keine Aussage über die Produktivumgebung.
</div>

<div class="page-break"></div>
# 10 Fehlersuche und Problemlösungen

## 10.1 Vorgehen bei Problemen

Bevor Sie einen Fall melden, klären Sie:

1. **Was genau** passiert (Aktion, Ansicht, Zeitpunkt, Meldung)?
2. **Wer** ist betroffen (Konto/Rolle, Gerät, Objekt, Mitarbeiter)?
3. **Seit wann** und **nach was** (Update, Netzwerkänderung, neue Schicht)?
4. **Reproduktion:** Schritt für Schritt, möglichst auf einem zweiten
   Gerät/Browser.
5. **Screenshots/Details:** Meldung, Geräte-ID, App-Version, Zeitstempel,
   Objekt, ggf. Browser-Konsole (ohne Passwörter/Tokens).

Notieren Sie keine Passwörter, TOTP-Secrets oder Session-Tokens im Support-
Ticket. Ein Screenshot kann Felder enthalten; prüfen Sie vorher, was sichtbar
ist, und blenden Sie sensitive Daten aus.

## 10.2 Anmeldung und TOTP

### Problem: „E-Mail oder Passwort falsch“

**Beschreibung:** Die Anmeldung wird abgelehnt.
**Mögliche Ursache:** falsche E-Mail/Passwort, Konto deaktiviert, Tippfehler,
verschlüsseltes Tastaturlayout, falsche URL (anderes System).
**Lösung:** E-Mail/Passwort prüfen, Caps Lock/Schema prüfen, Konto-Status
mit Administrator vergleichen, korrekte URL/Unterpfad verwenden. Bei neuem
Passwort: vorgesehenes Reset-/Admin-Verfahren, nicht mehrere Fehlversuche
raten.
**Support:** Wenn das Konto aktiv und das Passwort sicher ist, aber die
Anmeldung weiterhin scheitert.

### Problem: TOTP-Code ungültig / Konto gesperrt

**Beschreibung:** Der 6-stellige Code wird nicht akzeptiert; nach fünf Fehlern
15-Minuten-Sperre.
**Mögliche Ursache:** Authenticator-Zeitabweichung, falsches Secret, alter
Code/Replay, Gerätezeitzone.
**Lösung:** App-Zeit automatisch-Sync, nächsten Code verwenden, Secret
erneut vergleichen, 15 Minuten warten. Bei verlorenem Authenticator:
Notfallprozedur/Administrator; keine verdächtigen „Code-Rates“.
**Support:** Bei wiederholtem Fehler trotz korrekter Zeit/App und nach
Sperre.

### Problem: Anmeldeseite lädt nicht / 404

**Beschreibung:** Seite erreichbar? Fehlerseite, Timeout, HTTPS-Fehler.
**Mögliche Ursache:** falsche URL/Unterpfad, TLS/DNS, Server aus, Proxy,
Cookie-Probleme.
**Lösung:** URL/Unterpfad prüfen, andere Leitung/Browser, Cron/Proxy-Logs,
`/api/health` prüfen (falls zugänglich), lösliche Cookies/Cache testen.
**Support:** Bei Serverausfall/TLS-/DNS-Problem mit Zeitpunkt und URL.

## 10.3 Dienstplanung und Personal

### Problem: Zelle bleibt leer / Schicht wird nicht gespeichert

**Beschreibung:** Klick auf eine Zelle oder „Dienst anlegen“ führt nicht zur
gewünschten Besetzung.
**Mögliche Ursache:** Pflichtfeld fehlt, Objekt/Mitarbeiter nicht zugewiesen,
Konflikt (Doppelbelegung/Abwesenheit), ohne Rechts-/Bereichszugriff.
**Lösung:** Dialog erneut öffnen, Pflichtfelder/Objekt/Person prüfen,
Konfliktmeldung lesen, ggf. anderes Zeitfenster/Vertretung. Prüfen, ob der
Monat/Objekt korrekt ausgewählt ist.
**Support:** Wenn die Fehlermeldung keinen konkreten Grund nennt und die
Eingaben korrekt sind.

### Problem: Konflikt bei Speichern

**Beschreibung:** Doppelbelegung, Abwesenheit oder Objektzuweisung wird
gemeldet.
**Mögliche Ursache:** Mitarbeiter ist bereits gleichzeitig/ein anderem Objekt
verplant, ist abwesend, nicht zugewiesen oder Status nicht aktiv.
**Lösung:** Meldung lesen, eine der Schichten verschieben/entfernen,
Abwesenheit/Vertretung prüfen, Objektzuweisung ergänzen. Nach Speichern
die Matrix aktualisieren.
**Support:** Nur bei unklarem Konflikt oder falsch meldender Datenlage.

### Problem: „Stammdienste übernehmen“ erzeugt unerwünschte Schichten

**Beschreibung:** Die Monatsgeneration legt Schichten nach den Objekt-
schichtmodellen an.
**Mögliche Ursache:** Schichtmodelle/Objektkonfiguration, bereits vorhandene
Schichten, Monat/Objekt.
**Lösung:** Vor dem Ausführen Objekt/Modelle/Monat prüfen; Ergebnis
übersichtlich prüfen und unerwünschte Schichten gezielt löschen (mit Grund).
Der Befehl ist keine automatische Optimalplanung.
**Support:** Bei wiederholten unerwünschten Generationen trotz korrekter
Konfiguration.

## 10.4 Geräte und Registrierung

### Problem: Terminal erscheint nicht als pending

**Beschreibung:** Nach „Sicher registrieren“ ist das Gerät nicht in der
Webverwaltung sichtbar.
**Mögliche Ursache:** falsche Server-URL/Unterpfad, TLS-/Netzwerkproblem,
Registrierung abgelehnt, Rate-Limit, App-Update, falsche Geräte-ID.
**Lösung:** App-/Server-Log und URL prüfen, Terminal neu starten/erneut
registrieren, Router/Limit abwarten, Gerätedetails/Verlauf prüfen. Die
Registrierung ist mit Geräte-Schlüssel gebunden; ein Neustart kann die
Registrierung nicht einfach „neu starten“, wenn die Identität erhalten bleibt.
**Support:** Bei fehlender Registrierung trotz korrekter URL/Netz und nach
erneutem Versuch.

### Problem: Gerät bleibt pending / kann nicht aktiviert werden

**Beschreibung:** Freigabe erfolgt, Status bleibt pending/gesperrt.
**Mögliche Ursache:** fehlende Objektzuordnung, fehlende Rechte, bereits
gesperrt/widerrufen, serverseitige Prüfung.
**Lösung:** Objekt im Freigadialog wählen, Rolle/Rechte prüfen, Status in
Details/Verlauf lesen, ggf. erneut freigeben/aktivieren. Ein widerrufenes
Gerät ist endgültig; Ersatzgerät.
**Support:** Bei Statusfehlern trotz Freigabe/Aktivierung und korrekten
Rechten.

### Problem: Gerät „offline“

**Beschreibung:** Verbindung online/offline fehlt oder Sync hängt.
**Mögliche Ursache:** WLAN/LTE, Proxy/Firewall, Server, App im Hintergrund,
Flugmodus, Zertifikat.
**Lösung:** Netzwerk am Terminal prüfen, Server-/api/health aus dem Netz,
Terminal/App neu starten, Sync abwarten, Geräteliste/letzte Synchronisation
prüfen. „Offline“ allein ist kein Fehler, wenn die Buchung lokal gesichert
wird.
**Support:** Bei dauerhaftem Offline trotz Netz oder wenn Sync-Fehler
wiederholt auftreten.

## 10.5 NFC und Buchungen

### Problem: Ausweis wird nicht gelesen

**Beschreibung:** Keine Reaktion, keine Meldung, Buchung nicht möglich.
**Mögliche Ursache:** NFC aus, Tag nicht im Feld, falsche Seite/Position,
defekter Tag, App im falschen Zustand.
**Lösung:** NFC aktivieren, Tag an die vorgesehene Rückseite halten, kurz
warten, App/Terminal neu starten, anderen Tag/Ausweis testen. Prüfen, ob
ein Aktionsbutton (Kommen/Gehen/Pause) gewählt ist.
**Support:** Wenn mehrere Tags/Geräte nicht funktionieren oder Fehlercodes
im Terminal erscheinen.

### Problem: „Unbekannter Ausweis“ / Tag nicht registriert

**Beschreibung:** Terminal erkennt die UID, aber es gibt keine Zuordnung.
**Mögliche Ursache:** Tag nicht registriert, UID falsch, Tag gesperrt,
fremder Ausweis.
**Lösung:** Scan-Log/UID prüfen, Tag in Zeiterfassung registrieren oder
bestehendem Mitarbeiter zuweisen, Status/Ausweis prüfen. Bei Kopie/Verlust:
ausgeführter Tag sperren, ggf. neuen Tag ausgeben.
**Support:** Bei wiederholten unbekannten Scans oder Verdacht auf Missbrauch.

### Problem: Keine passende Schicht / „keine gültige Dienstplanzuordnung“

**Beschreibung:** Der Server verweigert die Buchung, weil keine passende
Schicht/Planung besteht.
**Mögliche Ursache:** Datum/Objekt/Mitarbeiter nicht geplant, Zeit außer
Schicht, Planung geändert, Vertretung fehlt.
**Lösung:** Dienstplan/Datum/Objekt prüfen, ggf. Schicht anlegen oder
Nachbuchung mit Grund. Die Nachbuchung ist eine bewusste Ausnahme und wird
im Audit-Log festgehalten.
**Support:** Bei wiederholter Vermutung, dass die Planung falsch ist, aber
die Anwendung keinen Grund zeigt.

### Problem: Doppelte Buchung / Doppelscan

**Beschreibung:** Zwei Meldungen/Ereignisse für denselben Scan.
**Mögliche Ursache:** Ausweis gehalten, Reader liefert mehrere Reads, manuell
erneut gescannt.
**Lösung:** Kurz warten (10-Sekunden-Schutz), nicht erneut buchen. Prüfen,
ob ein Ereignis vorliegt; bei echtem Fehler Korrektur/Nachbuchung mit Grund.
**Support:** Bei Doppelbuchungen trotz Wartezeit.

## 10.6 Offline und Synchronisierung

### Problem: Buchung bleibt „ausstehend“

**Beschreibung:** Terminal zeigt offline/ausstehend; Web zeigt keine Buchung.
**Mögliche Ursache:** kein Netzwerk, Server nicht erreichbar, Auth/Challenge,
Gerät gesperrt, Warteschlange.
**Lösung:** Netzwerk/Proxy/TLS prüfen, Terminal/App neu starten, Sync
abwarten, Gerätestatus/letzte Synchronisation prüfen, Web-Buchungsliste
aktualisieren. Der Vorgang wird nach `sequenceNo` verarbeitet; frühe Vorgänge
dürfen nicht übersprungen werden.
**Support:** Bei dauerhaftem Offenbleiben trotz Netz und nach mehreren
Sync-Versuchen; Fehlercode/Operation-Id notieren.

### Problem: Konflikt oder Ablehnung mit Grund

**Beschreibung:** Sync/Ablehnung mit Code/Grund.
**Mögliche Ursache:** deterministische Validierung, Zustand, Schicht, gesperrtes
Gerät, ältere App/Schema.
**Lösung:** Grund/Meldung lesen, betroffenen Vorgang/Event prüfen, Daten
korrigieren, ggf. Korrektur/Nachbuchung. `rejected` wird 7 Tage aufbewahrt;
nicht automatisch erneut senden. Bei gesperrtem Gerät: Freigabe/Ersatz.
**Support:** Wenn der Grund nicht zur gewünschten Aktion passt oder die
Korrektur nicht möglich ist.

### Problem: Zeitstempel/Tag falsch

**Beschreibung:** Buchung erscheint an falschem Datum/Zeit oder zu einem
anderen Objekt.
**Mögliche Ursache:** Gerätezeit, Zeitzone, Client/Server, Schichtgrenze,
Tagzuordnung.
**Lösung:** Geräte-/Serverzeit und Zeitzone prüfen, Tag/Objekt/Mitarbeiter
prüfen, Korrektur mit Grund. Serverzeit ist maßgeblich; die Clientzeit
allein entscheidet nicht.
**Support:** Bei systematischen Verschiebungen über mehrere Geräte.

## 10.7 Zeitkonten und Korrekturen

### Problem: Zeitkonto nicht vorhanden/ungleich

**Beschreibung:** MonatsSoll/Überstunden/Urlaubssaldo fehlen oder sind
falsch.
**Mögliche Ursache:** Konto nicht gepflegt, Stichtag alte, manuelle Änderung,
Planung vs. Ist.
**Lösung:** Zeitkonto für den Mitarbeiter pflegen, Soll in Minuten,
Überstunden/Urlaub in Minuten/Tagen, Stichtag prüfen. Planstunden sind
keine automatische Abrechnung. Prüfen, ob die Anzeige den richtigen
Mitarbeiter/zeitlichen Bereich zeigt.
**Support:** Bei widersprüchlichen Konten oder fehlenden Daten nach
Prüfung.

### Problem: Korrektur nicht freigegeben/Status ändert sich nicht

**Beschreibung:** Antrag bleibt pending oder Entscheidung wirkt nicht.
**Mögliche Ursache:** fehlende Rechte, falsches Event, noch nicht gespeicherte
Entscheidung, Sync/Update.
**Lösung:** Antrag/Event öffnen, Grund/gewünschte Zeit prüfen, mit
berechtigter Rolle freigeben/ablehnen, Ansicht aktualisieren. Das Original-
Event bleibt unverändert; die Korrektur ist ein eigener Datensatz.
**Support:** Bei Statusfehler trotz Entscheidung und Berechtigung.

## 10.8 E-Mail und Einstellungen

### Problem: Testmail wird nicht gesendet/ankommt nicht

**Beschreibung:** SMTP-Konfiguration, Testmail, Versand.
**Mögliche Ursache:** falscher Server/Port/Benutzer/Passwort, TLS/STARTTLS,
Absender/SPF/DKIM, Spamfilter, Netzwerk/Provider.
**Lösung:** Einstellungen erneut prüfen, Testmail senden, Provider-/Postfach-
Eingang/Spam prüfen, TLS-Einstellung (465 vs. 587) passend machen, Passwort
aktualisieren. Nach Änderung erneut testen. Das SMTP-Passwort ist verschlüsselt;
das Löschen entfernt es.
**Support:** Bei providerseitiger Ablehnung/keinem Eingang trotz korrekter
Daten mit Provider-Fehlermeldung.

### Problem: Einstellungen nicht sichtbar/Speichern schlägt fehl

**Beschreibung:** Menü fehlt oder Speichern wird abgelehnt.
**Mögliche Ursache:** Rolle/Rechte, Pflichtfeld/Format, Feldlänge, TLS/Origin,
Serverfehler.
**Lösung:** Rolle/Bereich prüfen, Pflichtfelder/Formate prüfen, erneut
speichern, Browser/Cache testen. Für Domain/Origin die gespeicherte Adresse
und DNS prüfen.
**Support:** Bei Serverfehler/Validation ohne konkreten Grund.

## 10.9 Daten, Backup und Wiederherstellung

### Problem: Nach Restore fehlen Daten / Anwendung funktioniert nicht

**Beschreibung:** Restore durchgeführt, aber Daten/Version/Berechtigungen
stimmen nicht.
**Mögliche Ursache:** falsche Datei/Datenbank, Migration/Version, Umgebung,
Berechtigungen, teilweiser Restore.
**Lösung:** Backup-/Restore-Log prüfen, Ziel-DB/Schema/Version, Anwendungs-
umgebung, migrieren/starten, Testfenster. Restore vorher auf Testsystem;
nicht ohne Backup in Produktion.
**Support:** Bei inkonsistentem Restore/Version mit Logs und Backup-Hash.

### Problem: Daten gelöscht/versehentlich geändert

**Beschreibung:** Eintrag fehlt oder ist geändert.
**Mögliche Ursache:** manuelle Aktion, falscher Benutzer, Restore, Sync.
**Lösung:** Änderungsprotokoll/Verlauf prüfen, wer/wann/was, Backup/Revert
je nach Prozess. Historie/Audits erhalten; Löschungen nicht rückwirkend
„harmlos“ behandeln.
**Support:** Bei Personen-/Schadensfall, Beweisbedarf und Datenverlust.

## 10.10 Wann Support kontaktiert werden sollte

Kontaktieren Sie den Support, wenn:

- eine Sicherheitsvoraussetzung nicht erfüllt ist (verlorenes Gerät,
  Kompromittierung, unbekannter Zugriff, Ausweis/Tag kopiert),
- Daten verloren gehen oder inkonsistent sind,
- ein Terminal dauerhaft nicht synchronisiert/gebucht,
- eine Freigabe/Aktivierung/Sperre nicht wirkt,
- eine Notfallprozedur erforderlich ist,
- die Anwendung nach einem Update/Backup/Restore nicht betriebsbereit ist.

Bei akuter Gefahr für Personen/Gefahrenlage gilt zuerst die
Notfall-/Polizei-/Dienstabteilung; der Support ersetzt keine operative
Notfallkette.

<div class="page-break"></div>

# 11 Sicherheit und Datenschutz

## 11.1 Sicherheitskonzept

Wachtwerk Pro setzt mehrere Schutzebenen ein:

- **Transport:** HTTPS/TLS; Gerätekommunikation in Produktion erfordert TLS.
- **Sitzungen:** serverseitige Sitzungen, HttpOnly-Cookie, CSRF-Schutz,
  Same-Origin-Prüfung, Ablauf.
- **Authentifizierung:** lokale Konten mit scrypt-Passworthash und Pflicht-
  TOTP; Login-/TOTP-Rate-Limits und Sperren.
- **Berechtigungen:** rollen- und objektbezogene Prüfung serverseitig;
  UI-Blenden sind nur Zusatz.
- **Geräte:** Geräteidentität, Challenge-Response, signierte Requests,
  Statusmodell, optional Key Attestation.
- **Integrität:** Idempotenz über Operation-IDs, Sync-Receipts, Row-Locks,
  Zustandsübergänge, transaktionale Buchungen.
- **Nachvollziehbarkeit:** Audit-/Geräteereignisse, Korrekturen, Änderungsprotokoll
  (je nach Bereich).
- **Daten:** Verschlüsselung von SMTP-Passwörtern (AES-256-GCM), keine
  Klartext-Secrets in der UI; weitere Verschlüsselung/At-rest hängt von der
  Infrastruktur ab.

<div class="warning">
<b>Keine unbelegten Versprechen:</b> Diese Anleitung behauptet keine
Zertifizierungen, keine Garantie auf unüberwindbare Sicherheit und keine
vollständige Schutzwirkung in allen Betriebsmoden. Die Maßnahmen reduzieren
Risiken; Betrieb, Betreiber, Geräte, Netz und Mensch bleiben Teil der
Sicherheitskette.
</div>

## 11.2 Geräteidentität und Attestation

- Der Geräteschlüssel liegt im Android Keystore; der private Schlüssel verlässt
  das Gerät nicht.
- Registrierung über Challenge-Response; jede Anfrage wird signiert und an
  Methode/Pfad/Body-Hash gebunden.
- Key Attestation kann die Kette bis zu gepinnten Roots, Gültigkeit,
  Challenge, App-Bindung, Verified Boot und Gerätesperre prüfen. Nicht
  prüfbare Ketten werden nicht als „verified“ akzeptiert.
- Ohne gültige Attestation bleibt die Sicherheitsstufe „unknown“/
  „not_provided“. Das ist ehrlicher als eine scheinbare Hardwaregarantie.
- Die Signatur-Digest-Prüfung ist nur mit gesetztem
  `ANDROID_SIGNING_SHA256` aktiv; ohne diesen Wert ist die App-Signatur-
  Bindung nicht vollständig geprüft. Prüfen Sie die Betriebsregel.

## 11.3 NFC-Tags und Grenzen

- Standard-Tags sind UID-basiert und kopierbar; die UID ist kein kryptografischer
  Beweis. Schutz: Bindung an Gerät/Objekt/Mitarbeiter/Schicht, Zustand,
  Doppelscan-Schutz, Serverprüfung.
- Sichere Tags verwenden Challenge/Proof; sie erfordern reale Hardwareabnahme
  und eine funktionierende Implementierung. Die App dokumentiert die
  Sicherheitsgrenze im Tag-Registrierungsdialog.
- Verlorene/gesehene Tags: sperren, ggf. neuen Tag ausstellen; bei Verdacht
  auf Kompromittierung Geräte/Accounts prüfen.
- Der Scan-Log ist ein Nachweis, kein Ersatz für Authentifizierung.

## 11.4 Datenschutz und Rollen

- Verantwortlich für Beschäftigten-/Kunden-/Einsatzdaten ist das einsetzende
  Sicherheitsdienstunternehmen; der Hersteller erhält Daten nur für Support/
  Wartung/Auftragsverarbeitung, soweit erforderlich.
- Rollen und Objektbereiche begrenzen den Zugriff; Mitarbeitende sehen
  ihre eigenen Daten. Objektleitungen sehen ihre Objekte/Vertretung.
- Gesundheitsdaten werden nicht erfasst; Krankmeldungen sind nur Art/Zeitraum.
- Die Anwendung verwendet laut Herstellerangaben keine Analyse-/Tracking-
  Dienste; externe Verbindungen insbesondere für SMTP. Schriftarten werden
  lokal ausgeliefert. Prüfen Sie die tatsächliche Deployment-Konfiguration.
- Löschkonzept, Aufbewahrung, Auftragsverarbeitung, Betriebsrat/§ 87 BetrVG
  und Betroffenenrechte sind Betreiberpflichten. Der Hersteller liefert
  Dokumentation/Software, ersetzt aber keine rechtliche Prüfung.

## 11.5 Betrieb und Instandhaltung

- Halten Sie Server, App, Abhängigkeiten und Terminals aktuell; patchen Sie
  Sicherheitslücken. Backups vor Updates, Restore-Test.
- Schlüssel/Secrets: starke `SETTINGS_SECRET`, DB-Passwörter, SMTP-Passwort;
  Zugriff einschränken, Logs prüfen, keine Secrets in Tickets/Screenshots.
- Überwachen Sie Login-Fehler, Geräte-Status, Sync-Fehler, Speicherplatz und
  TLS. Dokumentieren Sie Notfallzugänge und Verantwortlichkeiten.
- Testen Sie Wiederherstellung und Geräte-Verlustfälle regelmäßig.

## 11.6 Bekannte Grenzen und nicht vorhandene Funktionen

- Kein SSO/OIDC, kein Mandantenbetrieb, keine Lohnabrechnung.
- Keine automatische Qualifikations-/Nachweisprüfung; Objektqualifikationen
  sind Soll-Profil.
- Standard-NFC-Tags sind kopierbar; sichere Tags erfordern Hardwareabnahme.
- Attestation-E2E auf echter Hardware/Gogle-Kette kann offen sein; die
  Implementierung prüft Ketten, aber ein positiver Hardware-Nachweis steht
  ggf. aus.
- Mehrtägige Offline-E2E-Tests auf Hardware können offen sein; Quelltext-/
  Unit-Tests decken Reihenfolge/Ablehnung ab.
- Die App ist keine Voll-ERP-/Lohnsoftware und ersetzt keine Fachsysteme.

<div class="page-break"></div>

# 12 Häufig gestellte Fragen (FAQ)

**Ist Wachtwerk Pro eine Lohnabrechnung?**
Nein. Es bietet Planstunden, Besetzung und serverseitig bestätigte
Zeiterfassung; Abrechnung/Löhne sind nicht Teil der Software.

**Brauche ich für jeden Mitarbeiter ein Konto?**
Für persönliche Dienstpläne/Anträge/Zeiterfassung ist eine Verknüpfung mit
einem Mitarbeiterprofil bzw. Konto sinnvoll/vorgesehen. Reine Planungs-
beteiligte können je nach Rolle ohne eigenes Mitarbeiterkonto verwaltet werden;
die genaue Anforderung hängt vom Workflow ab.

**Warum ist TOTP Pflicht?**
Die Anwendung verwendet lokale Konten mit zusätzlichem Faktor. TOTP reduziert
das Risiko bei kompromittierten Passwörtern. Es gibt in dieser Version keine
SSO/OIDC-Lösung.

**Kann ich das Terminal ohne Internet nutzen?**
Ja, Buchungen können lokal gesichert und später synchronisiert werden. Der
Server bleibt maßgeblich; gesperrte/widerrufene Geräte erhalten keine
stillen Akzeptanzen. Die Warteschlange ist sequenziell.

**Wo werden Kommen/Gehen gemacht?**
Normalerweise am Android-Terminal per NFC. Die Webverwaltung zeigt die
Ergebnisse und erlaubt Nachschreibungen/Korrekturen mit Rechten/Grund.

**Kann ein Mitarbeiter Geräte oder Ausweise verwalten?**
Nein. Geräte-/Ausweisverwaltung ist der Verwaltung vorbehalten; Mitarbeitende
haben ihre persönlichen Ansichten.

**Warum sieht eine Objektleitung mehr/weiter als zugewiesen?**
Auf eine befristete Krankheitsvertretung oder eine zu breite gespeicherte
Objektberechtigung prüfen. Die Vertretung ist zeitlich/objektbezogen.

**Was passiert bei verlorenem Gerät?**
Gerät sperren/widerrufen, betroffene Ausweise/Accounts prüfen, Ersatzgerät
registrieren. Bei Diebstahl/Kompromittierung: Sofortmaßnahmen und Support;
bei Sicherheitsvorfall allein nicht warten.

**Kann ich Standard-Tags weiter verwenden?**
Ja, technisch. Aber sie sind kopierbar; die Sicherheit liegt in der
Serverprüfung. Für hohe Anforderungen sind sichere Tags/ weitere Kontrollen
sinnvoll.

**Warum steht eine Attestation auf „not_provided“?**
Es wurde keine gültige Attestation-Kette übermittelt/verifiziert. Das ist
eine ehrliche Sicherheitsstufe, keine automatische Hardwaregarantie.

**Kann ich manuell in der Datenbank ändern?**
Nicht als Anwender. Änderungen über die Anwendung; direkte SQL-Eingriffe
zerstören können Prüfungen/Audits/Konsistenz. Datensicherung vorher.

**Wie oft wird synchronisiert?**
WorkManager-periodisch (Konfiguration 15 Minuten) und sofort nach
Offline-Buchungen; die Verarbeitung ist sequenziell.

**Was bedeutet „rejected“ bei Sync?**
Eine deterministische Ablehnung (z. B. 400/409/422). Der Grund wird 7 Tage
aufbewahrt, am Terminal angezeigt und nicht automatisch erneut gesendet.
Daten/Kontext prüfen und ggf. korrigieren.

**Kann ich PDF/CSV in der App erzeugen?**
Ja, je nach Bereich (z. B. Dienstplanung/PDF/CSV, Zeiterfassung/Drucken/
CSV/PDF, Berichte/CSV). Die genauen Aktionen hängen von Rolle und Ansicht ab.

**Warum fehlen E-Mail-Buttons?**
SMTP ist nicht konfiguriert oder der Absender fehlt. Erst nach Eintragung
und Testmail sind Versandfunktionen sichtbar.

**Kann ich mehrere Unternehmen in einer Instanz führen?**
Nein, dieses Setup ist für ein Unternehmen ohne Mandantenfähigkeit gedacht.

**Gibt es eine mobile App für Beschäftigte außerhalb der Android-Terminals?**
Die dokumentierte Terminal-App ist Android. Eine separate iOS-/Beschäftigten-
App ist keine Zusatzannahme; prüfen Sie die aktuelle Produktportfolio-
Aussage.

**Wie erstelle ich ein Backup?**
`./scripts/backup.sh`; Restore mit `./scripts/restore.sh …` und Bestätigung
`JA`. Vorher testen, Aufbewahrung/Offsite/Verschlüsselung planen.

**Was sollte ich im Support-Ticket angeben?**
Was/wann/wo, Konto/Rolle, Gerät/App-Version, Objekt/Mitarbeiter, exakte
Meldung, Schritte, Screenshot ohne Secrets, ggf. Netz-/Serverumgebung.

**Kann der Support mein Passwort oder TOTP-Code ansehen?**
Nein. Geben Sie keine Passwörter/Codes weiter; Support arbeitet mit
sicheren Verfahren/Notfallprozeduren.

<div class="page-break"></div>

# 13 Support und Kontakt

## 13.1 Kontakt

Verwenden Sie ausschließlich die hier geprüften bzw. im Impressum/genannten
Kontaktdaten:

- **ALFA Security Soft**
- Pionierstraße 185, 13589 Berlin, Deutschland
- Telefon: 0176 24957905
- E-Mail: info@alfasecuritysoft.de
- Datenschutz: datenschutz@alfasecuritysoft.de
- Website: https://alfasecuritysoft.de

Für den Betrieb Ihres Unternehmens können die in den Einstellungen gepflegten
Unternehmensangaben (Impressum/Datenschutz) weitere lokale Kontakte enthalten.
Die Software selbst ersetzt keinen Supportvertrag oder eine Notfallvereinbarung.

## 13.2 Was im Support-Ticket gehören sollte

- Ansprechpartner/Firma (falls zutreffend), Konto/E-Mail (ohne Passwort),
  Rolle.
- Produktversion (Web/Android), Betriebssystem/Gerät/App-Version.
- Exakte Meldung/HTTP-Code/Fehlercode, Zeitpunkt (Zeitzone).
- Schritte zur Reproduktion; welche Ansicht/Aktion.
- Betroffene Daten (Objekt/Mitarbeiter/Terminal) ohne sensible Details
  unnötigerweise.
- Screenshots/Debug-Infos ohne Passwörter/TOTP-Secrets/Session-Tokens.
- Umgebung: Server/Docker/Node/PostgreSQL, TLS/Unterpfad, Netzwerk, letzte
  Änderungen/Updates.
- Bei Geräten: Geräte-ID, Objekt, Status, letzte Aktivität, Sync-Ergebnis.

## 13.3 Eskalation und Notfall

- **Sicherheitsvorfall** (Kompromittierung, Diebstahl, unautorisierter Zugriff):
  sofort Sperren/Widerruf, Accounts/Ausweise prüfen, Support/IT informieren;
  bei akuter Gefahr zuerst Notfallkette.
- **Verfügbarkeit/Notfall:** gemäß Betriebsvereinbarung/Eskalationsstufen.
  Die Anwendung bietet keine automatische Notruffunktion; der Betreiber
  muss Notfallkanäle/Verantwortlichkeiten regeln.
- **Datenverlust:** Backup/Restore-Prüfung, Beweise/Logs sichern, Support
  einbinden, bevor weitere Änderungen erfolgen.

## 13.4 Dokumentation und Version

Diese Anleitung steht für Wachtwerk Pro 2.3.0 (Web) / 1.2.0
(Android-Terminal), Stand 20. Dezember 2026. Bei Updates können sich
Menüpunkte, Felder und Verhaltensweisen ändern. Prüfen Sie die Version und
passen Sie die Nutzung an; technische Details sind im Repository/Dokumentations-
ordner des Betriebs hinterlegt.

<div class="hint">
<b>Lizenz/Vertrag:</b> Wachtwerk Pro benötigt nach der vorhandenen
Dokumentation keine Lizenzaktivierung oder einen externen Lizenzserver. Die
Nutzung unterliegt den vertraglichen/gesetzlichen Bedingungen von
Betreiber und Hersteller. Prüfen Sie Ihre konkrete Vereinbarung.
</div>

<div class="page-break"></div>

# Anhang A – Abschlussbericht

## A.1 Untersuchte und dokumentierte Funktionen

Die Untersuchung umfasste das gesamte Web-Repository (Backend, Frontend,
Migrations/Schema, Tests) und die Android-Terminal-Quelle. Dokumentiert sind:

- Anmeldung/TOTP, Sitzung, Rollen und Berechtigungen.
- Oberfläche, Navigation, responsive Ansichten, Leitfaden/Rechtstexte.
- Dienstplanung: Monatsmatrix, Schichtmodelle, Stammdienste, einzelne
  Schichten, Konflikte, CSV/PDF, Änderungsprotokoll/Versionen.
- Personal: Stammdaten, Qualifikationen, Objektzuweisungen, zeitliche
  Zuweisungen, NFC-Ausweis.
- Kunden/Objekte: Kunden, Objekte, Adressen, Schichtmodelle, Anforderungen.
- Benutzer/Rollen: Konten, Rollen, Status, Mitarbeiterlink, Objektbereiche,
  Krankheitsvertretung.
- Abwesenheiten: Arten, Zeitraum, Anträge, Kalender/Liste, Freigabe/Ablehnung.
- Zeiterfassung: Geräte (Registrierung/Freigabe/Aktivierung/Sperre/
  Widerruf/Details/Verlauf), NFC-Tags (Registrierung/Zuordnung/Sperre/
  Löschen), Scan-Log, Buchungsereignisse, Korrekturen, Zeitkonten.
- Android-Terminal: Einrichtung/Registrierung, Hauptbildschirm, NFC-Scan,
  Kommen/Gehen/Pause, Rückmeldungen, Offline-Queue/Sync.
- Daten/Sync: PostgreSQL/JSONB, lokale Room-Queue, Sequenz/Idempotenz,
  Fehlerfälle, Backups/Restore, Aufbewahrung.
- Einstellungen: Unternehmensdaten, Logo, Domain/SMTP, Testmail,
  Passwortlöschung, Auswirkungen.
- Sicherheit/Datenschutz: Sitzungen/CSRF/Rate-Limits/scrypt/TOTP/TLS,
  Gerätesignatur/Attestation, Tag-Grenzen, Rollen, Betrieb, Grenzen.
- FAQ/Support/Kontakt, Abschlussbericht und Screenshot-Index.

## A.2 Screenshots

An diesem Bericht sind **27 Screenshots** verarbeitet:

- 25 Web-/Mobil-Screenshots in `WWP-NFC-Screenshots/` (Login, Überblick,
  Dienstplanung + Dialog, Personal + Dialog, Kunden/Objekte + Dialog,
  Benutzer + Dialog, Abwesenheiten + Dialog, Berichte, Zeiterfassung +
  Gerätedetails/Freigabe/Tag-Dialog/Nachbuchung/Zeitkonto, persönliche
  Ansichten, Einstellungen, Smartphone-Menü/-Überblick).
- 2 Android-Terminal-Aufnahmen in `WWP-NFC-Screenshots/terminal/`
  (Einrichtung/Registrierung und Betrieb/Device-Status vom Testgerät).

Die Screenshots sind echte Aufnahmen der laufenden Testinstanz bzw. des
Testgeräts mit synthetischen Daten. Es wurden keine erfundenen
Programmoberflächen verwendet. Die vollständige Liste steht in
`WWP-NFC-Dokumentation/SCREENSHOT-INDEX.md`.

## A.3 Kapitel der Anleitung

1 Einführung, 2 Systemvoraussetzungen/Installation, 3 Erster Start/Anmeldung,
4 Benutzeroberfläche, 5 Geräteverwaltung, 6 NFC-Funktionen, 7 Benutzer/Rollen,
8 Daten/Synchronisierung, 9 Einstellungen, 10 Fehlersuche, 11 Sicherheit/
Datenschutz, 12 FAQ, 13 Support/Kontakt, Anhang A Abschlussbericht,
Anhang B Screenshot-Index.

## A.4 Nicht dokumentierte/nicht nachgewiesene Punkte

- Funktionen, die in der Version nicht vorhanden sind (SSO/OIDC, Mandanten,
  Lohnabrechnung, automatische Qualifikationsprüfung, iOS-Terminal), werden
  nicht als verfügbar dargestellt.
- Ein positiver Hardware-Nachweis für Attestation mit echter Google-Kette und
  ein mehr-tägiger Offline-E2E-Test auf echter Hardware können offen sein;
  die Implementierung/Unit-Tests sind vorhanden, der Hardware-Nachweis nicht
  zwingend.
- Exakte Geräteprovisionierung/Kiosk-Lock-Task ist hersteller-/geräte-
  abhängig und nicht vollständig durch die Software garantiert.
- Das Verhalten externer SMTP-Provider/Spamfilter ist nicht garantiert;
  Testmail ist der Prüfpfad.
- Der Abschlussbericht ersetzt keine formelle Produktfreigabe/Prüfung durch
  eine unabhängige Stelle.

## A.5 Prüfung und offene Punkte

Die Anleitung wurde gegen die Implementierung und die vorhandene
Dokumentation geprüft: Menü-/Schaltflächenbezeichnungen, Abläufe, Rollen,
Fehlermeldungen und Screenshot-Textpassung. Das PDF wurde mit WeasyPrint
erzeugt und mit PyMuPDF seitenweise geprüft (Seitenzahl, Text, Bilder,
Layout). Alle Seiten wurden visuell/content-technisch kontrolliert; bei
fehlender Vision-/Credits-Möglichkeit wurden maschinelle Prüfungen (Text,
Bildgrößen, Seitenanzahl, Verweise) und die DOM-/Screenshot-Erzeugung
verwendet.

Offene Punkte/Prüfaufträge:

- Freigabe durch den Betreiber/Security-Review für den produktiven Einsatz.
- Positiver Attestation-/Offline-Hardware-Nachweis, falls vertraglich
  gefordert.
- Test der Dokumentation mit einer frischen Produktionsinstallation ohne
  Testdaten.
- Anpassung, wenn sich Version/Menü/Screenshot-Inhalte ändern.

<div class="page-break"></div>

# Anhang B – Screenshot-Index

| Datei | Bereich | Inhalt | Auflösung | Zweck |
|---|---|---|---|---|
| `01-login.png` | Anmeldung | Anmeldeformular | 1920×1080 | Handbuch |
| `02-ueberblick.png` | Überblick | Dashboard/Kennzahlen | 1920×1080 | Handbuch |
| `03-dienstplanung.png` | Dienstplanung | Monatsmatrix/Filter | 1920×1080 | Handbuch |
| `03a-dienst-anlegen.png` | Dialog | Dienst anlegen | 1920×1080 | Handbuch |
| `04-mitarbeiter.png` | Personal | Personalübersicht | 1920×1080 | Handbuch |
| `04a-mitbeiter-anlegen.png` | Dialog | Mitarbeiter anlegen | 1920×1080 | Handbuch |
| `04b-mein-dienstplan.png` | Mitarbeiter | Persönlicher Dienstplan | 1920×1080 | Handbuch |
| `05-kunden-objekte.png` | Stammdaten | Kunden/Objekte | 1920×1080 | Handbuch |
| `05a-objekt-anlegen.png` | Dialog | Objekt anlegen | 1920×1080 | Handbuch |
| `06-benutzer-rechte.png` | Benutzer | Konten/Rollen/Vertretungen | 1920×1080 | Handbuch |
| `06a-benutzer-anlegen.png` | Dialog | Benutzer anlegen | 1920×1080 | Handbuch |
| `07-abwesenheiten.png` | Abwesenheiten | Kalender/Liste | 1920×1080 | Handbuch |
| `07a-abwesenheit-eintragen.png` | Dialog | Abwesenheit eintragen | 1920×1080 | Handbuch |
| `08-berichte.png` | Berichte | Auswertungen | 1920×1080 | Handbuch |
| `09-zeiterfassung.png` | Zeiterfassung | Geräte/Tags/Buchungen/Korrekturen/Konten | 1920×1080 | Handbuch |
| `09a-geraete-details.png` | Dialog | Gerätedetails | 1920×1080 | Handbuch |
| `09b-gerat-freigeben.png` | Dialog | Gerät freigeben/Objekt | 1920×1080 | Handbuch |
| `09c-nfc-tag-registrieren.png` | Dialog | NFC-Tag registrieren | 1920×1080 | Handbuch |
| `09d-nachbuchung.png` | Dialog | Nachbuchung erfassen | 1920×1080 | Handbuch |
| `09e-zeitkonto.png` | Dialog | Zeitkonto pflegen | 1920×1080 | Handbuch |
| `09f-meine-zeiterfassung.png` | Mitarbeiter | Persönliche Zeiterfassung | 1920×1080 | Handbuch |
| `10-einstellungen.png` | Einstellungen | Unternehmensdaten/Domain/SMTP | 1920×1080 | Handbuch |
| `mobile/01-smartphone-menu.png` | Mobil | Hamburger-Menü | 390×844 | Handbuch |
| `mobile/02-smartphone.png` | Mobil | Smartphone-Überblick | 390×844 | Handbuch |
| `mobile/03-tablet.png` | Tablet | Tablet-Layout (768×1024) | 768×1024 | Handbuch |
| `terminal/terminal-login.png` | Android | Terminal-Einrichtung/Registrierung | Testgerät | Handbuch |
| `terminal/terminal-device-management.png` | Android | Terminal-Betrieb/Device-Status | Testgerät | Handbuch |

<div class="hint">
<b>Hinweis:</b> Die Dateinamen/Anzahl entsprechen dem tatsächlichen Stand.
Falls Sie Screenshots ersetzen, aktualisieren Sie diesen Index und die
Abbildungsnummern in der Anleitung, damit Text und Bild weiterhin passen.
</div>
