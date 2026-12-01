'use strict';

const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];

const state = { config: null, status: null, upAccounts: null, actualAccounts: null, logTimer: null, statusTimer: null };

// ---------- utilities ----------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined || method !== 'GET' ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : method !== 'GET' ? '{}' : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && path !== '/api/login') { showLogin(); throw new Error('Login required'); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast${isError ? ' err' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), isError ? 7000 : 3500);
}

function busy(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || 'Working…'; btn.disabled = true; }
  else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
}

function relTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  const diff = (d - Date.now()) / 1000;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  let rel;
  if (abs < 60) rel = rtf.format(Math.round(diff), 'second');
  else if (abs < 3600) rel = rtf.format(Math.round(diff / 60), 'minute');
  else if (abs < 86400) rel = rtf.format(Math.round(diff / 3600), 'hour');
  else rel = rtf.format(Math.round(diff / 86400), 'day');
  return `${rel} <span class="muted small">(${esc(d.toLocaleString())})</span>`;
}

function money(v) {
  if (v === undefined || v === null) return '';
  return new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(Number(v));
}

const TYPE_LABEL = { TRANSACTIONAL: 'Spending', SAVER: 'Saver', HOME_LOAN: 'Home loan' };

function accountBadges(a) {
  let html = `<span class="badge">${esc(TYPE_LABEL[a.accountType] || a.accountType || '')}</span>`;
  if (a.ownershipType === 'JOINT') html += '<span class="badge joint">2Up</span>';
  return html;
}

// ---------- auth ----------

function showLogin() {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#login-password').focus();
}

$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: { password: $('#login-password').value } });
    $('#login-password').value = '';
    $('#login').classList.add('hidden');
    boot();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

$('#logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

// ---------- tabs ----------

function showTab(name) {
  if (!$(`#tab-${name}`)) name = 'overview';
  $$('.tab').forEach(t => t.classList.toggle('hidden', t.id !== `tab-${name}`));
  $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  if (location.hash.slice(1) !== name) history.replaceState(null, '', `#${name}`);
  if (name === 'mapping') loadMapping();
  if (name === 'logs') startLogs(); else stopLogs();
}

$('#tabs').addEventListener('click', e => { if (e.target.dataset.tab) showTab(e.target.dataset.tab); });
document.addEventListener('click', e => {
  const goto = e.target.closest('[data-goto]');
  if (goto) { e.preventDefault(); showTab(goto.dataset.goto); }
});
window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));

// ---------- overview / status ----------

async function refreshStatus() {
  const s = await api('/api/status');
  state.status = s;
  $('#version').textContent = `v${s.version}`;
  $('#env-banner').classList.toggle('hidden', s.configSource !== 'env' || !s.configured);
  $('#password-banner').classList.toggle('hidden', s.webPasswordSet);
  $('#logout').classList.toggle('hidden', !s.webPasswordSet);

  const steps = { ...s.steps, schedule: s.schedule.enabled };
  $$('#checklist li').forEach(li => li.classList.toggle('done', !!steps[li.dataset.step]));

  const pill = $('#sync-pill');
  const last = s.sync.lastRun;
  if (s.sync.running) { pill.className = 'pill run'; pill.textContent = 'Syncing…'; }
  else if (!s.configured) { pill.className = 'pill warn'; pill.textContent = 'Setup needed'; }
  else if (!last) { pill.className = 'pill'; pill.textContent = 'Not synced yet'; }
  else if (last.status === 'ok') { pill.className = 'pill ok'; pill.textContent = 'Up to date'; }
  else if (last.status === 'partial') { pill.className = 'pill warn'; pill.textContent = 'Synced with warnings'; }
  else { pill.className = 'pill err'; pill.textContent = 'Last sync failed'; }

  $('#last-sync').innerHTML = last ? relTime(last.finishedAt || last.startedAt) : 'Never';
  $('#next-sync').innerHTML = s.schedule.enabled ? relTime(s.schedule.nextRun) : '<span class="muted">Automatic sync off</span>';
  $('#schedule-text').textContent = s.schedule.enabled ? describeSchedule(s.schedule.expression, s.schedule.timezone) : 'Off';
  $('#schedule-summary').textContent = s.schedule.enabled ? describeSchedule(s.schedule.expression, s.schedule.timezone) : 'Automatic sync is off.';
  $('#sync-now').disabled = !!s.sync.running || !s.configured;
  $('#sync-full').disabled = !!s.sync.running || !s.configured;

  renderLastRun(last, s.sync.running);
  renderHistory(s.sync.history || []);

  clearTimeout(state.statusTimer);
  state.statusTimer = setTimeout(() => refreshStatus().catch(() => {}), s.sync.running ? 2000 : 30000);
}

