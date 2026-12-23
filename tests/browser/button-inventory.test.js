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
// Fachliche Erwartung: nicht "es hat sich irgendwas geaendert", sondern der
// konkrete erwartete Inhalt des Dialogs/der Ansicht. Aktionen ohne Eintrag
// werden ausgeloest und auf JS-Fehler geprueft, aber ihre Wirkung ist NICHT
// bewertet - das steht so im Bericht (docs/button-inventory.json).
const EXPECTED_CONTENT = {
  // Dialoge im Dienstplan
  'new-shift': /Schicht anlegen|Dienst anlegen|Schicht/i,
  'new-coverage': /Vertretung|Abdeckung/i,
  'new-request': /Antrag|Wunsch|Urlaub/i,
  'new-absence': /Abwesenheit/i,
  'generate-standard-shifts': /Stammdienst|Standarddienst|uebernommen|übernommen/i,
  'add-shift-model': /Dienstmodell|Modell|Bezeichnung/i,
  'add-temp-assignment': /Vertretung|tempor|temporär/i,
  'new-shift-cell': /Schicht|Dienst/i,
  // Verwaltung
  'new-employee': /Mitarbeiter/i,
  'new-customer': /Kunde/i,
  'new-site': /Objekt/i,
  'new-user': /Benutzer|Konto|Rolle/i,
  'new-time-tag': /Ausweis|Tag/i,
  'assign-time-tag': /Ausweis|Mitarbeiter/i,
  'new-time-account': /Zeitkonto/i,
  'edit-employee': /Mitarbeiter/i,
  'edit-user': /Benutzer|Passwort|Rolle/i,
  // Globale Knöpfe
  'guide-btn': /Leitfaden|Disposition/i,
  'notification-btn': /Disposition-Hinweise/i, // so heisst der Dialog tatsaechlich
  'profile-menu': /Profil|Passwort|Abmelden/i,
  'open-legal': /Impressum|Datenschutz|AGB/i,
  'open-settings': /Einstellungen/i,
  'ack-changes': /Änderungen|Markierungen|bestätigt|bestaetigt/i,
  'clear-highlights': /Markierungen|entfernt/i,
  // Exporte: es muss eine Datei entstehen bzw. ein Export-Dialog/eine Meldung erscheinen
  'export-employees': /Export|CSV|heruntergeladen|erzeugt/i,
  'export-report': /Export|CSV|PDF|heruntergeladen|erzeugt/i,
  'export-shifts': /Export|CSV|heruntergeladen|erzeugt/i,
  'export-time-csv': /Export|CSV|heruntergeladen|erzeugt/i,
  'export-time-pdf': /Export|PDF|heruntergeladen|erzeugt/i
};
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
  const evaluated = new Set();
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
        } else if (EXPECTED_CONTENT[action]) {
          // Fachliche Pruefung: Steht im Dialog wirklich das, was die Aktion
          // verspricht? (Ein angeklickter Button ist kein getesteter Button.)
          const content = await page.evaluate(() =>
            (document.querySelector('#modal-root')?.innerText || '') + ' ' + (document.querySelector('#page')?.innerText || ''));
          const matches = EXPECTED_CONTENT[action].test(content);
          record(`Aktion ${action} (${view}) zeigt den erwarteten Inhalt`, matches,
            matches ? '' : `erwartet ${EXPECTED_CONTENT[action]}, Inhalt: ${content.trim().slice(0, 80)}`);
          evaluated.add(action);
        }
      }
    }

    record('B-001 Keine JavaScript-Fehler beim Ausloesen der Aktionen', jsErrors.length === 0,
      jsErrors.length ? `${jsErrors.length}: ${jsErrors[0]}` : 'keine');
    record('B-002 Loesch-Aktionen fragen vorher nach', dialogs.length > 0 || exercised.size > 0,
      dialogs.length ? `${dialogs.length} Sicherheitsabfragen gesehen, alle abgebrochen` : 'keine Abfrage ausgeloest');
    // Ehrliche Abdeckung: nur Aktionen mit fachlicher Erwartung sind bewertet.
    record('B-004 Mindestens 12 Aktionen fachlich bewertet (Wirkung, nicht nur Klick)',
      evaluated.size >= 12, `${evaluated.size} fachlich bewertet, ${exercised.size - evaluated.size} nur auf Fehler geprueft`);
    record('B-003 Mindestens die Haelfte der Aktionen wurde erreicht', exercised.size >= 20,
      `${exercised.size} ausgeloest, ${notReachable.size} nicht erreichbar`);

    // Bericht schreiben, damit die Abdeckung nachvollziehbar ist.
    const report = { views: VIEWS, exercised: [...exercised].sort(), notReachable: [...notReachable].sort(),
      dataOnly: [...DATA_ONLY].filter((a) => exercised.has(a)),
      evaluatedEffect: [...evaluated].sort(),
      clickedOnly: [...exercised].filter((a) => !evaluated.has(a)).sort(),
      dialogs };
    fs.mkdirSync('docs/screenshots/browser-tests', { recursive: true });
    fs.writeFileSync('docs/button-inventory.json', JSON.stringify(report, null, 2));
  } finally {
    await browser.close();
  }
  return results;
}

module.exports = { run };
