'use strict';

const $ = (sel) => document.querySelector(sel);
const views = ['login-view', 'setup-view', 'verify-view', 'dashboard-view'];
let csrf = '';

function show(id) {
  views.forEach((v) => $('#' + v).classList.toggle('hidden', v !== id));
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) headers['Content-Type'] = 'application/json';
  if (csrf) headers['X-CSRF-Token'] = csrf;
  const res = await fetch(path, { credentials: 'same-origin', ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'Anfrage fehlgeschlagen');
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function setUser(user) {
  $('#welcome').textContent = `Willkommen, ${user.name}`;
  $('#role').textContent = `${user.email} · ${user.role}`;
}

async function boot() {
  try {
    const me = await api('/api/auth/me');
    csrf = me.csrfToken || '';
    setUser(me.user);
    if (!me.totpRequired) {
      location.href = '/app';
      return;
    }
    if (me.user.totpEnabled) show('verify-view');
    else await startSetup();
  } catch (err) {
    show('login-view');
  }
}

async function startSetup() {
  try {
    const setup = await api('/api/auth/totp/setup');
    $('#totp-secret').textContent = setup.secret;
    if (setup.qrDataUrl) { $('#totp-qr').src = setup.qrDataUrl; $('#totp-qr').style.display = 'block'; }
    $('#totp-uri').href = setup.otpauth;
    show('setup-view');
  } catch (err) {
    $('#login-error').textContent = err.message;
    show('login-view');
  }
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: $('#email').value, password: $('#password').value })
    });
    csrf = data.csrfToken || '';
    if (data.totpRequired === 'setup') await startSetup();
    else if (data.totpRequired === 'verify') show('verify-view');
    else location.href = '/app';
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

$('#setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#setup-error').textContent = '';
  try {
    await api('/api/auth/totp/verify', { method: 'POST', body: JSON.stringify({ code: $('#setup-code').value }) });
    location.href = '/app';
  } catch (err) {
    $('#setup-error').textContent = err.message;
  }
});

$('#verify-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#verify-error').textContent = '';
  try {
    await api('/api/auth/totp/verify', { method: 'POST', body: JSON.stringify({ code: $('#verify-code').value }) });
    location.href = '/app';
  } catch (err) {
    $('#verify-error').textContent = err.message;
  }
});

$('#logout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch (_) {}
  csrf = '';
  show('login-view');
  $('#password').value = '';
});

boot();
