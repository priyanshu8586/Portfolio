import { api, apiUpload, ApiError, setCsrf, el } from './api.js';

const $ = (id) => document.getElementById(id);
const globalNotice = $('global-notice');
let noticeTimer;

function notify(kind, text) {
  globalNotice.hidden = false;
  globalNotice.className = `notice ${kind === 'error' ? 'is-error' : 'is-success'}`;
  globalNotice.textContent = (kind === 'error' ? 'Error: ' : 'Done: ') + text;
  clearTimeout(noticeTimer);
  if (kind !== 'error') noticeTimer = setTimeout(() => { globalNotice.hidden = true; }, 5000);
}

/** Any API call from the dashboard goes through here so expired sessions send you to login. */
async function call(method, path, body) {
  try {
    // 'PUT_UPLOAD' sends a file (Blob) as the raw body instead of JSON
    return method === 'PUT_UPLOAD' ? await apiUpload('PUT', path, body) : await api(method, path, body);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) { location.replace('/admin/login'); }
    throw err;
  }
}

function fieldErrors(prefix, fields = {}, names) {
  for (const n of names) {
    const target = $(`${prefix}${n}`);
    if (target) target.textContent = fields[n] || '';
  }
}

const fmtDate = (iso) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// ---------- Tabs ----------
const tabs = [...document.querySelectorAll('[role="tab"]')];
const loaders = {};
function showView(name, focus = false) {
  for (const t of tabs) {
    const on = t.dataset.view === name;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(`panel-${t.dataset.view}`).hidden = !on;
    if (on && focus) t.focus();
  }
  history.replaceState(null, '', `#${name}`);
  globalNotice.hidden = true;
  loaders[name]?.();
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => showView(t.dataset.view));
  t.addEventListener('keydown', (e) => {
    const move = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (move) { e.preventDefault(); showView(tabs[(i + move + tabs.length) % tabs.length].dataset.view, true); }
  });
});

// ---------- Overview ----------
async function loadOverview() {
  const s = await call('GET', '/api/admin/stats');
  setUnread(s.unread);
  const items = [
    ['Unread messages', s.unread], ['Messages in inbox', s.inbox], ['All messages', s.total_messages],
    ['Published projects', s.published_projects], ['Total projects', s.total_projects],
  ];
  $('stat-grid').replaceChildren(...items.map(([label, n]) =>
    el('div', { class: 'stat' }, el('span', { class: 'stat-num', text: String(n) }), el('span', { class: 'stat-label', text: label }))));
}
loaders.overview = () => loadOverview().catch((e) => notify('error', e.message));

function setUnread(n) {
  const badge = $('unread-count');
  badge.hidden = n === 0;
  badge.textContent = String(n);
}

// ---------- Messages ----------
let msgFilter = '';
let msgPage = 1;
const PAGE_SIZE = 10;

async function loadMessages() {
  const status = $('messages-status');
  status.textContent = 'Loading…';
  const q = new URLSearchParams({ page: String(msgPage), limit: String(PAGE_SIZE) });
  if (msgFilter) q.set('status', msgFilter);
  const data = await call('GET', `/api/admin/messages?${q}`);
  status.textContent = data.items.length ? '' : 'No messages here.';
  $('message-list').replaceChildren(...data.items.map(messageItem));
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  $('message-pager').hidden = pages <= 1;
  $('page-label').textContent = `Page ${data.page} of ${pages}`;
  $('prev-page').disabled = data.page <= 1;
  $('next-page').disabled = data.page >= pages;
}
loaders.messages = () => loadMessages().catch((e) => { $('messages-status').textContent = ''; notify('error', e.message); });

