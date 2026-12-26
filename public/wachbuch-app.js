// Online-Wachbuch: SPA-Ansicht, Eingabe, Nachtragen/Stornieren, Anhänge,
// Audit-Integrität. Alle Berechtigungen und Objektzuordnungen prüft der
// Server; dieser Client liefert nur Formularwerte und zeigt Servermeldungen.
(function () {
  'use strict';

  const state = {
    meta: null,
    entries: [],
    total: 0,
    filters: { q: '', status: '', category: '', site: '', employee: '' },
    detail: null,
    form: null,
    cancelId: null,
    audit: null,
    issues: { count: 0, issues: [] },
    token: 0,
    filterTimer: null,
    csrf: null
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));

  const dateTime = new Intl.DateTimeFormat('de-DE', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
  const dateOnly = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });

  function fmtDateTime(value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? esc(value) : esc(dateTime.format(d));
  }
  function fmtDate(value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? esc(value) : esc(dateOnly.format(d));
  }
  function toLocalInput(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fromLocalInput(value) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) throw new Error('Ungültiges Datum/Uhrzeit');
    return d.toISOString();
  }

  function typeLabel(type) {
    return {
      vorfall: 'Vorfall', hinweis: 'Hinweis', notiz: 'Notiz', mangel: 'Mangel',
      besuch: 'Besuch', post: 'Post/Paket', sonstiges: 'Sonstiges'
    }[type] || (type ? String(type) : 'Vorfall');
  }
  function statusPill(status) {
    if (status === 'cancelled') return '<span class="pill pill-red">Storniert</span>';
    if (status === 'amended') return '<span class="pill pill-orange">Nachtragen</span>';
    return '<span class="pill pill-green">Aktiv</span>';
  }
  function revisionAction(action) {
    if (action === 'amend') return 'Nachtragen';
    if (action === 'cancel') return 'Stornierung';
    return action || 'Änderung';
  }

  function employeeLabel(id) {
    const e = state.meta?.employees?.find((x) => x.id === id);
    return e ? `${e.first || ''} ${e.last || ''}`.trim() || e.id : esc(id);
  }
  function siteLabel(id) {
    const s = state.meta?.sites?.find((x) => x.id === id);
    return s ? esc(s.name) : esc(id);
  }
  function filteredShifts(employeeId, siteId) {
    return (state.meta?.shifts || []).filter((s) => {
      if (employeeId && s.employee_id !== employeeId) return false;
      if (siteId && s.site_id !== siteId) return false;
      return true;
    });
  }

  async function ensureCsrf() {
    if (state.csrf) return state.csrf;
    const me = await fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json());
    state.csrf = me.csrfToken;
    return state.csrf;
  }

  async function api(method, path, body) {
    const token = await ensureCsrf();
    const headers = { 'x-csrf-token': token };
    let payload;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { /* leerer oder nicht-JSON-Response */ }
    if (!res.ok) {
      const error = new Error(data?.error?.message || `HTTP ${res.status}`);
      error.status = res.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function toast(message, isError = false) {
    let el = document.getElementById('wb-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'wb-toast';
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.className = 'wb-toast' + (isError ? ' error' : '');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.remove(), 4200);
  }

  function renderFilters() {
    if (!state.meta) return;
    const category = $('#wb-filter-category');
    if (category) {
      category.innerHTML = '<option value="">Alle Kategorien</option>' +
        state.meta.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    }
    const site = $('#wb-filter-site');
    if (site) {
      site.innerHTML = '<option value="">Alle Objekte</option>' +
        state.meta.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    }
    const employee = $('#wb-filter-employee');
    if (employee) {
      if (state.meta.role === 'employee') {
        employee.closest('.form-field')?.style.setProperty('display', 'none', 'important');
      } else {
        employee.closest('.form-field')?.style.removeProperty('display');
        employee.innerHTML = '<option value="">Alle Mitarbeiter</option>' +
          state.meta.employees.map((e) => {
            const name = `${e.first || ''} ${e.last || ''}`.trim() || e.id;
            return `<option value="${esc(e.id)}">${esc(name)}</option>`;
          }).join('');
      }
    }
  }

  function renderStats() {
    const active = state.entries.filter((e) => e.status === 'active' || e.status === 'amended').length;
    const cancelled = state.entries.filter((e) => e.status === 'cancelled').length;
    const attachments = state.entries.reduce((sum, e) => sum + Number(e.attachment_count || 0), 0);
    return `<div class="wb-stats">
      <div class="wb-stat"><span>Treffer</span><strong>${state.total}</strong><small>Einträge im Bereich</small></div>
      <div class="wb-stat"><span>Aktiv / nachgetragen</span><strong>${active}</strong><small>auf dieser Seite</small></div>
      <div class="wb-stat"><span>Storniert</span><strong>${cancelled}</strong><small>mit Begründung</small></div>
      <div class="wb-stat"><span>Anhänge</span><strong>${attachments}</strong><small>in der Liste</small></div>
    </div>`;
  }

  function renderList() {
    const host = $('#wb-list');
    if (!host) return;
    if (!state.entries.length) {
      host.innerHTML = '<div class="wb-empty"><b>Keine Einträge gefunden</b>Passen Such- oder Filterkriterien nicht zu den Daten. Erstelle einen neuen Eintrag oder gleiche die Filter an.</div>';
      return;
    }
    host.innerHTML = `<div class="wb-table-wrap"><table>
      <thead><tr><th>Ereigniszeit</th><th>Mitarbeiter</th><th>Objekt</th><th>Kategorie</th><th>Art</th><th>Titel / Notiz</th><th>Status</th><th>Rev.</th><th>Anh.</th></tr></thead>
      <tbody>${state.entries.map((e) => `<tr class="wb-row" data-wa="open" data-id="${esc(e.id)}" tabindex="0" role="button" aria-label="Eintrag öffnen">
        <td>${fmtDateTime(e.occurred_at)}</td>
        <td>${esc(e.employee_name)}</td>
        <td>${esc(e.site_name)}</td>
        <td>${esc(e.category_name)} <span class="wb-muted">(${esc(e.category_code)})</span></td>
        <td>${esc(typeLabel(e.entry_type))}</td>
        <td><b>${esc(e.title)}</b>${e.status === 'cancelled' && e.cancelled_reason ? `<div class="wb-cancel-reason">Stornierung: ${esc(e.cancelled_reason)}</div>` : ''}</td>
        <td>${statusPill(e.status)}</td>
        <td>${esc(e.revision)}</td>
        <td>${Number(e.attachment_count || 0)}</td>
      </tr>`).join('')}</tbody>
    </table></div>`;
  }

  function renderNotice() {
    if (!state.issues || !state.issues.count) return '';
    const first = state.issues.issues.slice(0, 3).map((i) => esc(i.reason || i.status)).join(' · ');
    return `<div class="wb-notice"><strong>Objektzuweisungen prüfen:</strong> ${state.issues.count} Mitarbeiter/Mitarbeiterin(n) ohne eindeutige aktive Zuweisung. ${first}</div>`;
  }

  function renderAudit() {
    if (!state.meta || !['management', 'admin'].includes(state.meta.role)) return '';
    const audit = state.audit;
    let result = 'Noch nicht geprüft.';
    let pill = '<span class="pill pill-gray">Bereit</span>';
    if (audit?.error) {
      result = esc(audit.error);
      pill = '<span class="pill pill-red">Fehler</span>';
    } else if (audit?.verify) {
      if (audit.verify.ok) {
        result = `Die Kette ist gültig (${audit.verify.checked} Einträge geprüft).`;
        pill = '<span class="pill pill-green">Kette gültig</span>';
      } else {
        result = `Prüffehler: ${esc(audit.verify.firstInvalid?.reason || 'unbekannt')}`;
        pill = '<span class="pill pill-red">Prüffehler</span>';
      }
    } else if (audit) {
      result = `${audit.count || 0} Audit-Einträge vorhanden.`;
      pill = '<span class="pill pill-blue">Geladen</span>';
    }
    return `<section class="panel wb-audit">
      <div class="panel-head"><div><h2>Audit & Integrität</h2><p>Append-only-Kette; jede Änderung bleibt nachvollziehbar.</p></div><button class="btn btn-sm" data-wa="verify-audit">Kette prüfen</button></div>
      <div class="wb-audit-result">${pill} <span>${result}</span></div>
    </section>`;
  }

  function renderAll() {
    renderFilters();
    const stats = $('#wb-stats');
    if (stats) stats.innerHTML = renderStats();
    renderList();
    const count = $('#wb-count');
    if (count) count.textContent = `${state.total} Einträge`;
    const notice = $('#wb-notice');
    if (notice) notice.innerHTML = renderNotice();
    const audit = $('#wb-audit');
    if (audit) audit.innerHTML = renderAudit();
  }

  async function loadMeta() {
    state.meta = await api('GET', '/api/wachbuch/meta');
  }

  async function loadEntries() {
    const params = new URLSearchParams({ limit: '200' });
    if (state.filters.q) params.set('q', state.filters.q);
    if (state.filters.status) params.set('status', state.filters.status);
    if (state.filters.category) params.set('categoryId', state.filters.category);
    if (state.filters.site) params.set('siteId', state.filters.site);
    if (state.filters.employee && state.meta?.role !== 'employee') params.set('employeeId', state.filters.employee);
    const data = await api('GET', `/api/wachbuch/entries?${params.toString()}`);
    state.entries = data.entries || [];
    state.total = data.total || 0;
  }

  async function loadAudit() {
    if (!state.meta || !['management', 'admin'].includes(state.meta.role)) return;
    try {
      const [audit, verify] = await Promise.all([
        api('GET', '/api/wachbuch/audit?limit=100'),
        api('POST', '/api/wachbuch/audit/verify', { limit: 1000 })
      ]);
      state.audit = { count: audit.count || 0, entries: audit.entries || [], verify };
    } catch (error) {
      state.audit = { error: error.message };
    }
  }

  async function loadAll(token) {
    console.log('WB LOAD ALL', token, state.token);
    if (token !== state.token) return;
    try {
      await loadMeta();
      renderFilters();
      await loadEntries();
      try {
        state.issues = await api('GET', '/api/wachbuch/object-assignment-issues');
      } catch (_) {
        state.issues = { count: 0, issues: [] };
      }
      if (['management', 'admin'].includes(state.meta.role)) await loadAudit();
      renderAll();
    } catch (error) {
      const host = $('#wb-list');
      if (host) host.innerHTML = `<div class="wb-error">${esc(error.message)}</div>`;
      const stats = $('#wb-stats');
      if (stats) stats.innerHTML = '';
    }
  }

  function renderDetail(data) {
    const e = data.entry;
    const revisions = data.revisions || [];
    const attachments = data.attachments || [];
    const canEdit = Boolean(e.permissions?.canEdit);
    const revisionRows = revisions.length ? revisions.map((r) => `<div class="wb-revision">
      <div><b>${esc(revisionAction(r.action))}</b> · Rev. ${esc(r.revision)} <span class="wb-muted">${fmtDateTime(r.created_at)}</span></div>
      ${r.reason ? `<div class="wb-reason">Grund: ${esc(r.reason)}</div>` : ''}
      <details><summary>Vorher/Nachher anzeigen</summary><pre>${esc(JSON.stringify({ before: r.before || {}, after: r.after || {} }, null, 2))}</pre></details>
    </div>`).join('') : '<div class="wb-empty">Noch keine Änderungen.</div>';
    const attachmentRows = attachments.length ? attachments.map((a) => `<div class="wb-attachment">
      <a href="${esc(a.download_url)}" download>${esc(a.original_name)}</a>
      <span class="wb-muted">${esc(a.mime_type)} · ${Number(a.size_bytes || 0).toLocaleString('de-DE')} Byte</span>
      <span class="wb-muted">${fmtDateTime(a.created_at)}</span>
    </div>`).join('') : '<div class="wb-empty">Keine Anhänge.</div>';
    return `<div class="modal-backdrop" data-wa="backdrop-detail">
      <div class="modal wb-modal" role="dialog" aria-modal="true" aria-labelledby="wb-detail-title">
        <div class="modal-head">
          <div><div class="eyebrow">Eintrag ${esc(e.entry_no)} · Rev. ${esc(e.revision)}</div><h2 id="wb-detail-title">${esc(e.title)}</h2></div>
          <button class="modal-close" data-wa="close-detail" aria-label="Schließen">×</button>
        </div>
        <div class="modal-body">
          <div class="wb-detail-head">${statusPill(e.status)}<span class="wb-muted">${fmtDateTime(e.occurred_at)}</span></div>
          <div class="wb-detail-grid">
            <div><span>Mitarbeiter</span><b>${esc(e.employee_name)}</b></div>
            <div><span>Objekt</span><b>${esc(e.site_name)}</b></div>
            <div><span>Kategorie</span><b>${esc(e.category_name)}</b></div>
            <div><span>Art</span><b>${esc(typeLabel(e.entry_type))}</b></div>
            <div><span>Zugehörigkeit</span><b>${esc(e.assignment_source || '-')}</b></div>
            <div><span>Quelle</span><b>${esc(e.source || '-')}</b></div>
          </div>
          <div class="wb-section"><h3>Freitext</h3><p class="wb-text">${esc(e.text)}</p></div>
          ${e.cancelled_reason ? `<div class="wb-warning">Stornierungsgrund: ${esc(e.cancelled_reason)}</div>` : ''}
          <div class="wb-section"><h3>Revisionen</h3><div class="wb-revisions">${revisionRows}</div></div>
          <div class="wb-section">
            <h3>Anhänge</h3>
            <div id="wb-attachments" class="wb-attachments">${attachmentRows}</div>
            <label class="wb-upload">Anhang hinzufügen<input type="file" data-wa="attach" data-id="${esc(e.id)}" accept="image/*,application/pdf"></label>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn" data-wa="close-detail">Schließen</button>
          ${canEdit ? '<button class="btn" data-wa="amend">Nachtragen</button><button class="btn wb-btn-danger" data-wa="cancel">Stornieren</button>' : ''}
        </div>
      </div>
    </div>`;
  }

  function openDetail(id) {
    api('GET', `/api/wachbuch/entries/${encodeURIComponent(id)}`)
      .then((data) => {
        state.detail = data;
        $('#wb-modal-root').innerHTML = renderDetail(data);
      })
      .catch((error) => toast(error.message, true));
  }

  function closeDetail() {
    state.detail = null;
    $('#wb-modal-root').innerHTML = '';
  }

  function renderForm(entry) {
    const isEdit = Boolean(entry);
    const isEmployee = state.meta?.role === 'employee';
    const employeeId = isEdit ? entry.employee_id : (state.meta?.employeeId || '');
    const siteId = isEdit ? entry.site_id : (state.meta?.sites?.[0]?.id || '');
    const categoryId = isEdit ? entry.category_id : (state.meta?.categories?.[0]?.id || '');
    const occurredAt = isEdit ? toLocalInput(entry.occurred_at) : toLocalInput(new Date(Date.now() - 30 * 60000).toISOString());
    const shiftId = isEdit ? (entry.shift_id || '') : '';
    const employeeOptions = (state.meta?.employees || []).map((e) => {
      const name = `${e.first || ''} ${e.last || ''}`.trim() || e.id;
      return `<option value="${esc(e.id)}"${e.id === employeeId ? ' selected' : ''}>${esc(name)}</option>`;
    }).join('');
    const siteOptions = (state.meta?.sites || []).map((s) =>
      `<option value="${esc(s.id)}"${s.id === siteId ? ' selected' : ''}>${esc(s.name)}</option>`).join('');
    const shiftOptions = `<option value="">Keine Schicht</option>` + filteredShifts(employeeId, siteId).map((s) =>
      `<option value="${esc(s.id)}"${s.id === shiftId ? ' selected' : ''}>${esc(fmtDate(s.date))} ${esc(s.start || '--:--')}–${esc(s.end || '--:--')}${s.label ? ' · ' + esc(s.label) : ''}</option>`
    ).join('');
    const categoryOptions = (state.meta?.categories || []).map((c) =>
      `<option value="${esc(c.id)}"${c.id === categoryId ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
    const employeeField = isEmployee
      ? `<div class="form-field"><label>Mitarbeiter</label><input value="${esc(employeeLabel(employeeId))}" disabled><input type="hidden" name="employeeId" value="${esc(employeeId)}"></div>`
      : `<div class="form-field"><label>Mitarbeiter</label><select name="employeeId" id="wb-employee" data-wb-change="employee">${employeeOptions}</select></div>`;
    return `<div class="modal-backdrop" data-wa="backdrop-form">
      <div class="modal wb-modal wb-form-modal" role="dialog" aria-modal="true" aria-labelledby="wb-form-title">
        <div class="modal-head"><div><div class="eyebrow">${isEdit ? 'Nachtragen / Ändern' : 'Neuer Eintrag'}</div><h2 id="wb-form-title">${isEdit ? 'Eintrag nachtragen' : 'Eintrag erfassen'}</h2></div><button class="modal-close" data-wa="close-form" aria-label="Schließen">×</button></div>
        <form id="wb-form" class="modal-body">
          <div class="form-grid">
            ${employeeField}
            <div class="form-field"><label>Objekt</label><select name="siteId" id="wb-site" data-wb-change="site">${siteOptions}</select></div>
            <div class="form-field"><label>Ereigniszeit</label><input type="datetime-local" name="occurredAt" id="wb-occuredAt" value="${esc(occurredAt)}" required data-wb-change="time"></div>
            <div class="form-field"><label>Kategorie</label><select name="categoryId" id="wb-category">${categoryOptions}</select></div>
            <div class="form-field"><label>Art</label><select name="entryType" id="wb-type">
              <option value="vorfall">Vorfall</option><option value="hinweis">Hinweis</option><option value="notiz">Notiz</option>
              <option value="mangel">Mangel</option><option value="besuch">Besuch</option><option value="post">Post/Paket</option><option value="sonstiges">Sonstiges</option>
            </select></div>
            <div class="form-field"><label>Schicht (optional)</label><select name="shiftId" id="wb-shift">${shiftOptions}</select></div>
            <div class="form-field wide"><label>Titel</label><input name="title" id="wb-title" value="${esc(isEdit ? entry.title : '')}" maxlength="240" required></div>
            <div class="form-field wide"><label>Freitext</label><textarea name="text" id="wb-text" rows="6" required>${esc(isEdit ? entry.text : '')}</textarea></div>
            ${isEdit ? '<div class="form-field wide"><label>Begründung (Pflicht, min. 3 Zeichen)</label><textarea name="reason" id="wb-reason" rows="2" required placeholder="Was wurde geändert und warum?"></textarea></div>' : ''}
          </div>
          <div id="wb-assignment-hint" class="wb-assignment-hint"></div>
          <div id="wb-form-error" class="validation-box critical" hidden></div>
          <div class="wb-form-hint">${isEmployee ? 'Als Mitarbeiter ist das Nachtragen nur innerhalb von 24 Stunden nach der Ereigniszeit möglich.' : 'Die Objektzuordnung wird serverseitig geprüft; ein Eintrag ohne eindeutige gültige Zuordnung wird abgelehnt.'}</div>
        </form>
        <div class="modal-footer">
          <button type="button" class="btn" data-wa="close-form">Abbrechen</button>
          <button type="button" class="btn btn-primary" data-wa="submit-form">${isEdit ? 'Änderung speichern' : 'Eintrag speichern'}</button>
        </div>
      </div>
    </div>`;
  }

  function openForm(entry) {
    state.form = { mode: entry ? 'edit' : 'new', entryId: entry?.id || null };
    $('#wb-modal-root').innerHTML = renderForm(entry);
    updateAssignmentHint();
  }

  function closeForm() {
    state.form = null;
    $('#wb-modal-root').innerHTML = '';
  }

  function openCancel(id) {
    state.cancelId = id;
    $('#wb-modal-root').innerHTML = `<div class="modal-backdrop" data-wa="backdrop-cancel">
      <div class="modal wb-modal" role="dialog" aria-modal="true" aria-labelledby="wb-cancel-title">
        <div class="modal-head"><div><div class="eyebrow">Stornierung</div><h2 id="wb-cancel-title">Eintrag stornieren</h2></div><button class="modal-close" data-wa="close-cancel" aria-label="Schließen">×</button></div>
        <form id="wb-cancel-form" class="modal-body">
          <div class="form-field wide"><label>Stornierungsgrund (Pflicht, min. 3 Zeichen)</label><textarea name="reason" rows="3" required placeholder="Warum wird der Eintrag storniert?"></textarea></div>
          <div id="wb-cancel-error" class="validation-box critical" hidden></div>
        </form>
        <div class="modal-footer"><button type="button" class="btn" data-wa="close-cancel">Abbrechen</button><button type="button" class="btn wb-btn-danger" data-wa="submit-cancel">Stornieren</button></div>
      </div>
    </div>`;
  }

  function closeCancel() {
    state.cancelId = null;
    $('#wb-modal-root').innerHTML = '';
  }

  function showFormError(message) {
    const box = $('#wb-form-error');
    if (box) { box.textContent = message; box.hidden = false; }
  }

  function showCancelError(message) {
    const box = $('#wb-cancel-error');
    if (box) { box.textContent = message; box.hidden = false; }
  }

  function updateAssignmentHint() {
    const form = $('#wb-form');
    const hint = $('#wb-assignment-hint');
    if (!form || !hint) return;
    const employeeId = form.elements.employeeId?.value || '';
    const siteId = form.elements.siteId?.value || '';
    const occurredAt = form.elements.occurredAt?.value || form.elements.wb-occuredAt?.value || '';
    if (!employeeId || !siteId || !occurredAt) { hint.textContent = ''; return; }
    const url = `/api/wachbuch/object-assignments?employeeId=${encodeURIComponent(employeeId)}&siteId=${encodeURIComponent(siteId)}&from=${encodeURIComponent(new Date(occurredAt).toISOString())}`;
    api('GET', url).then((data) => {
      const resolved = data.resolved;
      if (!resolved?.ok) {
        hint.className = 'wb-assignment-hint warning';
        hint.textContent = `Keine gültige Objektzuordnung: ${resolved?.reason || data.reason || 'bitte Objekt/Mitarbeiter prüfen'}`;
      } else if (resolved.multiple) {
        hint.className = 'wb-assignment-hint warning';
        hint.textContent = 'Mehrere Objekte zugewiesen. Bitte das gewünschte Objekt wählen.';
      } else {
        hint.className = 'wb-assignment-hint';
        hint.textContent = `Objektzuordnung: ${siteLabel(resolved.siteId)} (${resolved.assignment?.source || 'aktiv'}).`;
      }
    }).catch((error) => {
      hint.className = 'wb-assignment-hint warning';
      hint.textContent = `Zuordnung konnte nicht geprüft: ${error.message}`;
    });
  }

  function populateShifts() {
    const form = $('#wb-form');
    if (!form) return;
    const employeeId = form.elements.employeeId?.value || '';
    const siteId = form.elements.siteId?.value || '';
    const select = form.elements.shiftId;
    if (!select) return;
    const current = select.value;
    select.innerHTML = '<option value="">Keine Schicht</option>' + filteredShifts(employeeId, siteId).map((s) =>
      `<option value="${esc(s.id)}">${esc(fmtDate(s.date))} ${esc(s.start || '--:--')}–${esc(s.end || '--:--')}${s.label ? ' · ' + esc(s.label) : ''}</option>`
    ).join('');
    if (current && select.innerHTML.includes(`value="${esc(current)}"`)) select.value = current;
  }

  async function saveForm(form) {
    const fd = new FormData(form);
    const body = {
      employeeId: String(fd.get('employeeId') || state.meta?.employeeId || ''),
      siteId: String(fd.get('siteId') || ''),
      categoryId: String(fd.get('categoryId') || ''),
      entryType: String(fd.get('entryType') || 'vorfall'),
      title: String(fd.get('title') || ''),
      text: String(fd.get('text') || ''),
      occurredAt: fromLocalInput(String(fd.get('occurredAt') || '')),
      shiftId: fd.get('shiftId') ? String(fd.get('shiftId')) : null,
      source: 'web'
    };
    if (state.form?.mode === 'edit') body.reason = String(fd.get('reason') || '').trim();
    const errorBox = $('#wb-form-error');
    if (errorBox) { errorBox.hidden = true; }
    try {
      const entryId = state.form?.entryId || null;
      if (state.form?.mode === 'edit') {
        await api('POST', `/api/wachbuch/entries/${encodeURIComponent(entryId)}/amend`, body);
        closeForm();
        await loadAll(state.token);
        if (entryId) openDetail(entryId);
        toast('Änderung gespeichert.');
      } else {
        await api('POST', '/api/wachbuch/entries', body);
        closeForm();
        await loadAll(state.token);
        toast('Eintrag angelegt.');
      }
    } catch (error) {
      showFormError(error.message);
    }
  }

  async function submitCancel(form) {
    const reason = String(new FormData(form).get('reason') || '').trim();
    if (reason.length < 3) { showCancelError('Bitte einen Stornierungsgrund mit mindestens 3 Zeichen angeben.'); return; }
    try {
      await api('POST', `/api/wachbuch/entries/${encodeURIComponent(state.cancelId)}/cancel`, { reason });
      closeCancel();
      await loadAll(state.token);
      toast('Eintrag storniert.');
    } catch (error) {
      showCancelError(error.message);
    }
  }

  async function uploadAttachment(entryId, file) {
    try {
      const token = await ensureCsrf();
      const res = await fetch(`/api/wachbuch/entries/${encodeURIComponent(entryId)}/attachments`, {
        method: 'POST',
        headers: {
          'x-csrf-token': token,
          'x-file-name': file.name,
          'x-file-kind': 'file',
          'content-type': file.type || 'application/octet-stream'
        },
        body: file,
        credentials: 'same-origin'
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch (_) { /* ignore */ }
      if (!res.ok) throw new Error(data?.error?.message || `Upload fehlgeschlagen (HTTP ${res.status})`);
      toast('Anhang gespeichert.');
      openDetail(entryId);
    } catch (error) {
      toast(error.message, true);
    }
  }

  async function verifyAudit() {
    try {
      // Vollstaendige Kettenpruefung (kein limit): prueft alle Eintraege und
      // den gespeicherten Zustandshash.
      const verify = await api('POST', '/api/wachbuch/audit/verify', {});
      state.audit = { ...(state.audit || {}), verify };
      renderAll();
      toast(verify.ok ? 'Audit-Kette ist gültig.' : (verify.partial ? 'Audit-Prüfung unvollständig (Teilbereich).' : 'Audit-Prüfung findet Fehler.'));
    } catch (error) {
      toast(error.message, true);
    }
  }

  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-wa]');
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    const action = target.dataset.wa;
    if (action === 'backdrop-detail' || action === 'backdrop-form' || action === 'backdrop-cancel') {
      if (event.target !== target) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === 'backdrop-detail') closeDetail();
      else if (action === 'backdrop-form') closeForm();
      else closeCancel();
      return;
    }
    if (action === 'submit-form') {
      event.preventDefault();
      event.stopPropagation();
      const form = document.getElementById('wb-form');
      if (form) form.requestSubmit();
      return;
    }
    if (action === 'submit-cancel') {
      event.preventDefault();
      event.stopPropagation();
      const form = document.getElementById('wb-cancel-form');
      if (form) form.requestSubmit();
      return;
    }
    const id = target.dataset.id || state.detail?.entry?.id;
    if (action === 'new') openForm(null);
    else if (action === 'open') openDetail(id);
    else if (action === 'close-detail') closeDetail();
    else if (action === 'close-form') closeForm();
    else if (action === 'close-cancel') closeCancel();
    else if (action === 'amend') openForm(state.detail?.entry);
    else if (action === 'cancel') openCancel(id);
    else if (action === 'refresh') loadAll(state.token);
    else if (action === 'verify-audit') verifyAudit();
  }, true);

  document.addEventListener('submit', (event) => {
    if (event.target.id === 'wb-form') {
      event.preventDefault();
      saveForm(event.target);
    } else if (event.target.id === 'wb-cancel-form') {
      event.preventDefault();
      submitCancel(event.target);
    }
  });

  document.addEventListener('change', (event) => {
    const input = event.target.closest('[data-wa="attach"]');
    if (input) {
      const file = input.files?.[0];
      if (file) uploadAttachment(input.dataset.id, file);
      return;
    }
    if (event.target.matches('#wb-form [data-wb-change]')) {
      populateShifts();
      updateAssignmentHint();
    }
  });

  document.addEventListener('input', (event) => {
    const filter = event.target.closest('[data-wb-filter]');
    if (!filter) return;
    state.filters[filter.dataset.wbFilter] = filter.value;
    clearTimeout(state.filterTimer);
    state.filterTimer = setTimeout(async () => {
      try {
        await loadEntries();
        renderList();
        const count = $('#wb-count');
        if (count) count.textContent = `${state.total} Einträge`;
        const stats = $('#wb-stats');
        if (stats) stats.innerHTML = renderStats();
      } catch (error) {
        toast(error.message, true);
      }
    }, 250);
  });

  document.addEventListener('change', (event) => {
    const filter = event.target.closest('[data-wb-filter]');
    if (!filter) return;
    state.filters[filter.dataset.wbFilter] = filter.value;
    loadEntries().then(() => {
      renderList();
      const count = $('#wb-count');
      if (count) count.textContent = `${state.total} Einträge`;
      const stats = $('#wb-stats');
      if (stats) stats.innerHTML = renderStats();
    }).catch((error) => toast(error.message, true));
  });

  window.wachbuchView = function wachbuchView() {
    state.token += 1;
    const token = state.token;
    setTimeout(() => {
      console.log('WB TIMER', token, state.token, !!document.getElementById('wb-list'));
      if (document.getElementById('wb-list') && token === state.token) loadAll(token);
    }, 0);
    return `<div class="wb-page">
      <div class="page-heading">
        <div><div class="eyebrow">Online-Wachbuch</div><h1>Wachbuch & Schichtübergaben</h1><p class="subheading">Einträge erfassen, nachtragen, stornieren und Anhänge verwalten – mit serverseitiger Objektzuordnung und Audit.</p></div>
        <button class="btn btn-primary" data-wa="new">＋ Eintrag erfassen</button>
      </div>
      <div id="wb-notice"></div>
      <div id="wb-stats" class="wb-stats"></div>
      <section class="panel wb-toolbar">
        <div class="toolbar">
          <input type="search" placeholder="Suche Titel, Text, Nummer" data-wb-filter="q" aria-label="Suche">
          <select data-wb-filter="status" aria-label="Status"><option value="">Alle Status</option><option value="active">Aktiv</option><option value="amended">Nachtragen</option><option value="cancelled">Storniert</option></select>
          <select data-wb-filter="category" id="wb-filter-category" aria-label="Kategorie"><option value="">Alle Kategorien</option></select>
          <select data-wb-filter="site" id="wb-filter-site" aria-label="Objekt"><option value="">Alle Objekte</option></select>
          <div class="form-field" style="min-width:180px"><label>Mitarbeiter</label><select data-wb-filter="employee" id="wb-filter-employee"><option value="">Alle Mitarbeiter</option></select></div>
          <button class="btn" data-wa="refresh">Aktualisieren</button>
        </div>
      </section>
      <section class="panel wb-table-panel">
        <div class="panel-head"><div><h2>Einträge</h2><span id="wb-count">Lade …</span></div><button class="text-link" data-wa="refresh">Aktualisieren</button></div>
        <div id="wb-list" class="wb-list"><div class="wb-loading">Lade Einträge …</div></div>
      </section>
      <div id="wb-audit"></div>
      <div id="wb-modal-root"></div>
    </div>`;
  };

  // CSS für die Ansicht (die bestehende App-Struktur bleibt unangetastet).
  const style = document.createElement('style');
  style.textContent = `
    .wb-page{max-width:1500px;margin:0 auto}
    .wb-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:0 0 15px}
    .wb-stat{background:#fff;border:1px solid var(--line);border-radius:9px;padding:14px 16px;box-shadow:var(--shadow)}
    .wb-stat span{display:block;font-size:10px;color:#8290a4;font-weight:600}
    .wb-stat strong{display:block;font-size:24px;letter-spacing:-.6px;margin:5px 0 2px}
    .wb-stat small{font-size:10px;color:#929bac}
    .wb-toolbar{padding:12px 15px;margin-bottom:15px}
    .wb-toolbar .toolbar{flex-wrap:wrap}
    .wb-toolbar input[type=search]{min-width:240px;flex:1 1 240px;border:1px solid #dfe4eb;border-radius:6px;padding:8px 10px;font-size:11px;outline:0}
    .wb-toolbar select{border:1px solid #dfe4eb;border-radius:6px;padding:8px 9px;font-size:11px;background:white;color:#38465b}
    .wb-list{min-height:120px}
    .wb-loading{padding:30px;text-align:center;color:#8b96a7;font-size:11px}
    .wb-empty{padding:30px;text-align:center;color:#8b96a7;font-size:11px}
    .wb-empty b{display:block;color:#48556b;font-size:13px;margin-bottom:4px}
    .wb-error{margin:20px;padding:14px;border-radius:8px;background:#fff0f0;color:#b6424a;font-size:11px}
    .wb-table-wrap{overflow:auto}
    .wb-table-wrap table{min-width:920px}
    .wb-row{cursor:pointer}
    .wb-row:hover{background:#f7f9ff}
    .wb-muted{color:#929bac;font-weight:400}
    .wb-cancel-reason{color:#b6424a;font-size:10px;margin-top:3px}
    .wb-notice{margin:0 0 15px;padding:11px 14px;border:1px solid #f1dfbf;background:#fff9ee;color:#8b692d;border-radius:8px;font-size:11px;line-height:1.5}
    .wb-notice strong{color:#6f5120}
    .wb-audit{padding-bottom:8px}
    .wb-audit-result{display:flex;gap:9px;align-items:center;padding:13px 17px;font-size:11px;color:#56647a}
    .wb-modal{width:min(820px,100%)}
    .wb-form-modal{width:min(920px,100%)}
    .wb-detail-head{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:14px}
    .wb-detail-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:11px;margin-bottom:15px}
    .wb-detail-grid>div{background:#f8f9fc;border:1px solid #eef0f4;border-radius:7px;padding:10px 12px}
    .wb-detail-grid span{display:block;font-size:9px;color:#8b96a7;text-transform:uppercase;letter-spacing:.5px}
    .wb-detail-grid b{display:block;font-size:11px;color:#35435a;margin-top:3px}
    .wb-section{margin-top:18px;border-top:1px solid #eef0f4;padding-top:15px}
    .wb-section h3{font-size:12px;margin:0 0 8px;color:#35435a}
    .wb-text{white-space:pre-wrap;font-size:12px;line-height:1.55;color:#44516a;margin:0}
    .wb-warning{margin:12px 0 0;padding:10px 12px;border-radius:7px;background:#fff4e6;color:#a56620;font-size:11px;line-height:1.5}
    .wb-revisions{display:flex;flex-direction:column;gap:9px}
    .wb-revision{border:1px solid #eef0f4;border-radius:7px;padding:10px 12px;font-size:11px;color:#56647a}
    .wb-revision b{color:#35435a}
    .wb-reason{margin-top:4px;color:#8b692d}
    .wb-revision details{margin-top:7px}
    .wb-revision summary{cursor:pointer;color:#5079d6;font-size:10px}
    .wb-revision pre{white-space:pre-wrap;background:#f8f9fc;border:1px solid #eef0f4;border-radius:6px;padding:10px;font-size:10px;overflow:auto}
    .wb-attachments{display:flex;flex-direction:column;gap:7px;margin-bottom:10px}
    .wb-attachment{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:11px;padding:8px 10px;border:1px solid #eef0f4;border-radius:6px}
    .wb-attachment a{color:#5079d6;text-decoration:none;font-weight:600}
    .wb-upload{display:inline-flex;align-items:center;gap:8px;font-size:11px;color:#44516a;background:#f8f9fc;border:1px dashed #cfd8e6;border-radius:7px;padding:10px 12px;cursor:pointer}
    .wb-upload input{display:none}
    .wb-assignment-hint{margin-top:12px;font-size:10px;color:#8b96a7;line-height:1.5}
    .wb-assignment-hint.warning{color:#a56620;background:#fff4e6;border:1px solid #f1dfbf;border-radius:6px;padding:8px 10px}
    .wb-form-hint{margin-top:12px;font-size:10px;color:#929bac;line-height:1.5}
    .wb-toast{position:fixed;right:22px;bottom:22px;background:#17283e;color:white;border-radius:8px;padding:11px 15px;font-size:11px;box-shadow:0 9px 25px #101b2c35;z-index:60;max-width:360px}
    .wb-toast.error{background:#a94049}
    .wb-btn-danger{border-color:#e7b9bd;color:#b6424a}
    .wb-btn-danger:hover{background:#fff0f0;border-color:#d99a9f}
    @media(max-width:780px){
      .wb-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
      .wb-detail-grid{grid-template-columns:1fr 1fr}
      .wb-toolbar .form-field{min-width:100%}
    }
    @media(max-width:480px){
      .wb-stats{grid-template-columns:1fr}
      .wb-detail-grid{grid-template-columns:1fr}
    }
  `;
  document.head.appendChild(style);
})();