function renderLastRun(run, running) {
  const el = $('#last-run');
  if (running) { el.innerHTML = `<p>A ${esc(running.mode)} sync is running (started ${relTime(running.startedAt)}).</p>`; return; }
  if (!run) { el.textContent = 'No syncs yet.'; el.className = 'muted'; return; }
  el.className = '';
  let html = '';
  if (run.error) html += `<div class="result err">${esc(run.error)}</div>`;
  (run.upErrors || []).forEach(e => { html += `<div class="result err">Up user “${esc(e.profile)}”: ${esc(e.error)}</div>`; });
  if (run.accounts?.length) {
    html += '<table class="table"><thead><tr><th>Up account</th><th>Actual account</th><th>Result</th><th class="num">Fetched</th><th class="num">Added</th><th class="num">Updated</th></tr></thead><tbody>';
    for (const a of run.accounts) {
      const badge = a.status === 'ok' ? '<span class="badge ok">OK</span>'
        : a.status === 'skipped' ? `<span class="badge">Skipped</span> <span class="muted small">${esc(a.message)}</span>`
        : `<span class="badge err">Error</span> <span class="small">${esc(a.message)}</span>`;
      html += `<tr><td>${esc(a.name)}</td><td>${esc(a.actualAccount || '—')}</td><td>${badge}</td><td class="num">${a.fetched ?? ''}</td><td class="num">${a.added ?? ''}</td><td class="num">${a.updated ?? ''}</td></tr>`;
    }
    html += '</tbody></table>';
  }
  html += `<p class="muted small">${esc(run.mode)} sync · transactions since ${esc(new Date(run.since).toLocaleDateString())}</p>`;
  el.innerHTML = html;
}

function renderHistory(history) {
  const tbody = $('#history tbody');
  if (!history.length) { tbody.innerHTML = '<tr><td colspan="6" class="muted">Nothing yet.</td></tr>'; return; }
  tbody.innerHTML = history.map(h => {
    const cls = h.status === 'ok' ? 'ok' : h.status === 'partial' ? 'warn' : 'err';
    return `<tr><td>${esc(new Date(h.startedAt).toLocaleString())}</td><td>${esc(h.mode)}</td><td>${esc(h.reason)}</td>
      <td><span class="badge ${cls}" title="${esc(h.error || '')}">${esc(h.status)}</span></td>
      <td class="num">${h.added}</td><td class="num">${h.updated}</td></tr>`;
  }).join('');
}

async function startSync(mode, btn) {
  try {
    busy(btn, true, 'Starting…');
    const r = await api('/api/sync', { method: 'POST', body: { mode } });
    toast(r.started ? (mode === 'full' ? 'Full resync started' : 'Sync started') : r.message);
  } catch (e) { toast(e.message, true); }
  finally { busy(btn, false); refreshStatus().catch(() => {}); }
}
$('#sync-now').addEventListener('click', e => startSync('incremental', e.target));
$('#sync-full').addEventListener('click', e => {
  if (confirm('Re-import every transaction since your sync start date? Transactions already in Actual will not be duplicated.')) startSync('full', e.target);
});

