// Sicherheits-Befunde aus der Quellcodepruefung - als dauerhafte Tests.
//
// 1. Pfadmanipulation beim Backup-Restore (bösartige dmsFiles-Schluessel).
// 2. Docker-Produktionsprofil hat ein persistierendes DMS-Volume.
// 3. canAccessDocument unterscheidet Lesen (view), Bearbeiten (edit) und Freigeben (approve).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');

test('Backup-Upload weist bösartige Dateinamen in dmsFiles ab (Pfadmanipulation)', () => {
  const backup = require('../server/backup');
  const evil = ['../../../../tmp/pwned', '../../etc/passwd', 'a/b', '..', 'normal-uuid', ''];
  for (const name of evil) {
    const dump = { format: 'wwp-db-backup-v1', tables: { users: { columns: {}, rows: [] } },
      dmsFiles: { [name]: { sha256: '0'.repeat(64), content: Buffer.from('x').toString('base64') } } };
    const gz = zlib.gzipSync(JSON.stringify(dump));
    assert.throws(() => backup.saveUploadedBackup(gz), /Ungültiger Dateiname|Ungültige Dokumentdateien/,
      `Name wurde akzeptiert: ${JSON.stringify(name)}`);
  }
  // Ein gueltiger UUID-Name wird akzeptiert.
  const uuid = crypto.randomUUID();
  const content = Buffer.from('%PDF-1.4\n');
  const ok = { format: 'wwp-db-backup-v1', tables: { users: { columns: {}, rows: [] } },
    dmsFiles: { [uuid]: { sha256: crypto.createHash('sha256').update(content).digest('hex'), content: content.toString('base64') } } };
  assert.doesNotThrow(() => backup.saveUploadedBackup(zlib.gzipSync(JSON.stringify(ok))));
});

