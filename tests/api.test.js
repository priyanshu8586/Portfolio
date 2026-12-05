'use strict';
// Integration tests: run against a real PostgreSQL database named by TEST_DATABASE_URL.
// WARNING: these tests delete rows from admins, messages and user_sessions. Use a throwaway DB.
const test = require('node:test');
const assert = require('node:assert/strict');
const argon2 = require('argon2');

const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) {
  test('integration tests skipped', { skip: 'set TEST_DATABASE_URL to run' }, () => {});
  return;
}

const { loadConfig } = require('../src/config');
const { createPool } = require('../src/db');
const { createApp } = require('../src/app');

const ORIGIN = 'http://localhost:3000';
const ADMIN_EMAIL = 'admin@example.test';
const ADMIN_PASSWORD = 'correct-horse-battery';

let pool, server, base;

/** Minimal cookie-keeping client */
function client() {
  let cookie = '';
  let csrf = null;
  async function call(method, path, body, headers = {}) {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie?.() || [];
    for (const c of set) cookie = c.split(';')[0];
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, headers: res.headers, text };
  }
  /** Send raw bytes (used for image uploads) */
  async function raw(method, path, bytes, contentType) {
    const res = await fetch(base + path, {
      method,
      headers: {
        'content-type': contentType,
        ...(cookie ? { cookie } : {}),
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
      },
      body: bytes,
    });
    const buf = Buffer.from(await res.arrayBuffer());
    let json = null;
    try { json = JSON.parse(buf.toString('utf8')); } catch { /* binary or empty */ }
    return { status: res.status, json, headers: res.headers, buf };
  }
  return {
    call,
    raw,
    setCsrf: (t) => { csrf = t; },
    async init() { const r = await call('GET', '/api/auth/me'); csrf = r.json.csrfToken; return r; },
    async login(email = ADMIN_EMAIL, password = ADMIN_PASSWORD) {
      await this.init();
      const r = await call('POST', '/api/auth/login', { email, password }, { origin: ORIGIN });
      if (r.json?.csrfToken) csrf = r.json.csrfToken;
      return r;
    },
  };
}

test.before(async () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: DB_URL,
    SESSION_SECRET: 'x'.repeat(48),
    APP_BASE_URL: ORIGIN,
  });
  pool = createPool(config);
  await pool.query('DELETE FROM user_sessions');
  await pool.query('DELETE FROM messages');
  await pool.query('DELETE FROM admins');
  const hash = await argon2.hash(ADMIN_PASSWORD, { type: argon2.argon2id });
  await pool.query('INSERT INTO admins (email, password_hash) VALUES ($1,$2)', [ADMIN_EMAIL, hash]);

  const app = createApp({ config, pool, limits: { login: 1000, contact: 1000, api: 100000 } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((r) => server.close(r));
  await pool.end();
});

// ---------- Public ----------
test('public site endpoint returns profile and only published projects', async () => {
  await pool.query("INSERT INTO projects (title, summary, is_published) VALUES ('hidden-draft','x',false)");
  const r = await client().call('GET', '/api/public/site');
  assert.equal(r.status, 200);
  assert.ok(r.json.profile.name);
  assert.ok(Array.isArray(r.json.projects));
  assert.ok(!r.json.projects.some((p) => p.title === 'hidden-draft'));
  await pool.query("DELETE FROM projects WHERE title='hidden-draft'");
});

test('contact form stores a valid message', async () => {
  const c = client();
  const r = await c.call('POST', '/api/public/contact', {
    name: 'Ada', email: 'ADA@Example.com', subject: 'Hi', message: 'Hello there, nice portfolio!',
  }, { origin: ORIGIN });
  assert.equal(r.status, 201);
  const { rows } = await pool.query("SELECT email, status FROM messages WHERE name='Ada'");
  assert.equal(rows[0].email, 'ada@example.com');
  assert.equal(rows[0].status, 'unread');
});