function messageItem(m) {
  const act = (label, handler, cls = '') => el('button', { class: `btn btn-sm ${cls}`, type: 'button', onclick: handler }, label);
  const setStatus = (status) => async () => {
    try { await call('PATCH', `/api/admin/messages/${m.id}`, { status }); await loadMessages(); refreshUnread(); }
    catch (e) { notify('error', e.message); }
  };
  const remove = async () => {
    if (!confirm(`Delete the message from ${m.name}? This cannot be undone.`)) return;
    try { await call('DELETE', `/api/admin/messages/${m.id}`); await loadMessages(); refreshUnread(); notify('success', 'Message deleted.'); }
    catch (e) { notify('error', e.message); }
  };
  const mailto = `mailto:${encodeURIComponent(m.email).replace('%40', '@')}?subject=${encodeURIComponent('Re: ' + (m.subject || 'your message'))}`;
  return el('li', { class: `message ${m.status === 'unread' ? 'is-unread' : ''}` },
    el('div', { class: 'message-top' },
      el('span', { class: 'message-from' }, m.name, ' ', el('span', { class: 'muted small', text: `<${m.email}>` })),
      el('span', { class: 'muted small' }, el('span', { class: 'badge', text: m.status }), ' ', fmtDate(m.created_at))),
    m.subject ? el('div', { class: 'message-subject' }, el('strong', { text: m.subject })) : null,
    el('p', { class: 'message-body', text: m.body }),
    el('div', { class: 'row-actions' },
      el('a', { class: 'btn btn-sm btn-primary', href: mailto }, 'Reply by email'),
      m.status !== 'read' ? act('Mark read', setStatus('read')) : act('Mark unread', setStatus('unread')),
      m.status !== 'archived' ? act('Archive', setStatus('archived')) : act('Move to inbox', setStatus('read')),
      act('Delete', remove, 'btn-danger')));
}

async function refreshUnread() {
  try { setUnread((await call('GET', '/api/admin/stats')).unread); } catch { /* non-critical */ }
}

document.querySelectorAll('[data-filter]').forEach((b) =>
  b.addEventListener('click', () => {
    msgFilter = b.dataset.filter; msgPage = 1;
    document.querySelectorAll('[data-filter]').forEach((x) => {
      const on = x === b;
      x.classList.toggle('is-active', on);
      x.setAttribute('aria-pressed', String(on));
    });
    loaders.messages();
  }));
$('prev-page').addEventListener('click', () => { msgPage = Math.max(1, msgPage - 1); loaders.messages(); });
$('next-page').addEventListener('click', () => { msgPage += 1; loaders.messages(); });

// ---------- Projects ----------
let projects = [];
const dialog = $('project-dialog');
const pform = $('project-form');
const PFIELDS = ['title', 'summary', 'tags', 'live_url', 'repo_url', 'sort_order'];
let editingId = null;

