import { api, setCsrf } from './api.js';

const form = document.getElementById('login-form');
const notice = document.getElementById('login-notice');
const btn = document.getElementById('login-btn');

function show(msg) {
  notice.hidden = false;
  notice.textContent = 'Error: ' + msg;
}

async function init() {
  try {
    const me = await api('GET', '/api/auth/me');
    if (me.authenticated) { location.replace('/admin/dashboard'); return; }
    setCsrf(me.csrfToken);
  } catch {
    show('Could not reach the server. Please reload the page.');
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (btn.disabled) return;
  notice.hidden = true;
  const email = form.elements.email.value.trim();
  const password = form.elements.password.value;
  if (!email || !password) { show('Enter your email and password.'); return; }

  btn.disabled = true;
  btn.textContent = 'Signing in…';
  try {
    const res = await api('POST', '/api/auth/login', { email, password });
    setCsrf(res.csrfToken);
    if (res.needs2fa) { showCodeStep(); return; }
    location.replace('/admin/dashboard');
  } catch (err) {
    form.elements.password.value = '';
    if (err.code === 'CSRF') await init(); // token went stale: fetch a fresh one
    show(err.message);
    btn.disabled = false;
    btn.textContent = 'Sign in';
  }
});

// ---------- Step 2: authenticator code ----------
const codeForm = document.getElementById('code-form');
const codeNotice = document.getElementById('code-notice');
const codeBtn = document.getElementById('code-btn');

function showCodeStep() {
  form.hidden = true;
  codeForm.hidden = false;
  codeNotice.hidden = true;
  codeForm.elements.code.value = '';
  codeForm.elements.code.focus();
  btn.disabled = false;
  btn.textContent = 'Sign in';
}

function backToPassword() {
  codeForm.hidden = true;
  form.hidden = false;
  form.elements.password.focus();
}

document.getElementById('code-back').addEventListener('click', async () => {
  try { await api('POST', '/api/auth/logout', {}); } catch { /* the pending step is dropped either way */ }
  await init();
  backToPassword();
});

codeForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (codeBtn.disabled) return;
  codeNotice.hidden = true;
  const code = codeForm.elements.code.value.trim();
  if (!code) { codeNotice.hidden = false; codeNotice.textContent = 'Error: Enter your code.'; return; }
  codeBtn.disabled = true;
  codeBtn.textContent = 'Checking…';
  try {
    const res = await api('POST', '/api/auth/login/2fa', { code });
    setCsrf(res.csrfToken);
    location.replace('/admin/dashboard');
  } catch (err) {
    codeForm.elements.code.value = '';
    if (err.code === 'TWO_FACTOR_EXPIRED' || err.code === 'LOCKED' || err.code === 'RATE_LIMITED') {
      await init();
      backToPassword();
      show(err.message);
    } else {
      codeNotice.hidden = false;
      codeNotice.textContent = 'Error: ' + err.message;
      codeForm.elements.code.focus();
    }
    codeBtn.disabled = false;
    codeBtn.textContent = 'Verify and sign in';
  }
});

init();