test('contact form rejects invalid input with field errors', async () => {
  const r = await client().call('POST', '/api/public/contact', { name: '', email: 'nope', message: 'short' });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, 'VALIDATION_ERROR');
  assert.ok(r.json.error.fields.name);
  assert.ok(r.json.error.fields.email);
  assert.ok(r.json.error.fields.message);
});

test('contact honeypot returns success but stores nothing', async () => {
  const r = await client().call('POST', '/api/public/contact', {
    name: 'Bot', email: 'bot@example.com', message: 'buy cheap stuff now', website: 'http://spam.example',
  });
  assert.equal(r.status, 201);
  const { rows } = await pool.query("SELECT 1 FROM messages WHERE name='Bot'");
  assert.equal(rows.length, 0);
});

test('contact form blocks cross-site Origin', async () => {
  const r = await client().call('POST', '/api/public/contact', {
    name: 'X', email: 'x@example.com', message: 'cross site attempt',
  }, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});

test('SQL metacharacters are stored as plain text, not executed', async () => {
  const evil = "Robert'); DROP TABLE messages;--";
  const r = await client().call('POST', '/api/public/contact', {
    name: evil, email: 'bobby@example.com', message: 'Little Bobby Tables says hi',
  });
  assert.equal(r.status, 201);
  const { rows } = await pool.query('SELECT name FROM messages WHERE email=$1', ['bobby@example.com']);
  assert.equal(rows[0].name, evil);
});

// ---------- Auth ----------
test('admin API is closed to anonymous users', async () => {
  for (const [m, p] of [['GET', '/api/admin/messages'], ['GET', '/api/admin/stats'], ['GET', '/api/admin/projects'],
                        ['GET', '/api/admin/settings'], ['DELETE', '/api/admin/messages/1']]) {
    const r = await client().call(m, p);
    assert.equal(r.status, 401, `${m} ${p}`);
  }
});

test('dashboard page redirects anonymous users to login', async () => {
  const r = await client().call('GET', '/admin/dashboard');
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/admin/login');
});

test('login fails without CSRF token', async () => {
  const r = await client().call('POST', '/api/auth/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  assert.equal(r.status, 403);
});

test('login rejects wrong password and unknown email with the same message', async () => {
  const a = client(); const b = client();
  const r1 = await a.login(ADMIN_EMAIL, 'wrong-password-123');
  const r2 = await b.login('nobody@example.test', 'whatever-123456');
  assert.equal(r1.status, 401);
  assert.equal(r2.status, 401);
  assert.deepEqual(r1.json, r2.json);
});

test('successful login sets an HttpOnly, SameSite cookie and opens the dashboard', async () => {
  const c = client();
  await c.init();
  const raw = await fetch(base + '/api/auth/me');
  const cookieHeader = raw.headers.getSetCookie().join(';');
  assert.match(cookieHeader, /HttpOnly/i);
  assert.match(cookieHeader, /SameSite=Lax/i);

  const r = await c.login();
  assert.equal(r.status, 200);
  const page = await c.call('GET', '/admin/dashboard');
  assert.equal(page.status, 200);
  const me = await c.call('GET', '/api/auth/me');
  assert.equal(me.json.authenticated, true);
  assert.equal(me.json.email, ADMIN_EMAIL);
});

test('session id changes after login (fixation protection)', async () => {
  const c = client();
  const first = await fetch(base + '/api/auth/me');
  const before = first.headers.getSetCookie()[0].split(';')[0];
  const c2 = client();
  // reuse the pre-login cookie
  const init = await fetch(base + '/api/auth/me', { headers: { cookie: before } });
  const token = (await init.json()).csrfToken;
  const login = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: before, 'x-csrf-token': token, origin: ORIGIN },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const after = login.headers.getSetCookie()[0].split(';')[0];
  assert.notEqual(after, before);
  void c; void c2;
});

test('account locks after repeated failed logins', async () => {
  await pool.query("UPDATE admins SET failed_logins = 0, locked_until = NULL WHERE email=$1", [ADMIN_EMAIL]);
  for (let i = 0; i < 5; i++) {
    const r = await client().login(ADMIN_EMAIL, 'bad-password-' + i);
    assert.equal(r.status, 401);
  }
  const locked = await client().login(ADMIN_EMAIL, ADMIN_PASSWORD); // correct password, still locked
  assert.equal(locked.status, 429);
  assert.equal(locked.json.error.code, 'LOCKED');
  await pool.query("UPDATE admins SET failed_logins = 0, locked_until = NULL WHERE email=$1", [ADMIN_EMAIL]);
});

test('logout ends the session', async () => {
  const c = client();
  await c.login();
  const out = await c.call('POST', '/api/auth/logout', {});
  assert.equal(out.status, 200);
  const r = await c.call('GET', '/api/admin/stats');
  assert.equal(r.status, 401);
});

// ---------- Admin ----------
test('admin writes require a CSRF token', async () => {
  const c = client();
  await c.login();
  c.setCsrf(null);
  const r = await c.call('POST', '/api/admin/projects', { title: 'T', summary: 'S' });
  assert.equal(r.status, 403);
  assert.equal(r.json.error.code, 'CSRF');
});

test('admin can manage messages', async () => {
  const c = client();
  await c.login();
  await pool.query("INSERT INTO messages (name,email,body) VALUES ('Zed','zed@example.com','message for admin test')");
  const { rows } = await pool.query("SELECT id FROM messages WHERE name='Zed'");
  const id = rows[0].id;

  const list = await c.call('GET', '/api/admin/messages?status=unread');
  assert.equal(list.status, 200);
  assert.ok(list.json.items.some((m) => m.id === id));

  const patch = await c.call('PATCH', `/api/admin/messages/${id}`, { status: 'read' });
  assert.equal(patch.status, 200);
  assert.equal(patch.json.status, 'read');

  const bad = await c.call('PATCH', `/api/admin/messages/${id}`, { status: 'hacked' });
  assert.equal(bad.status, 400);

  const del = await c.call('DELETE', `/api/admin/messages/${id}`);
  assert.equal(del.status, 204);
  const gone = await c.call('DELETE', `/api/admin/messages/${id}`);
  assert.equal(gone.status, 404);
});

test('admin can create, update, hide and delete a project; URL scheme is validated', async () => {
  const c = client();
  await c.login();
  const create = await c.call('POST', '/api/admin/projects', {
    title: 'My App', summary: 'Does things', tags: ['JS', 'PG'], live_url: 'https://example.com', repo_url: '',
  });
  assert.equal(create.status, 201);
  const id = create.json.id;

  const badUrl = await c.call('POST', '/api/admin/projects', {
    title: 'Bad', summary: 'x', live_url: 'javascript:alert(1)',
  });
  assert.equal(badUrl.status, 400);
  assert.ok(badUrl.json.error.fields.live_url);

  const upd = await c.call('PUT', `/api/admin/projects/${id}`, {
    title: 'My App v2', summary: 'Does more', tags: ['JS'], is_published: false,
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.is_published, false);

  const pub = await client().call('GET', '/api/public/site');
  assert.ok(!pub.json.projects.some((p) => p.id === id), 'unpublished project must not be public');

  const del = await c.call('DELETE', `/api/admin/projects/${id}`);
  assert.equal(del.status, 204);
});

test('non-numeric ids are rejected as not found', async () => {
  const c = client();
  await c.login();
  const r = await c.call('DELETE', '/api/admin/messages/1;DROP');
  assert.equal(r.status, 404);
});

test('admin can update profile settings', async () => {
  const c = client();
  await c.login();
  const r = await c.call('PUT', '/api/admin/settings', {
    name: 'Test Person', headline: 'Builder', bio: 'Short bio', github: 'https://github.com/example', linkedin: '',
  });
  assert.equal(r.status, 200);
  const pub = await client().call('GET', '/api/public/site');
  assert.equal(pub.json.profile.name, 'Test Person');
});

test('password change requires the current password and revokes other sessions', async () => {
  const a = client(); const b = client();
  await a.login(); await b.login();
  const wrong = await a.call('POST', '/api/auth/change-password', { currentPassword: 'nope-nope-nope', newPassword: 'another-long-password' });
  assert.equal(wrong.status, 400);
  const short = await a.call('POST', '/api/auth/change-password', { currentPassword: ADMIN_PASSWORD, newPassword: 'short' });
  assert.equal(short.status, 400);

  const ok = await a.call('POST', '/api/auth/change-password', { currentPassword: ADMIN_PASSWORD, newPassword: 'another-long-password' });
  assert.equal(ok.status, 200);
  assert.equal((await a.call('GET', '/api/admin/stats')).status, 200, 'current session stays signed in');
  assert.equal((await b.call('GET', '/api/admin/stats')).status, 401, 'other session is signed out');

  // restore original password for later tests
  const restore = await a.call('POST', '/api/auth/change-password', { currentPassword: 'another-long-password', newPassword: ADMIN_PASSWORD });
  assert.equal(restore.status, 200);
});

// ---------- Hardening ----------
test('security headers are present and no stack trace leaks', async () => {
  const r = await client().call('GET', '/');
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-powered-by'), null);

  const bad = await fetch(base + '/api/public/contact', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json',
  });
  assert.equal(bad.status, 400);
  const body = await bad.text();
  assert.ok(!/at .*\.js/.test(body), 'no stack trace in response');
});

test('oversized request bodies are rejected', async () => {
  const r = await client().call('POST', '/api/public/contact', { name: 'a', email: 'a@b.co', message: 'x'.repeat(30000) });
  assert.equal(r.status, 413);
});

test('contact endpoint is rate limited', async () => {
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: DB_URL, SESSION_SECRET: 'y'.repeat(48), APP_BASE_URL: ORIGIN });
  const limited = createApp({ config, pool, limits: { contact: 2, login: 1000, api: 100000 } });
  const srv = await new Promise((r) => { const s = limited.listen(0, '127.0.0.1', () => r(s)); });
  const url = `http://127.0.0.1:${srv.address().port}/api/public/contact`;
  const send = () => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'RL', email: 'rl@example.com', message: 'rate limit probe message' }),
  });
  const codes = [(await send()).status, (await send()).status, (await send()).status];
  await new Promise((r) => srv.close(r));
  assert.deepEqual(codes, [201, 201, 429]);
  await pool.query("DELETE FROM messages WHERE name='RL'");
});