test('Restore prueft den Zielpfad gegen die Dokumentenablage (Verhalten)', () => {
  const { storageTarget } = require('../server/backup');
  const dir = fs.mkdtempSync('/tmp/wwp-pathcheck-');
  const previous = process.env.DMS_STORAGE_DIR;
  process.env.DMS_STORAGE_DIR = dir;
  try {
    assert.throws(() => storageTarget('../../etc/passwd'), /Ungültiger Dateiname/);
    assert.throws(() => storageTarget('a/b'), /Ungültiger Dateiname/);
    assert.throws(() => storageTarget('..'), /Ungültiger Dateiname/);
    const target = storageTarget(crypto.randomUUID());
    assert.ok(target.startsWith(path.resolve(dir) + path.sep), 'Ziel liegt ausserhalb der Ablage: ' + target);
    assert.ok(path.basename(target) === path.basename(target), 'sanity');
  } finally {
    if (previous === undefined) delete process.env.DMS_STORAGE_DIR; else process.env.DMS_STORAGE_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Docker-Produktionsprofil hat ein beschreibbares DMS-Volume', () => {
  const prod = fs.readFileSync(path.join(root, 'docker-compose.prod.yml'), 'utf8');
  const base = fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');
  // read_only bleibt erhalten ...
  assert.match(prod, /read_only: true/);
  // ... aber /data ist ein dauerhaftes Volume.
  assert.match(prod, /wwp_data:\/data/);
  assert.match(base, /wwp_data:\/data/);
  assert.match(base, /DMS_STORAGE_DIR: \/data\/dms/);
  assert.match(base, /^  wwp_data:/m, 'Volume wwp_data muss deklariert sein');
});

test('Berechtigungen unterscheiden Lesen, Bearbeiten und Freigeben', () => {
  const { canAccessDocument } = require('../server/dms/dms-permissions');
  const admin = { id: 'u-a', role: 'admin', employeeId: null, siteIds: [] };
  const document = { id: 'd-1', deleted_at: null, employee_id: null, site_id: null, vertraulichkeit: 'normal' };
  const viewOnly = [{ user_id: 'u-a', employee_id: null, site_id: null, can_view: true, can_edit: false, can_approve: false }];
  const edit = [{ user_id: 'u-a', employee_id: null, site_id: null, can_view: true, can_edit: true, can_approve: false }];

  // Lesen darf jeder, der es sehen darf ...
  assert.equal(canAccessDocument(admin, document, { siteIds: [] }, viewOnly, 'view').ok, true);
  // ... Bearbeiten nur mit can_edit.
  assert.equal(canAccessDocument(admin, document, { siteIds: [] }, viewOnly, 'edit').ok, false);
  assert.match(canAccessDocument(admin, document, { siteIds: [] }, viewOnly, 'edit').reason, /Bearbeitungs/);
  assert.equal(canAccessDocument(admin, document, { siteIds: [] }, edit, 'edit').ok, true);
  // Freigeben nur mit can_approve.
  assert.equal(canAccessDocument(admin, document, { siteIds: [] }, edit, 'approve').ok, false);
  const approve = [{ user_id: 'u-a', employee_id: null, site_id: null, can_view: true, can_edit: true, can_approve: true }];
  assert.equal(canAccessDocument(admin, document, { siteIds: [] }, approve, 'approve').ok, true);
});

test('Schreibende DMS-Routen nutzen authorize statt reiner Rollenpruefung', () => {
  const router = fs.readFileSync(path.join(root, 'server', 'dms', 'dms-router.js'), 'utf8');
  // Nach authorize(...) darf fuer diese Aktionen keine reine Rollenpruefung mehr stehen.
  const sections = router.split(/router\.(patch|post|put|delete)\(/).slice(1);
  const offenders = [];
  for (let i = 0; i < sections.length; i += 2) {
    const body = sections[i + 1] || '';
    if (/authorize\(req, res, req\.params\.id, '(edit|version)'\)/.test(body) && /canManageDocuments\(auth\.user\.role\)/.test(body)) {
      offenders.push(body.slice(0, 60));
    }
  }
  assert.deepEqual(offenders, [], 'Routen mit doppelter Rollenpruefung statt can_edit');
});

test('Mitarbeiter mit reiner Lesefreigabe darf NICHT bearbeiten', () => {
  const { canAccessDocument } = require('../server/dms/dms-permissions');
  const employee = { id: 'u-e', role: 'employee', employeeId: 'e1' };
  const doc = { id: 'd1', deleted_at: null, employee_id: 'e1', site_id: null, vertraulichkeit: 'normal' };
  const viewOnly = [{ user_id: 'u-e', employee_id: 'e1', site_id: null, can_view: true, can_edit: false, can_approve: false }];
  assert.equal(canAccessDocument(employee, doc, {}, viewOnly, 'view').ok, true);
  assert.equal(canAccessDocument(employee, doc, {}, viewOnly, 'edit').ok, false, 'Mitarbeiter darf nicht bearbeiten');
  assert.equal(canAccessDocument(employee, doc, {}, viewOnly, 'approve').ok, false, 'Mitarbeiter darf nicht freigeben');
});

test('Restore weist fehlende/abweichende Dateien vor der DB-Änderung ab (Verhalten)', async () => {
  const backup = require('../server/backup');
  const uuid = '3cd122ad-be93-4bda-b9e3-73b6b6061bc4';
  const content = Buffer.from('%PDF-1.4\ntest\n%%EOF\n');
  const base = {
    format: 'wwp-db-backup-v1',
    tables: {
      users: { columns: {}, rows: [] },
      dms_document_versions: { columns: {}, rows: [{ storage_name: uuid }] }
    },
    dmsFiles: {
      [uuid]: { sha256: crypto.createHash('sha256').update(content).digest('hex'), content: content.toString('base64') }
    },
    dmsFileCount: 1
  };

  // Fehlende Datei: Eintrag entfernt, Anzahl korrigiert - die Datenbank
  // referenziert die Datei aber weiterhin. Muss abgewiesen werden (ohne DB).
  const missing = JSON.parse(JSON.stringify(base));
  delete missing.dmsFiles[uuid];
  missing.dmsFileCount = 0;
  const r1 = await backup.restoreBackup(null, missing);
  assert.equal(r1.ok, false, 'fehlende referenzierte Datei darf nicht als Erfolg gelten');
  assert.match(r1.error, /fehlt|unvollständig/);

  // Abweichende deklarierte Anzahl
  const r2 = await backup.restoreBackup(null, { ...base, dmsFileCount: 2 });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /dmsFileCount|Anzahl/);

  // Ungültiges Base64 (Zeichen, die Buffer.from stillschweigend ignoriert)
  const r3 = await backup.restoreBackup(null, {
    ...base,
    dmsFiles: { [uuid]: { sha256: crypto.createHash('sha256').update(content).digest('hex'), content: '@@@@' } }
  });
  assert.equal(r3.ok, false);
  assert.match(r3.error, /Base64/);

  // Falsche Prüfsumme
  const r4 = await backup.restoreBackup(null, {
    ...base,
    dmsFiles: { [uuid]: { sha256: '0'.repeat(64), content: content.toString('base64') } }
  });
  assert.equal(r4.ok, false);
  assert.match(r4.error, /Prüfsumme|beschädigt/);

  // Die API muss ein Teilergebnis als 422 melden und partial weiterreichen.
  const endpoint = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  assert.match(endpoint, /res\.status\(422\)/);
  assert.match(endpoint, /partial: Boolean\(result\.partial\)/);
});
