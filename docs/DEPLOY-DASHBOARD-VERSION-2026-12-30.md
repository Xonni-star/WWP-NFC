# Dashboard-Versionszeile 2.6.0 (2026-12-30)

## Änderung

- Dashboard-Fußzeile zeigt die App-Version aus `/api/health` (`2.6.0`), nicht die State-/Datenversion (`9`).
- `public/main-app.js`: `appReleaseVersion`, Boot-Fetch `/api/health`, Fußzeile; `public/app.css`: `.app-version-footer`.
- Commits auf `main`: `7cd59de` (initial), `2a2fe24` (Fix auf 2.6.0).

## Deploy / Verifikation

- Homepage-Backup `backup_2026-12-30_15-16-16`: EXIT 0; Restore-Diff OK; Apleona-Verification OK.
- D-/apleona: `main-app.js`/`app.css` mit `appReleaseVersion`/Footer; Health `2.6.0`; kein Neustart nötig (Assets neu).
- Demo: neu gebaut/startet; Health `2.6.0`; öffentliche Assets mit `appReleaseVersion`/Footer.
- Browser: Demo-Login, Fußzeile `Wachtwerk Pro Version 2.6.0`; `has-version-2-6-0` true.
- Erster Deploy (`7cd59de`) zeigte `Version 9` (appVersion/State); korrigiert in `2a2fe24`; Finaltest `2.6.0`.

## Nutzertest / Grenzen

- D-/apleona UI-Login durch den Nutzer mit eigenem Login: erfolgreich; Versionsnummer wird angezeigt (Nutzertest Production, 2026-12-30).
- Assets/Health/Code neu; Demo-Browser belegt die Fußzeile.
- Keine `.com`-Änderung.