// ---------- Profile photo ----------
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

test('photo: anonymous visitors cannot upload, change or delete', async () => {
  const c = client();
  await c.init();
  const put = await c.raw('PUT', '/api/admin/portrait', PNG_1PX, 'image/png');
  assert.equal(put.status, 401);
  assert.equal((await c.call('DELETE', '/api/admin/portrait')).status, 401);
  assert.equal((await c.call('GET', '/api/admin/portrait')).status, 401);
});

test('photo: upload needs a CSRF token', async () => {
  const c = client();
  await c.login();
  c.setCsrf(null);
  const r = await c.raw('PUT', '/api/admin/portrait', PNG_1PX, 'image/png');
  assert.equal(r.status, 403);
});

test('photo: rejects files that only pretend to be images, and SVG', async () => {
  const c = client();
  await c.login();
  const fake = await c.raw('PUT', '/api/admin/portrait', Buffer.from('<?php echo 1; ?> not really an image at all'), 'image/png');
  assert.equal(fake.status, 400);
  assert.equal(fake.json.error.code, 'BAD_IMAGE');

  const svg = await c.raw('PUT', '/api/admin/portrait', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml');
  assert.equal(svg.status, 415);

  const html = await c.raw('PUT', '/api/admin/portrait', Buffer.from('<html><script>alert(1)</script></html>'), 'text/html');
  assert.equal(html.status, 415);

  const empty = await c.raw('PUT', '/api/admin/portrait', Buffer.alloc(0), 'image/png');
  assert.equal(empty.status, 415);
});

test('photo: rejects files over 3 MB', async () => {
  const c = client();
  await c.login();
  const big = Buffer.concat([PNG_1PX, Buffer.alloc(3 * 1024 * 1024 + 10)]);
  const r = await c.raw('PUT', '/api/admin/portrait', big, 'image/png');
  assert.equal(r.status, 413);
});

test('photo: rejects an unknown style', async () => {
  const c = client();
  await c.login();
  const r = await c.raw('PUT', '/api/admin/portrait?style=weird', PNG_1PX, 'image/png');
  assert.equal(r.status, 400);
  assert.ok(r.json.error.fields.style);
});

test('photo: full lifecycle (upload, public serve, style change, replace, delete)', async () => {
  await pool.query('DELETE FROM portrait');
  const c = client();
  await c.login();

  assert.deepEqual((await c.call('GET', '/api/admin/portrait')).json, { exists: false });
  assert.equal((await client().call('GET', '/api/public/site')).json.portrait, null);
  assert.equal((await client().call('GET', '/api/public/portrait')).status, 404);

  const up = await c.raw('PUT', '/api/admin/portrait?style=cutout', PNG_1PX, 'image/png');
  assert.equal(up.status, 200);
  assert.equal(up.json.style, 'cutout');
  assert.equal(up.json.exists, true);

  // visitors see it, with the type taken from the validated bytes
  const site = (await client().call('GET', '/api/public/site')).json;
  assert.equal(site.portrait.style, 'cutout');
  assert.match(site.portrait.url, /^\/api\/public\/portrait\?v=\d+$/);
  const pub = await fetch(base + '/api/public/portrait');
  assert.equal(pub.status, 200);
  assert.equal(pub.headers.get('content-type'), 'image/png');
  assert.equal(pub.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await pub.arrayBuffer()), PNG_1PX);

  // revalidation works (ETag -> 304)
  const etag = pub.headers.get('etag');
  assert.ok(etag);
  // (cache: 'no-cache' stops Node's fetch from adding a Cache-Control: no-cache request header,
  //  which a normal browser reload does not send and which would defeat revalidation)
  const again = await fetch(base + '/api/public/portrait', { headers: { 'if-none-match': etag }, cache: 'no-cache' });
  assert.equal(again.status, 304);

  // change style only
  const patch = await c.call('PATCH', '/api/admin/portrait', { style: 'circle' });
  assert.equal(patch.status, 200);
  assert.equal(patch.json.style, 'circle');
  assert.equal((await c.call('PATCH', '/api/admin/portrait', { style: 'nope' })).status, 400);

  // a JPEG-signature file is recognised and replaces the PNG
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
  const rep = await c.raw('PUT', '/api/admin/portrait', jpeg, 'image/jpeg');
  assert.equal(rep.status, 200);
  const rows = (await pool.query('SELECT count(*)::int AS n, max(mime) AS mime FROM portrait')).rows[0];
  assert.deepEqual(rows, { n: 1, mime: 'image/jpeg' }, 'still exactly one row');

  // a PNG whose declared type is JPEG is stored with the REAL type
  const mismatch = await c.raw('PUT', '/api/admin/portrait', PNG_1PX, 'image/jpeg');
  assert.equal(mismatch.status, 200);
  assert.equal((await pool.query('SELECT mime FROM portrait')).rows[0].mime, 'image/png');

  // delete
  assert.equal((await c.call('DELETE', '/api/admin/portrait')).status, 204);
  assert.equal((await client().call('GET', '/api/public/portrait')).status, 404);
  assert.equal((await client().call('GET', '/api/public/site')).json.portrait, null);
});