// ---------- config ----------

async function loadConfig() {
  state.config = await api('/api/config');
  renderProfiles();
  renderActual();
  renderSettings();
}

async function saveConfig(patch, message = 'Saved') {
  const r = await api('/api/config', { method: 'PUT', body: patch });
  state.config = r.config;
  if (r.scheduleError) toast(`Saved, but the schedule is invalid: ${r.scheduleError}`, true);
  else toast(message);
  refreshStatus().catch(() => {});
  return r;
}

// ---------- Up users ----------

function renderProfiles() {
  const list = $('#profiles');
  const profiles = state.config.upProfiles;
  $('#no-profiles').classList.toggle('hidden', profiles.length > 0);
  list.innerHTML = profiles.map(p => `
    <div class="profile" data-id="${esc(p.id)}">
      <div class="who"><input class="profile-rename" value="${esc(p.name)}" aria-label="Name" maxlength="40"></div>
      <span class="token">${esc(p.tokenHint)}</span>
      <button class="btn small" data-action="test">Test</button>
      <button class="btn small danger" data-action="remove">Remove</button>
      <div class="profile-result"></div>
    </div>`).join('');
}

function accountsList(accounts) {
  return `<ul>${accounts.map(a => `<li>${esc(a.displayName)} ${accountBadges(a)} <span class="muted small">${money(a.balance)}</span></li>`).join('')}</ul>`;
}

$('#profiles').addEventListener('click', async e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const row = btn.closest('.profile');
  const id = row.dataset.id;
  if (btn.dataset.action === 'test') {
    const out = row.querySelector('.profile-result');
    busy(btn, true, 'Testing…');
    try {
      const r = await api('/api/up/test', { method: 'POST', body: { profileId: id } });
      out.innerHTML = `<div class="result ok">Token works. ${r.accounts.length} account(s):${accountsList(r.accounts)}</div>`;
    } catch (err) {
      out.innerHTML = `<div class="result err">${esc(err.message)}</div>`;
    } finally { busy(btn, false); }
  }
  if (btn.dataset.action === 'remove') {
    const p = state.config.upProfiles.find(x => x.id === id);
    if (!confirm(`Remove ${p.name}? Their accounts will stop syncing (unless shared with another user).`)) return;
    const profiles = state.config.upProfiles.filter(x => x.id !== id).map(x => ({ id: x.id, name: x.name }));
    await saveConfig({ upProfiles: profiles }, `${p.name} removed`).catch(err => toast(err.message, true));
    state.upAccounts = null;
    renderProfiles();
  }
});

$('#profiles').addEventListener('change', async e => {
  if (!e.target.classList.contains('profile-rename')) return;
  const id = e.target.closest('.profile').dataset.id;
  const profiles = state.config.upProfiles.map(x => ({ id: x.id, name: x.id === id ? e.target.value : x.name }));
  await saveConfig({ upProfiles: profiles }, 'Name updated').catch(err => toast(err.message, true));
  state.upAccounts = null;
});

$('#add-profile').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = e.submitter || e.target.querySelector('button[type=submit]');
  const name = $('#profile-name').value.trim() || `Up user ${state.config.upProfiles.length + 1}`;
  const token = $('#profile-token').value.trim();
  const out = $('#profile-test-result');
  out.innerHTML = '';
  busy(btn, true, 'Testing…');
  try {
    const r = await api('/api/up/test', { method: 'POST', body: { token } });
    const profiles = [...state.config.upProfiles.map(x => ({ id: x.id, name: x.name })), { name, token }];
    await saveConfig({ upProfiles: profiles }, `${name} added`);
    out.innerHTML = `<div class="result ok"><strong>${esc(name)}</strong> added. Accounts found:${accountsList(r.accounts)}
      <p>Next: <a href="#actual" data-goto="${state.status?.steps?.actual ? 'mapping' : 'actual'}">${state.status?.steps?.actual ? 'map these accounts' : 'connect Actual Budget'}</a>.</p></div>`;
    $('#profile-name').value = '';
    $('#profile-token').value = '';
    state.upAccounts = null;
    renderProfiles();
  } catch (err) {
    out.innerHTML = `<div class="result err">${esc(err.message)}</div>`;
  } finally { busy(btn, false); }
});