async function loadProjects() {
  $('projects-status').textContent = 'Loading…';
  projects = (await call('GET', '/api/admin/projects')).items;
  $('projects-status').textContent = projects.length ? '' : 'No projects yet. Add your first one.';
  $('project-rows').replaceChildren(...projects.map((p) =>
    el('li', { class: 'project-row' },
      el('div', {},
        el('h2', {}, p.title, ' ', el('span', { class: 'badge', text: p.is_published ? 'Published' : 'Hidden' })),
        el('p', { text: p.summary.length > 110 ? p.summary.slice(0, 107) + '…' : p.summary })),
      el('div', { class: 'row-actions' },
        el('button', { class: 'btn btn-sm', type: 'button', onclick: () => openProject(p) }, 'Edit', el('span', { class: 'sr-only' }, ` ${p.title}`)),
        el('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: () => deleteProject(p) }, 'Delete', el('span', { class: 'sr-only' }, ` ${p.title}`))))));
}
loaders.projects = () => loadProjects().catch((e) => { $('projects-status').textContent = ''; notify('error', e.message); });

function openProject(p) {
  editingId = p ? p.id : null;
  $('project-dialog-title').textContent = p ? 'Edit project' : 'New project';
  $('project-notice').hidden = true;
  fieldErrors('pje-', {}, PFIELDS);
  pform.elements.title.value = p?.title || '';
  pform.elements.summary.value = p?.summary || '';
  pform.elements.tags.value = p ? p.tags.join(', ') : '';
  pform.elements.live_url.value = p?.live_url || '';
  pform.elements.repo_url.value = p?.repo_url || '';
  pform.elements.sort_order.value = p ? p.sort_order : projects.length + 1;
  pform.elements.is_published.checked = p ? p.is_published : true;
  dialog.showModal();
  pform.elements.title.focus();
}
$('new-project').addEventListener('click', () => openProject(null));
$('project-cancel').addEventListener('click', () => dialog.close());

async function deleteProject(p) {
  if (!confirm(`Delete “${p.title}”? This cannot be undone.`)) return;
  try { await call('DELETE', `/api/admin/projects/${p.id}`); await loadProjects(); notify('success', 'Project deleted.'); }
  catch (e) { notify('error', e.message); }
}

pform.addEventListener('submit', async (e) => {
  e.preventDefault();
  const save = $('project-save');
  if (save.disabled) return;
  fieldErrors('pje-', {}, PFIELDS);
  $('project-notice').hidden = true;
  const f = pform.elements;
  const payload = {
    title: f.title.value, summary: f.summary.value,
    tags: f.tags.value.split(',').map((t) => t.trim()).filter(Boolean),
    live_url: f.live_url.value.trim(), repo_url: f.repo_url.value.trim(),
    sort_order: Number.parseInt(f.sort_order.value, 10) || 0,
    is_published: f.is_published.checked,
  };
  save.disabled = true;
  try {
    await call(editingId ? 'PUT' : 'POST', editingId ? `/api/admin/projects/${editingId}` : '/api/admin/projects', payload);
    dialog.close();
    await loadProjects();
    notify('success', editingId ? 'Project updated.' : 'Project created.');
  } catch (err) {
    fieldErrors('pje-', err.fields, PFIELDS);
    $('project-notice').hidden = false;
    $('project-notice').textContent = 'Error: ' + err.message;
  } finally {
    save.disabled = false;
  }
});

// ---------- Profile ----------
const profileForm = $('profile-form');
const PROFILE_FIELDS = ['name', 'headline', 'bio', 'github', 'linkedin'];
async function loadProfile() {
  const s = await call('GET', '/api/admin/settings');
  for (const k of PROFILE_FIELDS) profileForm.elements[k].value = s[k] || '';
  fieldErrors('pe-', {}, PROFILE_FIELDS);
}
loaders.profile = () => {
  loadProfile().catch((e) => notify('error', e.message));
  loadPhoto().catch((e) => notify('error', e.message));
};

profileForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  fieldErrors('pe-', {}, PROFILE_FIELDS);
  const btn = profileForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    await call('PUT', '/api/admin/settings', Object.fromEntries(PROFILE_FIELDS.map((k) => [k, profileForm.elements[k].value])));
    notify('success', 'Profile saved. It is live on the public site.');
  } catch (err) {
    fieldErrors('pe-', err.fields, PROFILE_FIELDS);
    notify('error', err.message);
  } finally { btn.disabled = false; }
});

// ---------- Profile photo ----------
const photo = {
  preview: $('photo-preview'), img: $('photo-img'), placeholder: $('photo-placeholder'),
  file: $('photo-file'), cutout: $('photo-cutout'),
  save: $('photo-save'), remove: $('photo-remove'), notice: $('photo-notice'),
};
const PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const PHOTO_MAX_SIDE = 1000;          // longest side after shrinking, in pixels
const PHOTO_MAX_BYTES = 3 * 1024 * 1024; // must match the server limit
let savedPhoto = { exists: false };   // what the server has right now
let pendingBlob = null;               // a newly chosen, already-shrunk photo not yet saved

function photoNote(kind, text) {
  photo.notice.hidden = !text;
  if (!text) return;
  photo.notice.className = `notice ${kind === 'error' ? 'is-error' : 'is-success'}`;
  photo.notice.textContent = (kind === 'error' ? 'Error: ' : 'Done: ') + text;
}

function showPhoto(src) {
  photo.img.hidden = !src;
  photo.placeholder.hidden = !!src;
  if (src) photo.img.src = src; else photo.img.removeAttribute('src');
}

function refreshPhotoControls() {
  photo.preview.classList.toggle('is-cutout', photo.cutout.checked);
  const styleChanged = savedPhoto.exists && (photo.cutout.checked ? 'cutout' : 'circle') !== savedPhoto.style;
  photo.save.disabled = !(pendingBlob || styleChanged);
  photo.remove.hidden = !savedPhoto.exists;
}

async function loadPhoto() {
  savedPhoto = await call('GET', '/api/admin/portrait');
  pendingBlob = null;
  photo.file.value = '';
  photo.cutout.checked = savedPhoto.exists && savedPhoto.style === 'cutout';
  showPhoto(savedPhoto.exists ? savedPhoto.url : null);
  refreshPhotoControls();
}

const readAsDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('Could not read that file.'));
  r.readAsDataURL(blob);
});

/** Decode, shrink to PHOTO_MAX_SIDE and re-encode. PNG/WebP stay PNG (keeps transparency). */
async function prepareImage(file) {
  if (!PHOTO_TYPES.includes(file.type)) throw new Error('Choose a PNG, JPEG or WebP image.');
  if (file.size > 40 * 1024 * 1024) throw new Error('That file is too large. Choose one under 40 MB.');
  let source;
  try {
    source = typeof createImageBitmap === 'function'
      ? await createImageBitmap(file)
      : await new Promise((resolve, reject) => {
          const i = new Image();
          i.onload = () => resolve(i);
          i.onerror = () => reject(new Error('x'));
          readAsDataUrl(file).then((u) => { i.src = u; }, reject);
        });
  } catch {
    throw new Error('Could not open that image. Try a different file.');
  }
  const w = source.width;
  const h = source.height;
  const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  if (source.close) source.close();
  const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.9));
  if (!blob) throw new Error('Could not prepare that image.');
  if (blob.size > PHOTO_MAX_BYTES) throw new Error('That photo is still too large after shrinking. Try a simpler or smaller one.');
  return blob;
}

photo.file.addEventListener('change', async () => {
  photoNote(null, '');
  const file = photo.file.files[0];
  if (!file) { pendingBlob = null; showPhoto(savedPhoto.exists ? savedPhoto.url : null); refreshPhotoControls(); return; }
  photo.save.disabled = true;
  try {
    pendingBlob = await prepareImage(file);
    showPhoto(await readAsDataUrl(pendingBlob));
  } catch (err) {
    pendingBlob = null;
    photo.file.value = '';
    showPhoto(savedPhoto.exists ? savedPhoto.url : null);
    photoNote('error', err.message);
  }
  refreshPhotoControls();
});
photo.cutout.addEventListener('change', refreshPhotoControls);

photo.save.addEventListener('click', async () => {
  if (photo.save.disabled) return;
  photo.save.disabled = true;
  photoNote(null, '');
  const style = photo.cutout.checked ? 'cutout' : 'circle';
  try {
    if (pendingBlob) await call('PUT_UPLOAD', `/api/admin/portrait?style=${style}`, pendingBlob);
    else await call('PATCH', '/api/admin/portrait', { style });
    await loadPhoto();
    photoNote('success', 'Photo saved. It is live on your homepage.');
  } catch (err) {
    photoNote('error', err.fields?.style || err.message);
    refreshPhotoControls();
  }
});

photo.remove.addEventListener('click', async () => {
  if (!confirm('Remove your profile photo? The homepage goes back to the letter in the circle.')) return;
  photo.remove.disabled = true;
  try {
    await call('DELETE', '/api/admin/portrait');
    await loadPhoto();
    photoNote('success', 'Photo removed.');
  } catch (err) {
    photoNote('error', err.message);
  } finally {
    photo.remove.disabled = false;
  }
});

// ---------- Security ----------
const pwForm = $('password-form');
const PW_FIELDS = ['currentPassword', 'newPassword'];
pwForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  fieldErrors('pwe-', {}, PW_FIELDS);
  const btn = pwForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    await call('POST', '/api/auth/change-password', {
      currentPassword: pwForm.elements.currentPassword.value,
      newPassword: pwForm.elements.newPassword.value,
    });
    pwForm.reset();
    pwForm.elements.username.value = $('who').textContent;
    notify('success', 'Password changed. Other sessions were signed out.');
  } catch (err) {
    fieldErrors('pwe-', err.fields, PW_FIELDS);
    notify('error', err.message);
  } finally { btn.disabled = false; }
});

// ---------- Two-step verification, sessions, activity ----------
const tf = {
  status: $('tf-status'), off: $('tf-off'), setup: $('tf-setup'), codes: $('tf-codes'), on: $('tf-on'),
  qr: $('tf-qr'), secret: $('tf-secret'), codesList: $('tf-codes-list'), left: $('tf-left'),
};

function showTf(which) {
  for (const k of ['off', 'setup', 'codes', 'on']) tf[k].hidden = k !== which;
}

const EVENT_LABELS = {
  login_success: 'Signed in',
  login_failed: 'Failed sign-in attempt (wrong password)',
  two_factor_failed: 'Wrong or reused verification code',
  account_locked: 'Account locked for a while after too many failures',
  password_confirm_failed: 'Wrong password when changing a security setting',
  password_changed: 'Password changed',
  two_factor_enabled: 'Two-step verification turned on',
  two_factor_disabled: 'Two-step verification turned off',
  backup_codes_regenerated: 'New backup codes created',
  other_sessions_signed_out: 'Other sessions signed out',
};

/** Short, readable device name from a User-Agent string. */
function deviceName(ua = '') {
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'unknown system';
  return `${browser} on ${os}`;
}

function renderSecurity(data) {
  tf.status.textContent = data.twoFactorEnabled ? 'Status: ON. Your account asks for a code at every sign-in.' : 'Status: OFF.';
  tf.status.classList.toggle('is-on', data.twoFactorEnabled);
  if (data.twoFactorEnabled) {
    tf.left.textContent = `Unused backup codes left: ${data.backupCodesLeft}.` + (data.backupCodesLeft <= 2 ? ' Make new ones soon.' : '');
    if (tf.codes.hidden) showTf('on');
  } else if (tf.setup.hidden && tf.codes.hidden) {
    showTf('off');
  }

  $('sessions-list').replaceChildren(...data.sessions.map((s) =>
    el('li', {},
      el('strong', { text: deviceName(s.userAgent) }),
      s.current ? el('span', { class: 'badge', text: 'This device' }) : null,
      el('span', { class: 'muted small', text: [s.ip, s.signedInAt ? `signed in ${fmtDate(s.signedInAt)}` : null].filter(Boolean).join(' · ') }))));
  $('sessions-revoke').disabled = data.sessions.filter((s) => !s.current).length === 0;

  $('events-list').replaceChildren(...(data.events.length ? data.events.map((ev) =>
    el('li', {},
      el('strong', { text: EVENT_LABELS[ev.event] || ev.event }),
      el('span', { class: 'muted small', text: [fmtDate(ev.created_at), ev.ip, deviceName(ev.user_agent || '')].filter(Boolean).join(' · ') })))
    : [el('li', { class: 'muted', text: 'Nothing recorded yet.' })]));
}

async function loadSecurity() { renderSecurity(await call('GET', '/api/auth/security')); }
loaders.security = () => loadSecurity().catch((e) => notify('error', e.message));

