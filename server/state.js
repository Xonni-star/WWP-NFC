'use strict';

const crypto = require('crypto');

const isoDate = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v || '').slice(0, 10));
const timeStr = (v) => String(v || '').slice(0, 5);
const nowIso = () => new Date().toISOString();
const hashPassword = (password) => { const salt = crypto.randomBytes(16).toString('hex'); const hash = crypto.scryptSync(password, salt, 64, { N: 2 ** 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }).toString('hex'); return `scrypt$32768$8$1$${salt}$${hash}`; };

function stripSecrets(company = {}) {
  const c = { ...company };
  for (const key of ['emailApiKey', 'smtpPass', 'smtpHost', 'smtpUser', 'smtpPort', 'emailProvider', 'emailEndpoint']) delete c[key];
  return c;
}

async function readState(pool) {
  const [employees, customers, sites, shifts, absences, requests, coverages, changeLog, changeSeen, settings, meta, versions, users] = await Promise.all([
    pool.query('SELECT data FROM employees ORDER BY id'),
    pool.query('SELECT data FROM customers ORDER BY id'),
    pool.query('SELECT data FROM sites ORDER BY id'),
    pool.query('SELECT data FROM shifts ORDER BY date, start_time, id'),
    pool.query('SELECT data FROM absences ORDER BY date, id'),
    pool.query('SELECT data FROM requests ORDER BY id'),
    pool.query('SELECT data FROM coverages ORDER BY from_date, id'),
    pool.query('SELECT data FROM change_log ORDER BY at, id'),
    pool.query('SELECT employee_id, seen_at FROM change_seen'),
    pool.query('SELECT data FROM settings WHERE id = 1'),
    pool.query('SELECT version, last_dispatch_at, highlights_cleared_at FROM meta WHERE id = 1'),
    pool.query('SELECT * FROM schedule_versions ORDER BY created_at DESC'),
    pool.query('SELECT id, email, name, role, employee_id, site_ids, status FROM users ORDER BY id')
  ]);

  const company = stripSecrets(settings.rows[0]?.data || {});
  const m = meta.rows[0] || { version: 1, last_dispatch_at: null, highlights_cleared_at: null };
  return {
    users: users.rows.map(u => ({ id: u.id, email: u.email, name: u.name, role: u.role, employeeId: u.employee_id, siteIds: u.site_ids || [], status: u.status })),
    employees: employees.rows.map(r => r.data),
    customers: customers.rows.map(r => r.data),
    sites: sites.rows.map(r => r.data),
    shifts: shifts.rows.map(r => r.data),
    absences: absences.rows.map(r => r.data),
    requests: requests.rows.map(r => r.data),
    coverages: coverages.rows.map(r => r.data),
    changeLog: changeLog.rows.map(r => r.data),
    changeSeen: Object.fromEntries(changeSeen.rows.map(r => [r.employee_id, r.seen_at.toISOString()])),
    lastDispatchAt: m.last_dispatch_at ? m.last_dispatch_at.toISOString() : '',
    highlightsClearedAt: m.highlights_cleared_at ? m.highlights_cleared_at.toISOString() : '',
    scheduleArchives: versions.rows.map(v => ({
      id: `ver-${v.id}`, version: v.version, siteId: v.site_id, siteName: v.site_name,
      month: v.month, monthLabel: v.month_label, createdAt: v.created_at.toISOString(),
      createdBy: v.created_by, recipients: v.recipients, shiftCount: v.shift_count,
      storage: 'server', snapshot: v.snapshot
    })),
    company,
    published: true,
    activeUserId: null,
    _version: m.version
  };
}

function activeCoverages(state, userId, today = isoDate(new Date())) {
  return (state.coverages || []).filter(c => c.userId === userId && c.from <= today && today <= c.to);
}

// Gemeinsame Objektbereichslogik fuer Hauptsystem, DMS und Wachbuch:
// Vollrollen sehen alles, Objektleitung die eigenen site_ids plus am Stichtag
// aktive Vertretungen (coverages). Andere Rollen haben keinen Objektbereich.
function scopedSiteIdsFor(user, coverages = [], today = isoDate(new Date())) {
  if (['management', 'admin', 'dispatcher'].includes(user.role)) return { full: true, siteIds: null };
  if (user.role !== 'site_lead') return { full: false, siteIds: [] };
  return {
    full: false,
    siteIds: [...new Set([
      ...(user.siteIds || []),
      ...(coverages || []).filter(c => c && c.userId === user.id && c.from && c.to && c.from <= today && today <= c.to).map(c => c.siteId)
    ])]
  };
}

