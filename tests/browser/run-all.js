// Führt alle Browser-Testgruppen aus und gibt eine Zusammenfassung aus.
//
// Aufruf (aus dem Projektverzeichnis):
//   LD_LIBRARY_PATH=<chromium-verzeichnis> node tests/browser/run-all.js
//
// Voraussetzung: die Testinstanz läuft auf http://127.0.0.1:8099 (eigene
// Testdatenbank, synthetische Demo-Daten, keine Produktivdaten) und verwendet
// dieselbe DMS-Ablage wie die Tests (DMS_STORAGE_DIR, standardmäßig
// /tmp/dms-test-storage). Die DMS-Tests schreiben/löschen dort ausschließlich.
//
// Die DMS-Gruppen sind vollständig in dieser Liste - keine Testdatei wird
// übersprungen. Eine fehlgeschlagene Prüfung setzt den Exit-Code auf 1.

const groups = [
  ['login', require('./login.test')],
  ['navigation', require('./navigation.test')],
  ['roles', require('./roles.test')],
  ['state-size', require('./state-size.test')],
  ['responsive', require('./responsive.test')],
  ['views', require('./views.test')],
  ['absence-persistence', require('./absence-persistence.test')],
  ['permissions-api', require('./permissions-api.test')],
  ['sites-persistence', require('./sites-persistence.test')],
  ['scheduling', require('./scheduling.test')],
  ['standard-shifts-persistence', require('./standard-shifts-persistence.test')],
  ['quarantine-ui', require('./quarantine-ui.test')],
  ['time-tracking', require('./time-tracking.test')],
  ['pdf-export', require('./pdf-export.test')],
  ['nfc-devices', require('./nfc-devices.test')],
  ['settings', require('./settings.test')],
  ['button-inventory', require('./button-inventory.test')],
  ['xss', require('./xss.test')],
  ['exports', require('./exports.test')],
  ['backup-ui', require('./backup-ui.test')],
  ['wachbuch-ui', require('./wachbuch-ui.test')],
  // DMS: API, Freigaben, Personalakten, Ordner, Berechtigungen, Oberfläche
  ['dms-api', require('./dms-api.test')],
  ['dms-approvals', require('./dms-approvals.test')],
  ['dms-employee', require('./dms-employee.test')],
  ['dms-folders', require('./dms-folders.test')],
  ['dms-folder-ui', require('./dms-folder-ui.test')],
  ['dms-permissions', require('./dms-permissions.test')],
  ['dms-security-matrix', require('./dms-security-matrix.test')],
  ['dms-ui', require('./dms-ui.test')],
  ['dms-empty-table', require('./dms-empty-table.test')],
  // Zuletzt: ein Restore ersetzt die Datenbank - danach laufen keine Tests mehr,
  // die sich auf Daten vor dem Restore verlassen.
  ['dms-backup-restore', require('./dms-backup-restore.test')]
];

(async () => {
  const all = [];
  for (const [name, group] of groups) {
    console.log(`\n== ${name} ==`);
    const results = await group.run();
    all.push(...results.map((r) => ({ group: name, ...r })));
  }
  const passed = all.filter((r) => r.status === 'BESTANDEN').length;
  const failed = all.filter((r) => r.status === 'FEHLGESCHLAGEN');
  console.log(`\nErgebnis: ${passed}/${all.length} bestanden`);
  for (const failure of failed) console.log(`  FEHLER [${failure.group}] ${failure.name}: ${failure.error}`);
  process.exit(failed.length ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });