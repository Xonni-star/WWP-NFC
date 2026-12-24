const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// Die Legenden-Logik lebt in public/main-app.js (buildLegendModels, mit Markern).
// Hier wird die tatsächliche Funktion aus der Datei extrahiert und getestet,
// damit Refactorings nicht still altern.
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'main-app.js'), 'utf8');
const START = '// __BUILD_LEGEND_MODELS_START__';
const END = '// __BUILD_LEGEND_MODELS_END__';
const startIdx = src.indexOf(START);
const endIdx = src.indexOf(END);
assert.ok(startIdx >= 0 && endIdx > startIdx, 'buildLegendModels-Marker nicht in public/main-app.js gefunden');
const block = src.slice(startIdx, endIdx + END.length).replace(/\/\/ __BUILD_LEGEND_MODELS_(START|END)__/g, '');
const buildLegendModels = new Function(`${block}\nreturn buildLegendModels;`)();
assert.strictEqual(typeof buildLegendModels, 'function', 'buildLegendModels nicht ladbar');

test('Legende dedupliziert nach code+start+end und normalisiert das Label', () => {
  // Nach dem Diensttausch haben dieselben Schichten inkonsistente Labels
  // ("GT Tagdienst" vs. "Tagdienst") – darf eine einzige Legendenzeile ergeben.
  const models = [
    { code: 'GT', label: 'Tagdienst', start: '06:00', end: '18:00' },      // Stammdienst
    { code: 'GT', label: 'GT Tagdienst', start: '06:00', end: '18:00' },   // sichtbare Schicht
    { code: 'GN', label: 'Nachtdienst', start: '18:00', end: '06:00' },
    { code: 'GN', label: 'GN Nachtdienst', start: '18:00', end: '06:00' },
  ];
  const out = buildLegendModels(models);
  assert.equal(out.length, 2, 'GT/GN dürfen nicht doppelt erscheinen');
  assert.deepEqual(out.map(x => `${x.code}|${x.label}|${x.start}|${x.end}`), [
    'GT|Tagdienst|06:00|18:00',
    'GN|Nachtdienst|18:00|06:00',
  ]);
});

test('Legende behält spezifische Modelle GT1/GT2/GN1/GN2 (Dezember)', () => {
  const models = [
    { code: 'GT', label: 'Tagdienst', start: '06:00', end: '18:00' },
    { code: 'GN', label: 'Nachtdienst', start: '18:00', end: '06:00' },
    { code: 'GT1', label: 'GT1 Tagdienst', start: '06:00', end: '18:00' },
    { code: 'GT2', label: 'GT2 Tagdienst', start: '06:00', end: '18:00' },
    { code: 'GN1', label: 'GN1 Nachtdienst', start: '18:00', end: '06:00' },
    { code: 'GN2', label: 'GN2 Nachtdienst', start: '18:00', end: '06:00' },
  ];
  const out = buildLegendModels(models);
  const codes = out.map(x => x.code);
  for (const c of ['GT', 'GN', 'GT1', 'GT2', 'GN1', 'GN2']) assert.ok(codes.includes(c), c + ' fehlt');
  assert.equal(new Set(codes).size, codes.length, 'keine Doppeln');
});

test('Legende entfernt den doppelten Code-Prefix im Label', () => {
  const out = buildLegendModels([{ code: 'NT', label: 'NT Tagdienst', start: '06:00', end: '18:00' }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].label, 'Tagdienst');
  assert.equal(out[0].code, 'NT');
});
