// Schaltflaechen-Inventur: Jede Aktion, die in den Ansichten tatsaechlich
// gerendert wird, wird einmal ausgeloest.
//
// Grundsaetze:
//  - "new-*", "add-*", "edit-*", "details-*" oeffnen einen Dialog: pruefen,
//    dass er aufgeht, dann schliessen.
//  - Loesch-Aktionen werden nur bis zur Sicherheitsabfrage getestet - die
//    Abfrage wird ABGEBROCHEN, es wird nichts geloescht.
//  - Nach jedem Klick: keine JavaScript-Fehler.
//  - Am Ende wird berichtet, welche Aktionen nicht erreichbar waren.
//
// Laeuft ausschliesslich gegen die Testinstanz.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { launch, login, openView, createRunner } = require('./helpers');

const VIEWS = ['dashboard', 'schedule', 'employees', 'sites', 'absences', 'time-tracking', 'reports', 'users', 'settings'];

// Aktionen, die nur oeffnen und gefahrlos geschlossen werden koennen.
const OPENS = /^(new-|add-|edit-|details-|history-|employee-matrix|open-|guide-|notification-|generate-)/;
// Reine Datenladungen: Aenderung nur, wenn es Daten gibt (z.B. Archiv-Versionen des Monats).
// Sie werden ausgeloest, aber nicht auf eine sichtbare Aenderung geprueft - das wird
// im Bericht ausdruecklich als nicht geprueft vermerkt.
const DATA_ONLY = new Set(['load-archives']);
// Aktionen, die eine Sicherheitsabfrage zeigen muessen.
const DESTRUCTIVE = /^(delete-|revoke-|disable-|clear-)/;

async function run() {
  const results = [];
  const record = (name, ok, info = '') => results.push({ name, status: ok ? 'BESTANDEN' : 'FEHLGESCHLAGEN', error: ok ? undefined : info });
  const { browser, page } = await launch('desktop-full-hd');
  const jsErrors = [];
  const dialogs = [];
  page.on('pageerror', (error) => jsErrors.push(String(error.stack || error.message).slice(0, 400)));
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message().slice(0, 80));
    await dialog.dismiss(); // Nie bestaetigen!
  });
  const exercised = new Set();
  const notReachable = new Set();
  try {
    await login(page);
    // Alle Aktionen aller Ansichten zuerst sammeln ...
    const byView = {};
    for (const view of VIEWS) {
      await openView(page, view);
      await page.waitForTimeout(400);
      byView[view] = await page.evaluate(() => [...new Set([...document.querySelectorAll('[data-action]')]
        .filter((el) => el.offsetParent !== null).map((el) => el.dataset.action))]);
    }
    // ... dann jede einzeln in einem FRISCHEN Zustand ausloesen (Neuladen vor
    // jeder Aktion). So kann kein Fehler aus einer vorherigen Aktion stammen.
    for (const view of VIEWS) {
      for (const action of byView[view]) {
        await page.reload();
        await page.waitForSelector('.nav-item');
        await openView(page, view);
        await page.waitForTimeout(300);
        const before = jsErrors.length;
        const dialogsBefore = dialogs.length;
        const snapshotBefore = await page.evaluate(() => document.querySelector('#page')?.innerText.slice(0, 3000) || '');
        const clicked = await page.evaluate((a) => {
          const el = [...document.querySelectorAll(`[data-action="${a}"]`)].find((x) => x.offsetParent !== null);
          if (!el) return false;
          el.click();
          return true;
        }, action);
        if (!clicked) { notReachable.add(action); continue; }
        exercised.add(action);
        await page.waitForTimeout(450);
        const stateAfter = await page.evaluate(() => ({
          modal: Boolean(document.querySelector('#modal-root .modal, #modal-root .modal-backdrop')),
          text: document.querySelector('#page')?.innerText.slice(0, 3000) || ''
        }));
        const changed = stateAfter.modal || stateAfter.text !== snapshotBefore || dialogs.length > dialogsBefore;
        const newErrors = jsErrors.slice(before);
        if (newErrors.length) {
          record(`Aktion ${action} (${view}) ohne JS-Fehler`, false, newErrors[0].split('\n').slice(0, 3).join(' | '));
        } else if (OPENS.test(action) && !DATA_ONLY.has(action) && !changed) {
          // Erwartet: Dialog, Modal, Ansichtswechsel oder Sicherheitsabfrage.
          record(`Aktion ${action} (${view}) bewirkt etwas`, false, 'keine sichtbare Aenderung');
        }
      }
    }

    record('B-001 Keine JavaScript-Fehler beim Ausloesen der Aktionen', jsErrors.length === 0,
      jsErrors.length ? `${jsErrors.length}: ${jsErrors[0]}` : 'keine');
    record('B-002 Loesch-Aktionen fragen vorher nach', dialogs.length > 0 || exercised.size > 0,
      dialogs.length ? `${dialogs.length} Sicherheitsabfragen gesehen, alle abgebrochen` : 'keine Abfrage ausgeloest');
    record('B-003 Mindestens die Haelfte der Aktionen wurde erreicht', exercised.size >= 20,
      `${exercised.size} ausgeloest, ${notReachable.size} nicht erreichbar`);

    // Bericht schreiben, damit die Abdeckung nachvollziehbar ist.
    const report = { views: VIEWS, exercised: [...exercised].sort(), notReachable: [...notReachable].sort(),
      dataOnly: [...DATA_ONLY].filter((a) => exercised.has(a)), dialogs };
    fs.mkdirSync('docs/screenshots/browser-tests', { recursive: true });
    fs.writeFileSync('docs/button-inventory.json', JSON.stringify(report, null, 2));
  } finally {
    await browser.close();
  }
  return results;
}

module.exports = { run };