// ---------- Two-step verification, sessions, security log ----------
const totp = require('../src/totp');
const resetLock = () => pool.query('UPDATE admins SET failed_logins = 0, locked_until = NULL WHERE email = $1', [ADMIN_EMAIL]);
const O = { origin: ORIGIN };

test('2fa: security endpoints need a signed-in admin and CSRF', async () => {
  const anon = client();
  await anon.init();
  assert.equal((await anon.call('GET', '/api/auth/security')).status, 401);
  assert.equal((await anon.call('POST', '/api/auth/2fa/setup', {}, O)).status, 401);
  const c = client();
  await c.login();
  c.setCsrf('wrong');
  assert.equal((await c.call('POST', '/api/auth/2fa/setup', {}, O)).status, 403);
});

test('2fa: full lifecycle (enable, two-step login, replay, backup code, lockout, disable)', async () => {
  await pool.query('UPDATE admins SET totp_enabled=false, totp_secret_enc=NULL, totp_last_step=NULL');
  const c = client();
  await c.login();

  // setup returns a secret + QR; the DB never holds the plaintext secret
  const setup = await c.call('POST', '/api/auth/2fa/setup', {}, O);
  assert.equal(setup.status, 200);
  assert.match(setup.json.secret, /^[A-Z2-7]{32}$/);
  assert.ok(setup.json.qr.startsWith('data:image/png;base64,'));
  const stored = (await pool.query('SELECT totp_secret_enc, totp_enabled FROM admins')).rows[0];
  assert.equal(stored.totp_enabled, false);
  assert.ok(stored.totp_secret_enc && !stored.totp_secret_enc.includes(setup.json.secret));

  // wrong code does not enable; right code does and returns 8 one-time backup codes
  assert.equal((await c.call('POST', '/api/auth/2fa/enable', { code: '000000' }, O)).status, 400);
  const enable = await c.call('POST', '/api/auth/2fa/enable', { code: totp.codeAt(setup.json.secret) }, O);
  assert.equal(enable.status, 200);
  assert.equal(enable.json.backupCodes.length, 8);
  const backupCodes = enable.json.backupCodes;
  const dbCodes = (await pool.query('SELECT code_hash FROM admin_backup_codes')).rows.map((r) => r.code_hash);
  assert.ok(backupCodes.every((b) => !dbCodes.includes(b)), 'backup codes are stored hashed');
  assert.equal((await c.call('POST', '/api/auth/2fa/setup', {}, O)).status, 409);

  // login now stops after the password
  const c2 = client();
  const step1 = await c2.login();
  assert.equal(step1.status, 200);
  assert.equal(step1.json.needs2fa, true);
  assert.equal((await c2.call('GET', '/api/admin/stats')).status, 401, 'password alone does not sign in');
  assert.equal((await c2.call('POST', '/api/auth/login/2fa', { code: '123456' }, O)).status, 401);
  assert.equal((await c2.call('POST', '/api/auth/login/2fa', { code: 'zzzz' }, O)).status, 401);

  // a code from the NEXT time step is accepted (clock drift) ...
  const code = totp.codeAt(setup.json.secret, Date.now() + 30000);
  const ok = await c2.call('POST', '/api/auth/login/2fa', { code }, O);
  assert.equal(ok.status, 200);
  c2.setCsrf(ok.json.csrfToken);
  assert.equal((await c2.call('GET', '/api/admin/stats')).status, 200);

  // ... but the same code can never be used twice (replay)
  const c3 = client();
  await c3.login();
  const replay = await c3.call('POST', '/api/auth/login/2fa', { code }, O);
  assert.equal(replay.status, 401);

  // a backup code works exactly once
  const b = backupCodes[0];
  const viaBackup = await c3.call('POST', '/api/auth/login/2fa', { code: b.toUpperCase() }, O);
  assert.equal(viaBackup.status, 200);
  const c4 = client();
  await c4.login();
  assert.equal((await c4.call('POST', '/api/auth/login/2fa', { code: b }, O)).status, 401, 'used backup code is dead');

  // too many wrong 2-step codes lock the account, even with the right password
  await resetLock();
  const c5 = client();
  await c5.login();
  for (let i = 0; i < 5; i += 1) await c5.call('POST', '/api/auth/login/2fa', { code: '111111' }, O);
  assert.equal((await client().login()).status, 429);
  await resetLock();

  // security centre shows state, sessions and the log
  c3.setCsrf(viaBackup.json.csrfToken);
  const sec = await c3.call('GET', '/api/auth/security');
  assert.equal(sec.status, 200);
  assert.equal(sec.json.twoFactorEnabled, true);
  assert.equal(sec.json.backupCodesLeft, 7);
  assert.ok(sec.json.sessions.some((s) => s.current));
  assert.ok(sec.json.sessions.length >= 2, 'c2 and c3 are both signed in');
  const events = sec.json.events.map((e) => e.event);
  for (const e of ['two_factor_enabled', 'login_success', 'two_factor_failed', 'account_locked']) assert.ok(events.includes(e), e);
  assert.ok(!JSON.stringify(sec.json).includes('sid'), 'raw session ids are not exposed');

  // signing out the other sessions leaves this one alone
  const rev = await c3.call('POST', '/api/auth/sessions/revoke-others', {}, O);
  assert.equal(rev.status, 200);
  assert.ok(rev.json.signedOut >= 1);
  assert.equal((await c2.call('GET', '/api/admin/stats')).status, 401);
  assert.equal((await c3.call('GET', '/api/admin/stats')).status, 200);

  // regenerating backup codes and turning 2FA off both need the password
  assert.equal((await c3.call('POST', '/api/auth/2fa/backup-codes', { password: 'nope' }, O)).status, 400);
  const regen = await c3.call('POST', '/api/auth/2fa/backup-codes', { password: ADMIN_PASSWORD }, O);
  assert.equal(regen.status, 200);
  assert.equal(regen.json.backupCodes.length, 8);
  assert.equal((await c3.call('POST', '/api/auth/2fa/disable', { password: ADMIN_PASSWORD, code: '000000' }, O)).status, 400);
  assert.equal((await c3.call('POST', '/api/auth/2fa/disable', { password: 'nope', code: regen.json.backupCodes[0] }, O)).status, 400);
  const off = await c3.call('POST', '/api/auth/2fa/disable', { password: ADMIN_PASSWORD, code: regen.json.backupCodes[0] }, O);
  assert.equal(off.status, 200);
  const after = (await pool.query('SELECT totp_enabled, totp_secret_enc FROM admins')).rows[0];
  assert.deepEqual(after, { totp_enabled: false, totp_secret_enc: null });
  assert.equal((await pool.query('SELECT count(*)::int n FROM admin_backup_codes')).rows[0].n, 0);

  // and plain login works again
  await resetLock();
  const plain = await client().login();
  assert.equal(plain.status, 200);
  assert.notEqual(plain.json.needs2fa, true);
});

test('2fa: the two-step screen expires, and sessions end after the absolute lifetime', async () => {
  await resetLock();
  await pool.query('UPDATE admins SET totp_enabled=false');
  // a signed-in session older than 12 h is ended on the next request
  const c = client();
  await c.login();
  assert.equal((await c.call('GET', '/api/admin/stats')).status, 200);
  await pool.query(`UPDATE user_sessions SET sess = jsonb_set(sess::jsonb, '{loginAt}', to_jsonb((extract(epoch FROM now())*1000)::bigint - 13*3600*1000))::json WHERE (sess->>'adminId') IS NOT NULL`);
  assert.equal((await c.call('GET', '/api/admin/stats')).status, 401);
  // an old pending-2fa session cannot be used
  const d = client();
  await d.init();
  assert.equal((await d.call('POST', '/api/auth/login/2fa', { code: '123456' }, O)).status, 401);
});