function scopeFor(state, user, today = isoDate(new Date())) {
  const full = ['management', 'admin', 'dispatcher'].includes(user.role);
  if (full) return { full: true, siteIds: null, employeeIds: null };
  if (user.role === 'employee') {
    const own = state.employees.find(e => e.id === user.employeeId);
    return { full: false, siteIds: [], employeeIds: own ? [own.id] : [] };
  }
  const siteIds = scopedSiteIdsFor(user, state.coverages || [], today).siteIds;
  // Aktueller Mitarbeiterbereich: Grundzuweisung (e.sites) oder eine am
  // Stichtag gueltige befristete Zuweisung. Abgelaufene/kuenftige befristete
  // Zuweisungen und historische Dienste begruenden KEINE aktuelle Sichtbarkeit
  // von Personal-/Abwesenheitsdaten (die Dienste selbst bleiben objektbezogen
  // sichtbar). Massgeblich ist dasselbe Datumsformat (YYYY-MM-DD) wie in
  // employees.tempAssignments.
  const employeeIds = (state.employees || []).filter(e =>
    (e.sites || []).some(id => siteIds.includes(id)) ||
    (e.tempAssignments || []).some(t => t && t.siteId && t.from && t.to
      && siteIds.includes(t.siteId) && t.from <= today && today <= t.to)
  ).map(e => e.id);
  return { full: false, siteIds, employeeIds };
}

function filterStateForUser(fullState, user) {
  const state = { ...fullState, company: stripSecrets(fullState.company) };
  state.activeUserId = user.id;
  const fullRole = ['management', 'admin', 'dispatcher'].includes(user.role);
  state.users = fullRole ? (fullState.users || []) : [{ id: user.id, name: user.name, email: user.email, role: user.role, employeeId: user.employeeId, siteIds: user.siteIds || [], status: 'Aktiv' }];
  if (fullRole) return state;

  const scope = scopeFor(fullState, user);
  if (user.role === 'employee') {
    state.employees = state.employees.filter(e => e.id === user.employeeId);
    state.shifts = state.shifts.filter(s => s.employeeId === user.employeeId);
    state.absences = state.absences.filter(a => a.employeeId === user.employeeId);
    state.requests = state.requests.filter(r => r.employeeId === user.employeeId);
    const ownSiteIds = [...new Set(state.shifts.map(s => s.siteId))];
    state.sites = state.sites.filter(s => ownSiteIds.includes(s.id));
    state.customers = state.customers.filter(c => state.sites.some(s => s.customerId === c.id));
    state.changeLog = [];
    state.scheduleArchives = [];
    state.coverages = [];
    state.changeSeen = user.employeeId && state.changeSeen[user.employeeId] ? { [user.employeeId]: state.changeSeen[user.employeeId] } : {};
    return state;
  }

  state.sites = state.sites.filter(s => scope.siteIds.includes(s.id));
  state.employees = state.employees.filter(e => scope.employeeIds.includes(e.id));
  state.shifts = state.shifts.filter(s => scope.siteIds.includes(s.siteId));
  state.absences = state.absences.filter(a => scope.employeeIds.includes(a.employeeId));
  state.requests = state.requests.filter(r => scope.employeeIds.includes(r.employeeId));
  state.changeLog = state.changeLog.filter(c => (c.siteId && scope.siteIds.includes(c.siteId)) || (c.employeeId && scope.employeeIds.includes(c.employeeId)));
  state.scheduleArchives = state.scheduleArchives.filter(a => scope.siteIds.includes(a.siteId));
  state.coverages = state.coverages.filter(c => c.userId === user.id);
  state.changeSeen = Object.fromEntries(Object.entries(state.changeSeen).filter(([id]) => scope.employeeIds.includes(id)));
  state.customers = state.customers.filter(c => state.sites.some(s => s.customerId === c.id));
  return state;
}

async function replaceTable(client, table, rows, mapper, protectedIds = []) {
  if (protectedIds.length) {
    await client.query(`DELETE FROM ${table} WHERE id <> ALL($1)`, [protectedIds]);
  } else {
    await client.query(`DELETE FROM ${table}`);
  }
  for (const row of rows) await client.query(mapper.sql, mapper.params(row));
}

