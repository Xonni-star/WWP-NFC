// Diagnose: Was sendet und empfängt die Abwesenheits-Speicherung wirklich?
// Läuft gegen die Testinstanz.
const { launch, login, openView } = require('./helpers');

(async () => {
  const { browser, page } = await launch('desktop-full-hd');
  const traffic = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/') && r.method() !== 'GET') traffic.push({ richtung: 'raus', methode: r.method(), url: r.url().split('/api/')[1], body: (r.postData() || '').slice(0, 200) });
  });
  page.on('response', async (r) => {
    if (r.url().includes('/api/') && r.request().method() !== 'GET') {
      traffic.push({ richtung: 'rein', status: r.status(), url: r.url().split('/api/')[1], body: (await r.text().catch(() => '')).slice(0, 200) });
    }
  });
  try {
    await page.evaluate(() => { window.__errs = []; window.addEventListener('error', (e) => window.__errs.push(String(e.message))); });
    await login(page);
    await openView(page, 'absences');
    await page.click('[data-action="new-absence"]');
    await page.waitForSelector('#entity-form');
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    // Feldnamen der Abwesenheits-Maske ermitteln statt raten.
    const fields = await page.$$eval('#entity-form [name]', (els) => els.map((e) => e.name + ':' + e.type));
    console.log('FELDER:', fields.join(', '));
    // Absenden ohne Datumsfelder zu füllen: Welche Meldung kommt dann?
    await page.click('#entity-form button[type=submit]');
    await page.waitForTimeout(800);
    // Kommt die Absende-Verarbeitung überhaupt an? (Listener aus dem DOM-Test)
    console.log('ABGEFANGEN:', await page.evaluate(() => {
      const f = document.querySelector('#entity-form');
      return f ? 'Formular existiert, action=' + (f.getAttribute('action') || '-') + ', method=' + (f.getAttribute('method') || '-') : 'kein Formular';
    }));
    console.log('TOAST-LEER:', await page.textContent('#toast-root').catch(() => '-'), '| VALIDIERUNG:', await page.evaluate(() => {
      const f = document.querySelector('#entity-form');
      return [...f.querySelectorAll('input,select,textarea')].filter((e) => e.willValidate && !e.checkValidity())
        .map((e) => e.name + '=' + (e.validationMessage || 'invalid')).join(' | ');
    }));
    const fromField = fields.find((f) => f.startsWith('from')) ? 'from' : fields[0].split(':')[0];
    await page.fill(`#entity-form [name="${fromField}"]`, tomorrow);
    // Beide Datumsfelder: gleicher Tag, damit "Bis" nicht vor "Von" liegt.
    const dateFields = fields.filter((f) => f.endsWith(':date')).map((f) => f.split(':')[0]);
    for (const name of dateFields) await page.fill(`#entity-form [name="${name}"]`, tomorrow);
    console.log('GESETZT:', dateFields.join(', '), '=', tomorrow,
      '| gelesen:', await page.inputValue('#entity-form [name="from"]'), 'bis', await page.inputValue('#entity-form [name="to"]'));
    await page.fill('#entity-form [name="note"]', 'Diagnose ' + Date.now());
    await page.click('#entity-form button[type=submit]');
    await page.waitForTimeout(6000);
    for (const entry of traffic) console.log(JSON.stringify(entry));
    console.log('TOAST:', await page.textContent('#toast-root').catch(() => '-'));
    console.log('FORMULAR OFFEN:', await page.isVisible('#entity-form').catch(() => false));
    console.log('TOAST-HTML:', await page.evaluate(() => document.querySelector('#toast-root')?.outerHTML?.slice(0, 300)));
    console.log('SEITENFEHLER:', await page.evaluate(() => (window.__errs || []).join(' | ')));
    console.log('CSRF-Feld:', await page.evaluate(() => typeof csrfToken !== 'undefined' ? (csrfToken ? 'gesetzt' : 'LEER') : 'nicht sichtbar'));
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
