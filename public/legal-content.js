/* Rechtliche Texte für Wachtwerk.
   Herstellerangaben: ALFA Security Soft (https://alfasecuritysoft.de/rechtliches/impressum/).
   Unternehmensangaben werden in den Einstellungen gepflegt. */
(() => {
  const ph = (t) => `<span class="ph">[${t}]</span>`;
  const docs = {};

  docs['impressum-hersteller'] = `
    <p class="legal-lead">Angaben zur Anbieterkennzeichnung des Herstellers der Software Wachtwerk gemäß § 5 DDG.</p>
    <h3>Angaben gemäß § 5 DDG</h3>
    <p><strong>ALFA Security Soft</strong><br>
    Inhaber: Alexander Leopold Heubeck-Andree<br>
    Geschäftsbezeichnung: ALFA Security Soft<br>
    Pionierstraße 185<br>
    13589 Berlin<br>
    Deutschland</p>
    <h3>Kontakt</h3>
    <p>Telefon: 0176 24957905<br>
    E-Mail: <a href="mailto:info@alfasecuritysoft.de">info@alfasecuritysoft.de</a><br>
    Website: <a href="https://alfasecuritysoft.de" target="_blank" rel="noopener">https://alfasecuritysoft.de</a></p>
    <h3>Unternehmensform</h3>
    <p>Einzelunternehmen</p>
    <h3>Verantwortlich für den Inhalt nach § 18 Abs. 2 MStV</h3>
    <p>Alexander Leopold Heubeck-Andree<br>Pionierstraße 185<br>13589 Berlin</p>
    <h3>Verbraucherstreitbeilegung</h3>
    <p>Wir sind nicht verpflichtet und nicht bereit, an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle teilzunehmen.</p>
    <h3>Haftung für Inhalte</h3>
    <p>Als Diensteanbieter sind wir gemäß den allgemeinen Gesetzen für eigene Inhalte auf diesen Seiten verantwortlich. Wir sind jedoch nicht verpflichtet, übermittelte oder gespeicherte fremde Informationen zu überwachen oder nach Umständen zu forschen, die auf eine rechtswidrige Tätigkeit hinweisen. Verpflichtungen zur Entfernung oder Sperrung der Nutzung von Informationen nach den allgemeinen Gesetzen bleiben hiervon unberührt.</p>
    <h3>Haftung für Links</h3>
    <p>Unsere Website enthält gegebenenfalls Links zu externen Websites Dritter, auf deren Inhalte wir keinen Einfluss haben. Für diese fremden Inhalte übernehmen wir keine Gewähr. Für die Inhalte der verlinkten Seiten ist stets der jeweilige Anbieter oder Betreiber verantwortlich.</p>
    <h3>Urheberrecht</h3>
    <p>Die durch den Seitenbetreiber erstellten Inhalte und Werke auf diesen Seiten unterliegen dem deutschen Urheberrecht. Jede Verwertung außerhalb der Grenzen des Urheberrechts bedarf der vorherigen schriftlichen Zustimmung des jeweiligen Rechteinhabers.</p>
    <p class="legal-meta">Herstellerhinweis: Wachtwerk ist eine Software zur Dienstplanung und Einsatzsteuerung. Die hier genannten Angaben kennzeichnen den Hersteller der Software, nicht den Betreiber des jeweils eingesetzten Systems.</p>
    <p class="legal-meta">Stand: 1. Dezember 2026</p>`;

  docs['datenschutz-hersteller'] = `
    <p class="legal-lead">Informationen zur Verarbeitung personenbezogener Daten durch den Hersteller der Software Wachtwerk.</p>
    <h3>1. Verantwortlicher</h3>
    <p>Alexander Leopold Heubeck-Andree<br>
    ALFA Security Soft (Einzelunternehmen)<br>
    Pionierstraße 185<br>
    13589 Berlin<br>
    Deutschland<br>
    E-Mail: <a href="mailto:datenschutz@alfasecuritysoft.de">datenschutz@alfasecuritysoft.de</a><br>
    Website: <a href="https://alfasecuritysoft.de" target="_blank" rel="noopener">https://alfasecuritysoft.de</a></p>
    <h3>2. Geltungsbereich und Zwecke</h3>
    <p>Diese Erklärung gilt für die Website und die Softwareangebote von ALFA Security Soft. Verarbeitet werden Daten zur Bereitstellung der Website und der Software, zur Bearbeitung von Kontaktanfragen, zur technischen Sicherheit und zur Kommunikation mit Interessenten und Kunden.</p>
    <h3>3. Betrieb durch das einsetzende Unternehmen</h3>
    <p>Wachtwerk wird vom jeweiligen Sicherheitsdienstunternehmen auf eigener oder angemieteter Infrastruktur betrieben. Verantwortlich für die im System verarbeiteten Beschäftigten-, Kunden- und Einsatzdaten ist das einsetzende Unternehmen. Der Hersteller erhält diese Daten nur, soweit dies für Support, Wartung oder eine ausdrücklich beauftragte Auftragsverarbeitung erforderlich ist.</p>
    <p>Die Software verwendet keine Analyse- oder Trackingdienste und keine Werbenetzwerke. Schriftarten werden lokal ausgeliefert. Eine Verbindung zu externen Diensten findet nur statt, soweit dies für den E-Mail-Versand über den vom Betreiber konfigurierten SMTP-Server erforderlich ist.</p>
    <h3>4. Hosting der Hersteller-Website</h3>
    <p>ALFA Security Soft betreibt die technische Infrastruktur auf eigener Serverhardware in Deutschland ohne externen Webhosting-Anbieter. Beim Aufruf der Website können insbesondere IP-Adresse, Datum und Uhrzeit, aufgerufene Ressourcen, übertragene Datenmengen, Browser- und Betriebssysteminformationen, Referrer sowie technische Status- und Fehlermeldungen in Serverprotokollen verarbeitet werden. Dies dient der Bereitstellung, Fehleranalyse und Systemsicherheit. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO; das berechtigte Interesse liegt im sicheren und störungsfreien Betrieb.</p>
    <h3>5. Kontaktanfragen</h3>
    <p>Bei einer Kontaktanfrage verarbeiten wir die angegebenen Daten (z. B. Firma, Ansprechpartner, E-Mail-Adresse, optional Telefonnummer, Nachricht und Übermittlungszeitpunkt), um die Anfrage zu bearbeiten. Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO für vorvertragliche Maßnahmen, sonst Art. 6 Abs. 1 lit. f DSGVO.</p>
    <h3>6. Speicherdauer</h3>
    <p>Personenbezogene Daten werden nur so lange gespeichert, wie es für den jeweiligen Zweck erforderlich ist oder gesetzliche Aufbewahrungspflichten bestehen. Im Rahmen von Supportzugriffen verarbeitete Daten werden gelöscht, sobald der Supportfall abgeschlossen ist und keine gesetzlichen Aufbewahrungspflichten entgegenstehen.</p>
    <h3>7. Empfänger und Weitergabe</h3>
    <p>Eine Weitergabe erfolgt nicht zu Werbe- oder Verkaufszwecken. Sie kann nur erfolgen, wenn eine gesetzliche Verpflichtung besteht, eine Behörde oder ein Gericht rechtmäßig Auskunft verlangt oder dies zur Geltendmachung oder Verteidigung von Rechtsansprüchen erforderlich ist. Die Datenübertragung über das Internet erfolgt über den jeweiligen Telekommunikationsanbieter.</p>
    <h3>8. Rechte betroffener Personen</h3>
    <p>Nach Maßgabe der gesetzlichen Voraussetzungen bestehen Rechte auf Auskunft (Art. 15 DSGVO), Berichtigung (Art. 16 DSGVO), Löschung (Art. 17 DSGVO), Einschränkung der Verarbeitung (Art. 18 DSGVO), Datenübertragbarkeit (Art. 20 DSGVO) sowie Widerspruch gegen Verarbeitungen auf Grundlage von Art. 6 Abs. 1 lit. e oder lit. f DSGVO (Art. 21 DSGVO). Eine erteilte Einwilligung kann jederzeit mit Wirkung für die Zukunft widerrufen werden (Art. 7 Abs. 3 DSGVO).</p>
    <p>Zur Ausübung der Rechte genügt eine Nachricht an <a href="mailto:datenschutz@alfasecuritysoft.de">datenschutz@alfasecuritysoft.de</a>.</p>
    <h3>9. Beschwerderecht</h3>
    <p>Betroffene Personen können sich bei einer Datenschutzaufsichtsbehörde beschweren. Für ALFA Security Soft ist insbesondere zuständig:</p>
    <p>Berliner Beauftragte für Datenschutz und Informationsfreiheit<br>
    Alt-Moabit 59–61<br>
    10555 Berlin<br>
    Telefon: +49 30 13889-0<br>
    E-Mail: <a href="mailto:mailbox@datenschutz-berlin.de">mailbox@datenschutz-berlin.de</a></p>
    <h3>10. Sicherheit und automatisierte Entscheidungen</h3>
    <p>Die Website wird über verschlüsselte HTTPS-Verbindungen bereitgestellt. Zugriffe auf personenbezogene Daten sind beschränkt. Eine ausschließlich automatisierte Entscheidungsfindung einschließlich Profiling im Sinne von Art. 22 DSGVO findet nicht statt.</p>
    <h3>11. Aktualisierung</h3>
    <p>Diese Datenschutzerklärung wird angepasst, wenn sich technische, organisatorische oder rechtliche Rahmenbedingungen ändern.</p>
    <p class="legal-meta">Stand: 1. Dezember 2026</p>`;

  docs['impressum-unternehmen'] = `
    <p class="legal-lead">Impressum des Sicherheitsdienstunternehmens, das Wachtwerk einsetzt. Die Angaben werden in den Einstellungen gepflegt und erscheinen hier automatisch.</p>
    <h3>Angaben gemäß § 5 DDG</h3>
    <p><strong>{{companyName}}</strong> {{legalForm}}<br>
    {{street}}<br>
    {{zip}} {{city}}<br>
    {{country}}</p>
    <h3>Kontakt</h3>
    <p>Telefon: {{phone}}<br>
    E-Mail: {{email}}<br>
    Website: {{website}}</p>
    <h3>Vertretungsberechtigt</h3>
    <p>{{managingDirector}}</p>
    <h3>Register und Umsatzsteuer</h3>
    <p>Registergericht: {{registerCourt}}<br>
    Registernummer: {{registerNumber}}<br>
    Umsatzsteuer-Identifikationsnummer gemäß § 27 a UStG: {{vatId}}</p>
    <h3>Erlaubnis nach § 34a GewO</h3>
    <p>Erlaubnisbehörde: {{permitAuthority}}<br>
    Aktenzeichen: {{permitNumber}}<br>
    Zuständige Industrie- und Handelskammer: {{chamber}}</p>
    <h3>Berufshaftpflichtversicherung</h3>
    <p>Versicherer: {{insurer}}<br>
    Anschrift: {{insurerAddress}}<br>
    Räumlicher Geltungsbereich: {{insuranceScope}}</p>
    <h3>Verantwortlich für den Inhalt nach § 18 Abs. 2 MStV</h3>
    <p>{{managingDirector}}<br>{{street}}<br>{{zip}} {{city}}</p>
    <h3>Verbraucherstreitbeilegung</h3>
    <p>{{vsbg}}</p>
    <h3>Haftung für Inhalte und Links</h3>
    <p>Als Diensteanbieter sind wir für eigene Inhalte nach den allgemeinen Gesetzen verantwortlich. Für fremde Inhalte besteht keine allgemeine Überwachungspflicht; Verpflichtungen zur Entfernung oder Sperrung rechtswidriger Informationen bleiben unberührt. Für Inhalte externer verlinkter Seiten ist der jeweilige Anbieter verantwortlich.</p>
    <h3>Urheberrecht</h3>
    <p>Die Inhalte und Werke auf diesen Seiten unterliegen dem deutschen Urheberrecht. Jede Verwertung außerhalb der gesetzlichen Grenzen bedarf der vorherigen schriftlichen Zustimmung des jeweiligen Rechteinhabers.</p>
    <p class="legal-meta">Stand: 1. Dezember 2026</p>`;

  docs['datenschutz-unternehmen'] = `
    <p class="legal-lead">Datenschutzerklärung des Sicherheitsdienstunternehmens für den Einsatz von Wachtwerk. Die Unternehmensangaben werden in den Einstellungen gepflegt und erscheinen hier automatisch.</p>
    <h3>1. Verantwortlicher</h3>
    <p>{{companyName}} {{legalForm}}<br>
    {{street}}<br>
    {{zip}} {{city}}<br>
    Telefon: {{phone}}<br>
    E-Mail: {{privacyEmail}}<br>
    Datenschutzbeauftragte:r: {{dpoName}}<br>
    E-Mail Datenschutzbeauftragte:r: {{dpoEmail}}</p>
    <h3>2. Zwecke der Verarbeitung</h3>
    <p>Wir verarbeiten personenbezogene Daten, um Sicherheitsdienstleistungen zu erbringen und abzurechnen, Dienstpläne zu erstellen, Mitarbeitende zu verwalten, Qualifikationen und Nachweise zu überwachen, Objekte und Kunden zu betreuen, Abwesenheiten zu organisieren sowie gesetzliche Dokumentations- und Aufbewahrungspflichten zu erfüllen.</p>
    <h3>3. Kategorien personenbezogener Daten</h3>
    <ul>
      <li><strong>Beschäftigtendaten:</strong> Name, Personalnummer, Funktion, Kontaktdaten, Eintrittsdatum, Vertragsstunden, Qualifikationen und Nachweise, Status.</li>
      <li><strong>Einsatz- und Planungsdaten:</strong> Objektzuweisungen, Schichten, Arbeitszeiten, Soll-/Ist-Stunden, Urlaubs- und Wunschfrei-Anträge.</li>
      <li><strong>Abwesenheitsdaten:</strong> Art der Abwesenheit (Urlaub, Krankheit, Wunschfrei, Sonstiges), Zeitraum und Notiz – ohne Diagnosen oder Gesundheitsdetails.</li>
      <li><strong>Kunden- und Objektdaten:</strong> Ansprechpartner, Vertragsdaten, Objektadresse, Schichtmodelle und Besetzungsanforderungen.</li>
      <li><strong>Kommunikations- und Zugangsdaten:</strong> E-Mail-Korrespondenz, Benutzerkonten, Rollen, Objektbereiche sowie technische Protokolle.</li>
    </ul>
    <h3>4. Besondere Kategorien von Daten</h3>
    <p>Abwesenheiten wegen Krankheit können Gesundheitsdaten im Sinne von Art. 9 DSGVO darstellen. Wir verarbeiten ausschließlich die Abwesenheitsart und den Zeitraum, keine Diagnosen oder medizinischen Einzelheiten. Rechtsgrundlage ist Art. 9 Abs. 2 lit. b DSGVO in Verbindung mit § 26 BDSG sowie den einschlägigen sozialversicherungs- und arbeitsrechtlichen Pflichten.</p>
    <h3>5. Rechtsgrundlagen</h3>
    <p>Die Verarbeitung erfolgt je nach Zweck auf Grundlage von Art. 6 Abs. 1 lit. b DSGVO (Vertrag und vorvertragliche Maßnahmen), Art. 6 Abs. 1 lit. c DSGVO (gesetzliche Pflichten, z. B. Steuer-, Handels- und Sozialrecht), Art. 6 Abs. 1 lit. f DSGVO (berechtigtes Interesse an sicherem Betrieb und effizienter Einsatzplanung) sowie, soweit erforderlich, auf Grundlage einer Einwilligung nach Art. 6 Abs. 1 lit. a DSGVO. Beschäftigtendaten werden zudem nach § 26 BDSG verarbeitet.</p>
    <h3>6. Empfänger und Auftragsverarbeitung</h3>
    <p>Empfänger können sein: Kunden zum Nachweis der erbrachten Leistungen, Steuerberatung, Banken, Versicherungen, Behörden und Gerichte im Rahmen gesetzlicher Pflichten sowie IT-Dienstleister und Hosting-Anbieter als Auftragsverarbeiter. Eine Weitergabe zu Werbezwecken findet nicht statt. Mit Auftragsverarbeitern werden, soweit erforderlich, Verträge nach Art. 28 DSGVO geschlossen.</p>
    <h3>7. Drittlandübermittlung</h3>
    <p>Eine Übermittlung in Länder außerhalb der EU/des EWR ist nicht vorgesehen. Sollte sie im Einzelfall erforderlich werden, erfolgt sie nur auf Grundlage eines Angemessenheitsbeschlusses oder geeigneter Garantien nach Art. 44 ff. DSGVO.</p>
    <h3>8. Speicherdauer</h3>
    <p>Wir speichern Daten nur so lange, wie es für den jeweiligen Zweck erforderlich ist oder gesetzliche Aufbewahrungsfristen bestehen. Handels- und steuerrechtlich relevante Unterlagen werden regelmäßig sechs bzw. zehn Jahre aufbewahrt. Bewerbungsunterlagen werden in der Regel spätestens nach sechs Monaten gelöscht, sofern keine Einwilligung oder ein berechtigtes Interesse an einer längeren Speicherung besteht. Zugangs- und Protokolldaten werden nur so lange gespeichert, wie es für Sicherheit und Fehleranalyse erforderlich ist. Konkrete Fristen sind vor dem Produktivbetrieb festzulegen.</p>
    <h3>9. Videoüberwachung und Zutrittskontrolle</h3>
    <p>Soweit an Objekten Videoüberwachung oder Zutrittskontrollen eingesetzt werden, erfolgt dies nur im Rahmen der gesetzlichen Voraussetzungen, mit erforderlicher Kennzeichnung und auf Grundlage von Art. 6 Abs. 1 lit. f DSGVO bzw. spezieller Rechtsgrundlagen. Aufzeichnungen werden nur so lange gespeichert, wie es für den jeweiligen Zweck erforderlich ist.</p>
    <h3>10. Rechte betroffener Personen</h3>
    <p>Betroffene Personen haben nach Maßgabe der gesetzlichen Voraussetzungen das Recht auf Auskunft (Art. 15 DSGVO), Berichtigung (Art. 16 DSGVO), Löschung (Art. 17 DSGVO), Einschränkung der Verarbeitung (Art. 18 DSGVO), Datenübertragbarkeit (Art. 20 DSGVO) und Widerspruch (Art. 21 DSGVO). Erteilte Einwilligungen können jederzeit mit Wirkung für die Zukunft widerrufen werden.</p>
    <h3>11. Beschwerderecht</h3>
    <p>Betroffene Personen können sich bei einer Datenschutzaufsichtsbehörde beschweren. Zuständig ist:</p>
    <p>{{supervisoryAuthority}}</p>
    <h3>12. Keine automatisierte Entscheidungsfindung</h3>
    <p>Eine ausschließlich automatisierte Entscheidungsfindung einschließlich Profiling im Sinne von Art. 22 DSGVO findet nicht statt.</p>
    <h3>13. Technischer Betrieb und Datensicherheit</h3>
    <p>Wachtwerk wird auf einem Server des Betreibers betrieben. Der Zugriff ist durch Benutzerkonten, Rollen, Objektbereiche, Pflicht-TOTP und serverseitige Sitzungen geschützt. Die Übertragung erfolgt über HTTPS. Das SMTP-Passwort wird verschlüsselt gespeichert. Zugriffs- und Änderungsprotokolle unterstützen die Nachvollziehbarkeit. Der Betreiber regelt Löschfristen, Backups und die Rechte von Beschäftigten in einem Lösch- und Berechtigungskonzept.</p>
    <p class="legal-meta">Stand: 1. Dezember 2026</p>`;

  window.WACHTWERK_LEGAL = docs;
})();