// ---------- Actual ----------

function renderActual() {
  const a = state.config.actual;
  $('#actual-url').value = a.serverUrl || '';
  $('#actual-syncid').value = a.syncId || '';
  $('#actual-password').value = '';
  $('#actual-e2e').value = '';
  $('#actual-password').placeholder = a.passwordSet ? 'Saved - leave blank to keep' : '';
  $('#actual-password-hint').textContent = a.passwordSet ? 'A password is saved.' : 'The password you use to open Actual.';
  $('#actual-e2e').placeholder = a.encryptionPasswordSet ? 'Saved - leave blank to keep' : '';
  $('#actual-e2e-hint').textContent = a.encryptionPasswordSet ? 'An encryption password is saved.' : 'Only if your budget file is encrypted.';
}

function actualFormValues() {
  return {
    serverUrl: $('#actual-url').value.trim(),
    syncId: $('#actual-syncid').value.trim(),
    password: $('#actual-password').value,
    encryptionPassword: $('#actual-e2e').value,
  };
}

async function testActual(btn) {
  const out = $('#actual-test-result');
  out.innerHTML = '';
  busy(btn, true, 'Connecting…');
  try {
    const r = await api('/api/actual/test', { method: 'POST', body: actualFormValues() });
    state.actualAccounts = r.accounts;
    const open = r.accounts.filter(a => !a.closed);
    out.innerHTML = `<div class="result ok">Connected. ${open.length} open account(s):<ul>${open.map(a => `<li>${esc(a.name)}${a.offbudget ? ' <span class="badge">Off budget</span>' : ''}</li>`).join('')}</ul></div>`;
    return true;
  } catch (err) {
    out.innerHTML = `<div class="result err">${esc(err.message)}</div>`;
    return false;
  } finally { busy(btn, false); }
}

$('#actual-test').addEventListener('click', e => testActual(e.target));
$('#actual-form').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = e.submitter || e.target.querySelector('button[type=submit]');
  const ok = await testActual(btn);
  if (!ok && !confirm("The connection test failed. Save these details anyway?")) return;
  try {
    await saveConfig({ actual: actualFormValues() }, 'Actual Budget details saved');
    renderActual();
  } catch (err) { toast(err.message, true); }
});

// ---------- mapping ----------

async function loadMapping(force = false) {
  const status = $('#mapping-status');
  const table = $('#mapping-table');
  if (!state.config) return;
  if (!state.config.upProfiles.length || !state.config.actual.serverUrl) {
    status.innerHTML = 'Add an <a href="#up" data-goto="up">Up user</a> and <a href="#actual" data-goto="actual">connect Actual Budget</a> first.';
    table.classList.add('hidden');
    $('#mapping-save').disabled = true;
    return;
  }
  if (!force && state.upAccounts && state.actualAccounts) return renderMapping();
  status.textContent = 'Loading accounts from Up and Actual…';
  table.classList.add('hidden');
  try {
    const [u, a] = await Promise.all([api('/api/up/accounts'), api('/api/actual/accounts')]);
    state.upAccounts = u.accounts;
    state.actualAccounts = a.accounts;
    state.upErrors = u.errors;
    renderMapping();
  } catch (err) {
    status.innerHTML = `<div class="result err">${esc(err.message)}</div>`;
  }
}