// Rows referenced by time tracking (terminals, badges, events, accounts) use
// ON DELETE RESTRICT. Upsert incoming rows and delete only ids that are gone
// from the incoming state and no longer referenced.
async function syncReferencedTable(client, table, rows, mapper, failures = [], skippedDeletes = []) {
  // Jede Zeile einzeln mit SAVEPOINT, damit ein fehlerhafter Datensatz die
  // Transaktion nicht in einen abgebrochenen Zustand bringt. Der Fehler wird
  // aber NICHT verschluckt: er landet in `failures`, und der Aufrufer rollt
  // die gesamte Speicherung zurueck und meldet ihn an den Client.
  let index = 0;
  for (const row of rows) {
    const savepoint = `sync_${table}_${index++}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      await client.query(mapper.sql, mapper.params(row));
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`).catch(() => {});
      console.error(`syncReferencedTable(${table}): Zeile ${row?.id} nicht gespeichert -`, error.message);
      failures.push({ table, id: row?.id ?? null, code: error.code || null, message: String(error.message || error).slice(0, 300) });
    }
  }
  const ids = rows.map((row) => row.id);
  const candidates = await client.query(`SELECT id FROM ${table}`);
  for (const { id } of candidates.rows) {
    if (!ids.includes(id)) {
      // Auch das Loeschen mit SAVEPOINT: ein fremd referenzierter Datensatz
      // (23503) darf die Transaktion nicht abbrechen - sonst scheitert das
      // gesamte Speichern mit "current transaction is aborted".
      await client.query('SAVEPOINT sync_delete');
      try {
        await client.query(`DELETE FROM ${table} WHERE id=$1`, [id]);
        await client.query('RELEASE SAVEPOINT sync_delete');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT sync_delete').catch(() => {});
        if (error.code !== '23503') throw error;
        // Fremd referenziert (z. B. Zeiterfassung): Datensatz bleibt erhalten
        // und wird als Warnung zurueckgemeldet statt still uebersprungen.
        skippedDeletes.push({ table, id, code: error.code, message: String(error.message || error).slice(0, 300) });
      }
    }
  }
}