function showBackupCodes(codes) {
  tf.codesList.textContent = codes.join('\n');
  showTf('codes');
}

$('tf-start').addEventListener('click', async () => {
  const b = $('tf-start'); b.disabled = true;
  try {
    const r = await call('POST', '/api/auth/2fa/setup', {});
    tf.qr.src = r.qr;
    tf.secret.textContent = r.secret.match(/.{1,4}/g).join(' ');
    $('tf-enable-form').reset();
    $('tfe-code').textContent = '';
    showTf('setup');
    $('tf-code').focus();
  } catch (err) { notify('error', err.message); } finally { b.disabled = false; }
});

$('tf-cancel').addEventListener('click', () => { tf.qr.removeAttribute('src'); tf.secret.textContent = ''; showTf('off'); });

$('tf-enable-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('tfe-code').textContent = '';
  const btn = e.target.querySelector('button[type="submit"]'); btn.disabled = true;
  try {
    const r = await call('POST', '/api/auth/2fa/enable', { code: e.target.elements.code.value.trim() });
    tf.qr.removeAttribute('src'); tf.secret.textContent = '';
    showBackupCodes(r.backupCodes);
    notify('success', 'Two-step verification is on.');
  } catch (err) { $('tfe-code').textContent = err.message; } finally { btn.disabled = false; }
});

$('tf-codes-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(tf.codesList.textContent); notify('success', 'Backup codes copied.'); }
  catch { notify('error', 'Could not copy. Select the codes and copy them by hand.'); }
});

$('tf-codes-done').addEventListener('click', () => {
  tf.codesList.textContent = '';
  loadSecurity().catch((e) => notify('error', e.message));
  showTf('on');
});

$('tf-regen-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]'); btn.disabled = true;
  try {
    const r = await call('POST', '/api/auth/2fa/backup-codes', { password: e.target.elements.password.value });
    e.target.reset(); e.target.closest('details').open = false;
    showBackupCodes(r.backupCodes);
  } catch (err) { notify('error', err.message); } finally { btn.disabled = false; }
});

$('tf-disable-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!confirm('Turn off two-step verification? Your account will be protected by the password only.')) return;
  const btn = e.target.querySelector('button[type="submit"]'); btn.disabled = true;
  try {
    await call('POST', '/api/auth/2fa/disable', { password: e.target.elements.password.value, code: e.target.elements.code.value.trim() });
    e.target.reset(); e.target.closest('details').open = false;
    showTf('off');
    await loadSecurity();
    notify('success', 'Two-step verification is off.');
  } catch (err) { notify('error', err.message); } finally { btn.disabled = false; }
});

$('sessions-revoke').addEventListener('click', async () => {
  if (!confirm('Sign out every other device?')) return;
  try {
    const r = await call('POST', '/api/auth/sessions/revoke-others', {});
    await loadSecurity();
    notify('success', `Signed out ${r.signedOut} other session${r.signedOut === 1 ? '' : 's'}.`);
  } catch (err) { notify('error', err.message); }
});

// ---------- Sign out + boot ----------
$('logout-btn').addEventListener('click', async () => {
  try { await api('POST', '/api/auth/logout', {}); } catch { /* leave anyway */ }
  location.replace('/admin/login');
});

(async function boot() {
  try {
    const me = await api('GET', '/api/auth/me');
    if (!me.authenticated) { location.replace('/admin/login'); return; }
    setCsrf(me.csrfToken);
    $('who').textContent = me.email;
    pwForm.elements.username.value = me.email;
    document.querySelectorAll('#tf-regen-form [name=username], #tf-disable-form [name=username]').forEach((n) => { n.value = me.email; });
    const start = location.hash.slice(1);
    showView(tabs.some((t) => t.dataset.view === start) ? start : 'overview');
  } catch (err) {
    notify('error', err.message);
  }
})();