function renderMapping() {
  const status = $('#mapping-status');
  const table = $('#mapping-table');
  const mappings = state.config.mappings || {};
  const matchByName = state.config.settings.matchByName;
  const actual = state.actualAccounts.filter(a => !a.closed);
  const onBudget = actual.filter(a => !a.offbudget);
  const offBudget = actual.filter(a => a.offbudget);

  // Sort: individual accounts grouped by owner, joint (2Up) accounts after.
  const ups = [...state.upAccounts].sort((a, b) =>
    (a.ownershipType === 'JOINT') - (b.ownershipType === 'JOINT') ||
    a.profiles[0].name.localeCompare(b.profiles[0].name) ||
    (a.accountType === 'TRANSACTIONAL' ? -1 : 0) - (b.accountType === 'TRANSACTIONAL' ? -1 : 0));

  const opt = (a, selected) => `<option value="${esc(a.id)}"${a.id === selected ? ' selected' : ''}>${esc(a.name)}</option>`;

  table.querySelector('tbody').innerHTML = ups.map(u => {
    const has = Object.prototype.hasOwnProperty.call(mappings, u.id);
    const current = has ? mappings[u.id] : '__auto__';
    const nameMatch = actual.find(a => a.name.toLowerCase() === u.displayName.toLowerCase());
    const autoLabel = matchByName
      ? (nameMatch ? `Auto: same name (${nameMatch.name})` : 'Auto: no account with this name - not synced')
      : 'Not synced';
    const owners = u.profiles.map(p => p.name).join(' & ');
    return `<tr data-up="${esc(u.id)}">
      <td><div class="acct-name">${esc(u.displayName)} ${accountBadges(u)}</div>
          <div class="acct-meta">${esc(owners)} · ${money(u.balance)}</div></td>
      <td>→</td>
      <td><select aria-label="Actual account for ${esc(u.displayName)}">
        <option value="__auto__"${current === '__auto__' ? ' selected' : ''}>${esc(autoLabel)}</option>
        <option value=""${current === '' ? ' selected' : ''}>Don't sync</option>
        ${onBudget.length ? `<optgroup label="On budget">${onBudget.map(a => opt(a, current)).join('')}</optgroup>` : ''}
        ${offBudget.length ? `<optgroup label="Off budget">${offBudget.map(a => opt(a, current)).join('')}</optgroup>` : ''}
      </select></td></tr>`;
  }).join('');

  let msg = `${ups.length} Up account(s) across ${state.config.upProfiles.length} user(s).`;
  const joint = ups.filter(u => u.ownershipType === 'JOINT' && u.profiles.length > 1).length;
  if (joint) msg += ` ${joint} shared 2Up account(s) found under more than one user - they'll be imported once.`;
  if (state.upErrors?.length) msg += ` <span class="error-text">Couldn't load: ${state.upErrors.map(e => esc(e.profile)).join(', ')}.</span>`;
  status.innerHTML = msg;
  table.classList.remove('hidden');
  $('#mapping-save').disabled = false;
}

$('#mapping-reload').addEventListener('click', () => loadMapping(true));
$('#mapping-save').addEventListener('click', async e => {
  const mappings = {};
  // Keep mappings for accounts not currently visible (e.g. a token temporarily failing).
  const visible = new Set(state.upAccounts.map(u => u.id));
  for (const [k, v] of Object.entries(state.config.mappings || {})) if (!visible.has(k)) mappings[k] = v;
  $$('#mapping-table tbody tr').forEach(tr => {
    const v = tr.querySelector('select').value;
    if (v !== '__auto__') mappings[tr.dataset.up] = v;
  });
  busy(e.target, true, 'Saving…');
  try {
    await saveConfig({ mappings }, 'Mapping saved');
    if (!state.status?.sync?.lastRun && confirm('Mapping saved. Run the first sync now? It imports everything since your "Import transactions from" date.')) {
      showTab('overview');
      startSync('full', $('#sync-full'));
    }
  }
  catch (err) { toast(err.message, true); }
  finally { busy(e.target, false); }
});

// ---------- settings ----------