async function applyStatePatch(pool, user, incoming, baseVersion) {
  const client = await pool.connect();
  const failures = [];
  const skippedDeletes = [];
  try {
    await client.query('BEGIN');
    const metaRes = await client.query('SELECT version FROM meta WHERE id = 1 FOR UPDATE');
    const currentVersion = metaRes.rows[0]?.version || 1;
    if (Number(baseVersion) !== Number(currentVersion)) {
      await client.query('ROLLBACK');
      return { conflict: true, version: currentVersion };
    }
    const current = await readState(pool); // outside transaction read is okay for scope; writes below are transactional
    const scope = scopeFor(current, user);
    const full = ['management', 'admin', 'dispatcher'].includes(user.role);
    if (!full && user.role !== 'site_lead' && user.role !== 'employee') {
      await client.query('ROLLBACK');
      return { forbidden: true };
    }
    const incomingState = incoming || {};
    // Benutzer/Administration sind ausschliesslich fuer Admin, Geschaeftsfuehrung
    // und Disposition frei. Der SPA-State eines Mitarbeiters/Objektleitungen
    // enthaelt das eigene Konto; fremde Konten, Rollen- oder Berechtigungs-
    // aenderungen in einem Teil-PATCH werden abgewiesen (403), statt sie zu
    // stillschweigend zu ignorieren.
    if (!full && Array.isArray(incomingState.users)
      && incomingState.users.some(u => u && String(u.id) !== String(user.id))) {
      await client.query('ROLLBACK');
      return { forbidden: true };
    }

    if (user.role === 'employee') {
      const existingOwn = new Map(current.requests.filter(r => r.employeeId === user.employeeId).map(r => [r.id, r]));
      const ownById = new Map(existingOwn);
      for (const r of incomingState.requests || []) {
        if (r.employeeId !== user.employeeId) continue;
        if (existingOwn.has(r.id)) continue;
        const id = String(r.id || '').slice(0, 100);
        if (!id) continue;
        const request = {
          id,
          employeeId: r.employeeId,
          type: String(r.type || 'Urlaub').slice(0, 30),
          from: String(r.from || '').slice(0, 10),
          to: String(r.to || r.from || '').slice(0, 10),
          note: String(r.note || '').slice(0, 1000),
          status: 'offen',
          createdAt: nowIso(),
          decidedBy: null,
          decidedAt: null
        };
        if (/^\d{4}-\d{2}-\d{2}$/.test(request.from) &&
            /^\d{4}-\d{2}-\d{2}$/.test(request.to) &&
            request.from <= request.to) {
          ownById.set(id, request);
        }
      }
      const own = [...ownById.values()];
      await client.query('DELETE FROM requests WHERE employee_id = $1', [user.employeeId]);
      for (const r of own) await client.query(
        'INSERT INTO requests (id, employee_id, status, data) VALUES ($1,$2,$3,$4)',
        [r.id, r.employeeId, r.status || 'offen', r]
      );
      if (incomingState.changeSeen && user.employeeId && incomingState.changeSeen[user.employeeId]) {
        await client.query(
          'INSERT INTO change_seen (employee_id, seen_at) VALUES ($1,$2) ON CONFLICT (employee_id) DO UPDATE SET seen_at = EXCLUDED.seen_at',
          [user.employeeId, incomingState.changeSeen[user.employeeId]]
        );
      }
    } else if (user.role === 'site_lead') {
      const allowedEmployees = new Set(scope.employeeIds);
      const allowedSites = new Set(scope.siteIds);
      // Teil-PATCH: Bereiche, die nicht in der Nutzlast stehen, bleiben unberührt.
      const hasShifts = Array.isArray(incomingState.shifts);
      const hasAbsences = Array.isArray(incomingState.absences);
      const hasRequests = Array.isArray(incomingState.requests);
      const shifts = hasShifts ? incomingState.shifts.filter(s => allowedSites.has(s.siteId) && (!s.employeeId || allowedEmployees.has(s.employeeId))) : [];
      const absences = hasAbsences ? incomingState.absences.filter(a => allowedEmployees.has(a.employeeId)) : [];
      const existingRequests = new Map(current.requests.map(r => [r.id, r]));
      const requests = (hasRequests ? incomingState.requests : [])
        .filter(r => allowedEmployees.has(r.employeeId))
        .map(r => {
          const existing = existingRequests.get(r.id);
          if (existing) return existing;
          if (!r.from || !r.to) return null;
          return {
            id: r.id,
            employeeId: r.employeeId,
            type: String(r.type || 'Urlaub').slice(0, 30),
            from: String(r.from).slice(0, 10),
            to: String(r.to).slice(0, 10),
            note: String(r.note || '').slice(0, 1000),
            status: 'offen',
            createdAt: nowIso(),
            decidedBy: null,
            decidedAt: null
          };
        })
        .filter(Boolean);
      if (hasShifts) {
        const oldShifts = current.shifts.filter(s => allowedSites.has(s.siteId)).map(s => s.id);
        if (oldShifts.length) await client.query('DELETE FROM shifts WHERE id = ANY($1)', [oldShifts]);
        for (const s of shifts) await client.query('INSERT INTO shifts (id, site_id, date, start_time, end_time, employee_id, data) VALUES ($1,$2,$3,$4,$5,$6,$7)', [s.id, s.siteId, s.date, s.start, s.end, s.employeeId || null, s]);
      }
      if (hasAbsences) {
        const oldAbs = current.absences.filter(a => allowedEmployees.has(a.employeeId)).map(a => a.id);
        if (oldAbs.length) await client.query('DELETE FROM absences WHERE id = ANY($1)', [oldAbs]);
        for (const a of absences) await client.query('INSERT INTO absences (id, employee_id, date, data) VALUES ($1,$2,$3,$4)', [a.id, a.employeeId, a.date, a]);
      }
      if (hasRequests) {
        const oldReq = current.requests.filter(r => allowedEmployees.has(r.employeeId)).map(r => r.id);
        if (oldReq.length) await client.query('DELETE FROM requests WHERE id = ANY($1)', [oldReq]);
        for (const r of requests) await client.query('INSERT INTO requests (id, employee_id, status, data) VALUES ($1,$2,$3,$4)', [r.id, r.employeeId, r.status || 'offen', r]);
      }
      const logs = (incomingState.changeLog || []).filter(c => allowedSites.has(c.siteId) || allowedEmployees.has(c.employeeId));
      for (const c of logs) {
        const safeLog = {
          ...c,
          at: nowIso(),
          byName: user.name,
          byRole: user.role,
          reason: String(c.reason || '').slice(0, 1000)
        };
        await client.query(
          'INSERT INTO change_log (id, at, employee_id, site_id, data) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING',
          [c.id, safeLog.at, c.employeeId || null, c.siteId || null, safeLog]
        );
      }
    } else {
      // Full business scope. Company settings only for management/admin; users never through this endpoint.
      // PATCH heißt: nur die tatsächlich übermittelten Bereiche werden ersetzt.
      // Fehlt ein Bereich in der Nutzlast (Teil-PATCH, z. B. nur Schichten),
      // bleibt die zugehörige Tabelle unangetastet. Sonst würde ein Teil-PATCH
      // alle nicht genannten Mitarbeiter/Objekte/Anträge löschen.
      if (Array.isArray(incomingState.employees)) {
        // Terminals, tags, events and time accounts reference employees/sites
        // with ON DELETE RESTRICT: upsert in place, never delete referenced rows.
        await syncReferencedTable(
          client, 'employees', incomingState.employees,
          { sql: 'INSERT INTO employees (id, number, data) VALUES ($1,$2,$3) ON CONFLICT (id) DO UPDATE SET number=EXCLUDED.number, data=EXCLUDED.data', params: employee => [employee.id, employee.number || '', employee] },
          failures, skippedDeletes
        );
      }
      if (Array.isArray(incomingState.customers)) {
        await replaceTable(client, 'customers', incomingState.customers, { sql: 'INSERT INTO customers (id, data) VALUES ($1,$2)', params: c => [c.id, c] });
      }
      if (Array.isArray(incomingState.sites)) {
        await syncReferencedTable(
          client, 'sites', incomingState.sites,
          { sql: 'INSERT INTO sites (id, customer_id, data) VALUES ($1,$2,$3) ON CONFLICT (id) DO UPDATE SET customer_id=EXCLUDED.customer_id, data=EXCLUDED.data', params: site => [site.id, site.customerId || null, site] },
          failures, skippedDeletes
        );
      }
      if (Array.isArray(incomingState.shifts)) {
        await syncReferencedTable(client, 'shifts', incomingState.shifts, { sql: 'INSERT INTO shifts (id, site_id, date, start_time, end_time, employee_id, data) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO UPDATE SET site_id=EXCLUDED.site_id, date=EXCLUDED.date, start_time=EXCLUDED.start_time, end_time=EXCLUDED.end_time, employee_id=EXCLUDED.employee_id, data=EXCLUDED.data', params: s => [s.id, s.siteId, s.date, s.start, s.end, s.employeeId || null, s] }, failures, skippedDeletes);
      }
      if (Array.isArray(incomingState.absences)) {
        await replaceTable(client, 'absences', incomingState.absences, { sql: 'INSERT INTO absences (id, employee_id, date, data) VALUES ($1,$2,$3,$4)', params: a => [a.id, a.employeeId, a.date, a] });
      }
      if (Array.isArray(incomingState.requests)) {
        const existingRequests = new Map(current.requests.map(r => [r.id, r]));
        const safeRequests = incomingState.requests.map(r => {
          const existing = existingRequests.get(r.id);
          if (existing) return existing;
          if (!r.employeeId || !r.from || !r.to) return null;
          return {
            id: r.id,
            employeeId: r.employeeId,
            type: String(r.type || 'Urlaub').slice(0, 30),
            from: String(r.from).slice(0, 10),
            to: String(r.to).slice(0, 10),
            note: String(r.note || '').slice(0, 1000),
            status: 'offen',
            createdAt: nowIso(),
            decidedBy: null,
            decidedAt: null
          };
        }).filter(r => r && /^\d{4}-\d{2}-\d{2}$/.test(r.from) && /^\d{4}-\d{2}-\d{2}$/.test(r.to) && r.from <= r.to);
        await replaceTable(client, 'requests', safeRequests, { sql: 'INSERT INTO requests (id, employee_id, status, data) VALUES ($1,$2,$3,$4)', params: r => [r.id, r.employeeId, r.status || 'offen', r] });
      }
      for (const c of incomingState.changeLog || []) {
        const safeLog = {
          ...c,
          at: nowIso(),
          byName: user.name,
          byRole: user.role,
          reason: String(c.reason || '').slice(0, 1000)
        };
        const entryId = c.id || `chg-${crypto.randomUUID()}`;
        await client.query(
          'INSERT INTO change_log (id, at, employee_id, site_id, data) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING',
          [entryId, safeLog.at, c.employeeId || null, c.siteId || null, { ...safeLog, id: entryId }]
        );
      }
      if (user.role === 'admin' || user.role === 'management') {
        // Auch hier gilt: ohne users/coverages in der Nutzlast bleiben Konten
        // und Vertretungen unverändert (Teil-PATCH).
        if (Array.isArray(incomingState.users)) {
          const incomingUsers = incomingState.users;
          for (const u of incomingUsers) {
            if (!u.id || !u.email || !u.role) continue;
            const existing = await client.query('SELECT password_hash FROM users WHERE id = $1', [u.id]);
            const pass = String(u.password || '');
            const passwordHash = pass ? hashPassword(pass) : (existing.rows[0]?.password_hash || hashPassword(crypto.randomBytes(24).toString('hex')));
            await client.query(
              `INSERT INTO users (id,email,name,role,password_hash,employee_id,site_ids,status)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
               ON CONFLICT (id) DO UPDATE SET email=EXCLUDED.email,name=EXCLUDED.name,role=EXCLUDED.role,password_hash=EXCLUDED.password_hash,employee_id=EXCLUDED.employee_id,site_ids=EXCLUDED.site_ids,status=EXCLUDED.status`,
              [u.id, u.email, u.name || u.email, u.role, passwordHash, u.employeeId || null, JSON.stringify(u.siteIds || []), u.status || 'Aktiv']
            );
            if (pass) await client.query('DELETE FROM sessions WHERE user_id=$1', [u.id]);
          }
          const keep = incomingUsers.map(u => u.id).filter(Boolean);
          if (keep.length) await client.query('DELETE FROM users WHERE id <> ALL($1) AND id <> $2', [keep, user.id]);
          const adminCount = await client.query("SELECT count(*)::int AS n FROM users WHERE role='admin' AND status='Aktiv'");
          if (adminCount.rows[0].n < 1) {
            await client.query('ROLLBACK');
            return { validation: 'Mindestens ein aktiver Administrator muss erhalten bleiben.' };
          }
        }
        if (Array.isArray(incomingState.coverages)) {
          await client.query('DELETE FROM coverages');
          for (const c of incomingState.coverages) {
            // Die Nutzlast kann Coverage-Datensaetze ohne id enthalten (z. B.
            // fuer aeltere/geseedete Datensaetze). Die id ist die Primatschluessel
            // und darf nicht null sein: eine neue id erzeugen und im gespeicherten
            // Datensatz wieder findbar machen, statt den ganzen Save abzulehnen.
            const coverageId = String(c.id || crypto.randomUUID());
            const coverageData = { ...c, id: coverageId };
            await client.query('INSERT INTO coverages (id, user_id, site_id, from_date, to_date, data) VALUES ($1,$2,$3,$4,$5,$6)', [coverageId, c.userId, c.siteId, c.from, c.to, coverageData]);
          }
        }
        if (incomingState.company) await client.query('INSERT INTO settings (id, data) VALUES (1,$1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data', [stripSecrets(incomingState.company)]);
        if (incomingState.lastDispatchAt !== undefined || incomingState.highlightsClearedAt !== undefined) {
          await client.query('UPDATE meta SET last_dispatch_at = $1, highlights_cleared_at = $2 WHERE id = 1', [incomingState.lastDispatchAt || null, incomingState.highlightsClearedAt || null]);
        }
      }
    }

    if (failures.length) {
      // Keine stillschweigend uebersprungenen Daten: nichts wird gespeichert,
      // der Client bekommt die betroffenen Datensaetze und Gruende zurueck.
      await client.query('ROLLBACK');
      return { failed: failures.slice(0, 20), failedCount: failures.length, skippedDeletes: [] };
    }

    const updated = await client.query('UPDATE meta SET version = version + 1 WHERE id = 1 RETURNING version');
    await client.query('COMMIT');
    if (skippedDeletes.length) {
      console.warn(`PATCH /api/state: ${skippedDeletes.length} referenzierte Datensaetze nicht geloescht`, JSON.stringify(skippedDeletes.slice(0, 5)));
    }
    return { version: updated.rows[0].version, skippedDeletes };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { readState, filterStateForUser, applyStatePatch, scopeFor, scopedSiteIdsFor, stripSecrets, nowIso };