const PRESETS = ['*/15 * * * *', '*/30 * * * *', '0 * * * *', '0 */2 * * *', '0 */6 * * *', '0 6,18 * * *'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function pad(n) { return String(n).padStart(2, '0'); }

function describeSchedule(expr, tz) {
  const labels = {
    '*/15 * * * *': 'Every 15 minutes', '*/30 * * * *': 'Every 30 minutes', '0 * * * *': 'Every hour',
    '0 */2 * * *': 'Every 2 hours', '0 */6 * * *': 'Every 6 hours', '0 6,18 * * *': 'Twice a day (6am & 6pm)',
  };
  let text = labels[expr];
  let m;
  if (!text && (m = expr.match(/^(\d{1,2}) (\d{1,2}) \* \* \*$/))) text = `Daily at ${pad(m[2])}:${pad(m[1])}`;
  if (!text && (m = expr.match(/^(\d{1,2}) (\d{1,2}) \* \* ([0-6])$/))) text = `Weekly on ${DAYS[m[3]]} at ${pad(m[2])}:${pad(m[1])}`;
  if (!text) text = `Custom: ${expr}`;
  return tz ? `${text} (${tz})` : text;
}

function renderSettings() {
  const s = state.config.settings;
  $('#set-autosync').checked = s.autoSync;
  $('#set-timezone').value = s.timezone || '';
  $('#set-lookback').value = s.lookbackDays;
  $('#set-syncstart').value = (s.syncStart || '').slice(0, 10);
  $('#set-fullstartup').checked = s.fullSyncOnStartup;
  $('#set-matchbyname').checked = s.matchByName;
  $('#lookback-days').textContent = s.lookbackDays;

  const expr = s.cronSchedule;
  let m;
  if (PRESETS.includes(expr)) $('#set-frequency').value = expr;
  else if ((m = expr.match(/^(\d{1,2}) (\d{1,2}) \* \* \*$/))) { $('#set-frequency').value = 'daily'; $('#set-time').value = `${pad(m[2])}:${pad(m[1])}`; }
  else if ((m = expr.match(/^(\d{1,2}) (\d{1,2}) \* \* ([0-6])$/))) { $('#set-frequency').value = 'weekly'; $('#set-time').value = `${pad(m[2])}:${pad(m[1])}`; $('#set-weekday').value = m[3]; }
  else { $('#set-frequency').value = 'custom'; }
  $('#set-cron').value = expr;
  updateScheduleFields();

  const w = state.config.webui;
  $('#password-status').textContent = w.passwordFromEnv
    ? 'The password is set by the WEBUI_PASSWORD environment variable, so it can only be changed there.'
    : w.passwordSet ? 'A password is set. Enter a new one to change it.' : 'No password set - anyone who can reach this page can change your settings.';
  $('#password-form').querySelectorAll('input, button').forEach(el => { el.disabled = w.passwordFromEnv; });
  $('#clear-password').classList.toggle('hidden', !w.passwordSet || w.passwordFromEnv);
}

function cronFromForm() {
  const f = $('#set-frequency').value;
  const [h, min] = ($('#set-time').value || '06:00').split(':').map(Number);
  if (f === 'daily') return `${min} ${h} * * *`;
  if (f === 'weekly') return `${min} ${h} * * ${$('#set-weekday').value}`;
  if (f === 'custom') return $('#set-cron').value.trim();
  return f;
}

function updateScheduleFields() {
  const f = $('#set-frequency').value;
  $('#field-time').classList.toggle('hidden', f !== 'daily' && f !== 'weekly');
  $('#field-weekday').classList.toggle('hidden', f !== 'weekly');
  $('#field-cron').classList.toggle('hidden', f !== 'custom');
  $('#schedule-fields').style.opacity = $('#set-autosync').checked ? 1 : .5;
  previewSchedule();
}

let previewTimer;
function previewSchedule() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    const el = $('#schedule-preview');
    if (!$('#set-autosync').checked) { el.textContent = 'Automatic sync is off - use “Sync now” on the Overview tab.'; return; }
    try {
      const r = await api('/api/schedule/preview', { method: 'POST', body: { cronSchedule: cronFromForm(), timezone: $('#set-timezone').value.trim() } });
      if (r.error) { el.innerHTML = `<span class="error-text">${esc(r.error)}</span>`; return; }
      const tz = $('#set-timezone').value.trim() || undefined;
      const fmt = new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      el.textContent = r.runs.length ? `Next syncs: ${r.runs.map(x => fmt.format(new Date(x))).join(' · ')}` : 'This schedule never runs.';
    } catch { /* ignore */ }
  }, 250);
}

['#set-frequency', '#set-time', '#set-weekday', '#set-cron', '#set-timezone', '#set-autosync'].forEach(sel => {
  $(sel).addEventListener('input', updateScheduleFields);
  $(sel).addEventListener('change', updateScheduleFields);
});

$('#use-browser-tz').addEventListener('click', e => {
  e.preventDefault();
  $('#set-timezone').value = Intl.DateTimeFormat().resolvedOptions().timeZone;
  updateScheduleFields();
});

$('#settings-form').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = e.submitter || e.target.querySelector('button[type=submit]');
  busy(btn, true, 'Saving…');
  try {
    await saveConfig({
      settings: {
        autoSync: $('#set-autosync').checked,
        cronSchedule: cronFromForm(),
        timezone: $('#set-timezone').value.trim(),
        lookbackDays: Number($('#set-lookback').value) || 7,
        syncStart: $('#set-syncstart').value,
        fullSyncOnStartup: $('#set-fullstartup').checked,
        matchByName: $('#set-matchbyname').checked,
      },
    }, 'Settings saved');
    renderSettings();
  } catch (err) { toast(err.message, true); }
  finally { busy(btn, false); }
});

$('#password-form').addEventListener('submit', async e => {
  e.preventDefault();
  const p1 = $('#set-password').value;
  if (p1.length < 8) return toast('Use at least 8 characters', true);
  if (p1 !== $('#set-password2').value) return toast("Passwords don't match", true);
  try {
    await saveConfig({ webui: { newPassword: p1 } }, 'Password set');
    await api('/api/login', { method: 'POST', body: { password: p1 } }); // keep this browser signed in
    $('#set-password').value = $('#set-password2').value = '';
    renderSettings();
  } catch (err) { toast(err.message, true); }
});

$('#clear-password').addEventListener('click', async () => {
  if (!confirm('Remove the password? Anyone who can reach this page will be able to change settings.')) return;
  try { await saveConfig({ webui: { clearPassword: true } }, 'Password removed'); renderSettings(); }
  catch (err) { toast(err.message, true); }
});

// ---------- logs ----------

async function loadLogs() {
  const r = await api('/api/logs?limit=400');
  const el = $('#logs');
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
  el.innerHTML = r.lines.map(l => `<span class="t">${esc(new Date(l.time).toLocaleTimeString())}</span> <span class="${esc(l.level)}">${esc(l.message)}</span>`).join('\n') || 'No log output yet.';
  if (atBottom) el.scrollTop = el.scrollHeight;
}
function startLogs() {
  stopLogs();
  loadLogs().catch(() => {});
  state.logTimer = setInterval(() => { if ($('#logs-follow').checked) loadLogs().catch(() => {}); }, 3000);
}
function stopLogs() { clearInterval(state.logTimer); }

// ---------- boot ----------

async function boot() {
  try {
    await Promise.all([refreshStatus(), loadConfig()]);
  } catch (e) {
    if (e.message === 'Login required') return;
    toast(e.message, true);
    return;
  }
  $('#app').classList.remove('hidden');
  showTab(location.hash.slice(1) || 'overview');
  if (!state.config.settings.timezone) $('#set-timezone').placeholder = Intl.DateTimeFormat().resolvedOptions().timeZone;
}

boot();
