'use strict';
const crypto = require('node:crypto');
const express = require('express');
const argon2 = require('argon2');
const QRCode = require('qrcode');
const {
  jsonError,
  ensureCsrfToken,
  requireCsrf,
  requireAdmin,
} = require('../middleware/security');
const { loginSchema, changePasswordSchema, parse } = require('../validation');
const totp = require('../totp');

module.exports = function authRoutes({ pool, config, loginLimiter }) {
  const router = express.Router();

  // Used on every dummy verify so unknown emails take about as long as real ones.
  let dummyHashPromise;
  const dummyHash = () => (dummyHashPromise ||= argon2.hash('not-a-real-password', { type: argon2.argon2id }));

  const regenerate = (req) =>
    new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
  const save = (req) =>
    new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
  const destroy = (req) =>
    new Promise((resolve, reject) => req.session.destroy((err) => (err ? reject(err) : resolve())));

  const clientInfo = (req) => ({
    ip: String(req.ip || '').slice(0, 64),
    ua: String(req.get('user-agent') || '').slice(0, 200),
  });

  /** Security activity log. Never lets a logging failure break the request. */
  async function logEvent(req, adminId, event) {
    try {
      const { ip, ua } = clientInfo(req);
      await pool.query(
        'INSERT INTO security_events (admin_id, event, ip, user_agent) VALUES ($1,$2,$3,$4)',
        [adminId, event, ip, ua]
      );
    } catch (err) {
      console.error(`[security-log] ${err.message}`);
    }
  }

  const isLocked = (admin) => admin.locked_until && new Date(admin.locked_until) > new Date();

  /** One failed password / 2-step code: count it and lock the account after too many. */
  async function recordFailure(req, admin, event) {
    const failed = admin.failed_logins + 1;
    const lock = failed >= config.maxFailedLogins;
    await pool.query(
      `UPDATE admins SET failed_logins = $2,
              locked_until = CASE WHEN $3 THEN now() + ($4 || ' minutes')::interval ELSE locked_until END
        WHERE id = $1`,
      [admin.id, lock ? 0 : failed, lock, String(config.lockMinutes)]
    );
    await logEvent(req, admin.id, event);
    if (lock) await logEvent(req, admin.id, 'account_locked');
  }

  /** Checks a 6-digit authenticator code, or a one-time backup code. Each code works only once. */
  async function verifySecondFactor(admin, rawCode) {
    const code = String(rawCode || '').trim();
    if (!admin.totp_enabled || !admin.totp_secret_enc) return false;
    if (totp.looksLikeBackup(code)) {
      const r = await pool.query(
        'UPDATE admin_backup_codes SET used_at = now() WHERE admin_id = $1 AND code_hash = $2 AND used_at IS NULL',
        [admin.id, totp.hashBackup(code)]
      );
      return r.rowCount === 1;
    }
    let secret;
    try { secret = totp.decryptSecret(admin.totp_secret_enc, config.sessionSecret); } catch { return false; }
    const step = totp.verifyTotp(secret, code);
    if (step === null) return false;
    // Refuse to accept the same (or an older) time step twice: stops replay of a sniffed code.
    const r = await pool.query(
      'UPDATE admins SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)',
      [admin.id, step]
    );
    return r.rowCount === 1;
  }

  async function finishLogin(req, res, adminId) {
    await pool.query(
      'UPDATE admins SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1',
      [adminId]
    );
    // New session id on privilege change (prevents session fixation)
    await regenerate(req);
    const { ip, ua } = clientInfo(req);
    req.session.adminId = adminId;
    req.session.loginAt = Date.now();
    req.session.ip = ip;
    req.session.ua = ua;
    const csrfToken = ensureCsrfToken(req);
    await save(req);
    await logEvent(req, adminId, 'login_success');
    res.json({ ok: true, csrfToken });
  }

  const ADMIN_COLUMNS =
    'id, email, password_hash, failed_logins, locked_until, totp_enabled, totp_secret_enc';

  // Who am I? Also hands out the CSRF token for the current session.
  router.get('/me', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const csrfToken = ensureCsrfToken(req);
    // Persist before replying: express-session may flush the cookie header before the
    // store write finishes, and the very next request (login) needs this session to exist.
    await save(req);
    if (!req.session.adminId) return res.json({ authenticated: false, csrfToken });
    const { rows } = await pool.query('SELECT email FROM admins WHERE id = $1', [req.session.adminId]);
    if (!rows[0]) {
      await destroy(req);
      return res.json({ authenticated: false, csrfToken: null });
    }
    res.json({ authenticated: true, email: rows[0].email, csrfToken });
  });

  router.post('/login', loginLimiter, requireCsrf, async (req, res) => {
    const parsed = parse(loginSchema, req.body || {});
    const invalid = () => jsonError(res, 401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    if (!parsed.ok) return invalid();
    const { email, password } = parsed.data;

    const { rows } = await pool.query(`SELECT ${ADMIN_COLUMNS} FROM admins WHERE email = $1`, [email]);
    const admin = rows[0];

    if (admin && isLocked(admin)) {
      await argon2.verify(await dummyHash(), password).catch(() => false);
      return jsonError(res, 429, 'LOCKED', 'Too many failed attempts. Try again later.');
    }

    let ok = false;
    if (admin) {
      ok = await argon2.verify(admin.password_hash, password).catch(() => false);
    } else {
      // Burn comparable time so response timing does not reveal which emails exist.
      await argon2.verify(await dummyHash(), password).catch(() => false);
    }

    if (!ok) {
      if (admin) await recordFailure(req, admin, 'login_failed');
      return invalid();
    }

    if (admin.totp_enabled) {
      // Password is right, but the person is not signed in yet: park them on a fresh session
      // that can do nothing except submit the second step. Failure counters are NOT reset here.
      await regenerate(req);
      req.session.pending2fa = { adminId: admin.id, at: Date.now() };
      const csrfToken = ensureCsrfToken(req);
      await save(req);
      return res.json({ ok: true, needs2fa: true, csrfToken });
    }
    await finishLogin(req, res, admin.id);
  });

  router.post('/login/2fa', loginLimiter, requireCsrf, async (req, res) => {
    const pending = req.session.pending2fa;
    if (!pending || Date.now() - pending.at > config.pendingTwoFactorMs) {
      delete req.session.pending2fa;
      return jsonError(res, 401, 'TWO_FACTOR_EXPIRED', 'That sign-in step expired. Enter your password again.');
    }
    const code = req.body && typeof req.body.code === 'string' ? req.body.code : '';
    const { rows } = await pool.query(`SELECT ${ADMIN_COLUMNS} FROM admins WHERE id = $1`, [pending.adminId]);
    const admin = rows[0];
    if (!admin) return jsonError(res, 401, 'TWO_FACTOR_EXPIRED', 'That sign-in step expired. Enter your password again.');
    if (isLocked(admin)) return jsonError(res, 429, 'LOCKED', 'Too many failed attempts. Try again later.');

    if (!(await verifySecondFactor(admin, code))) {
      await recordFailure(req, admin, 'two_factor_failed');
      return jsonError(res, 401, 'INVALID_CODE', 'That code is not correct or was already used.');
    }
    await finishLogin(req, res, admin.id);
  });

  router.post('/logout', requireCsrf, async (req, res) => {
    await destroy(req);
    res.clearCookie('sid', { path: '/' });
    res.json({ ok: true });
  });

  router.post('/change-password', requireAdmin, requireCsrf, async (req, res) => {
    const parsed = parse(changePasswordSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Please check the highlighted fields.', fields: parsed.fields },
      });
    }
    const { currentPassword, newPassword } = parsed.data;
    const { rows } = await pool.query('SELECT password_hash FROM admins WHERE id = $1', [req.session.adminId]);
    const valid = rows[0] && (await argon2.verify(rows[0].password_hash, currentPassword).catch(() => false));
    if (!valid) return jsonError(res, 400, 'WRONG_PASSWORD', 'Current password is incorrect.');

    const hash = await argon2.hash(newPassword, { type: argon2.argon2id });
    await pool.query('UPDATE admins SET password_hash = $2 WHERE id = $1', [req.session.adminId, hash]);

    // Sign out every other session of this admin
    await pool.query(
      `DELETE FROM user_sessions WHERE (sess->>'adminId') = $1 AND sid <> $2`,
      [String(req.session.adminId), req.sessionID]
    );
    await logEvent(req, req.session.adminId, 'password_changed');
    res.json({ ok: true });
  });

  // ---------- Security centre (signed-in admin only) ----------
  const sidLabel = (sid) => crypto.createHash('sha256').update(sid).digest('hex').slice(0, 12);

  router.get('/security', requireAdmin, async (req, res) => {
    const id = req.session.adminId;
    const [adm, codes, ev, ses] = await Promise.all([
      pool.query('SELECT totp_enabled FROM admins WHERE id = $1', [id]),
      pool.query('SELECT count(*)::int AS n FROM admin_backup_codes WHERE admin_id = $1 AND used_at IS NULL', [id]),
      pool.query(
        'SELECT event, ip, user_agent, created_at FROM security_events WHERE admin_id = $1 ORDER BY created_at DESC, id DESC LIMIT 20',
        [id]
      ),
      pool.query(
        `SELECT sid, sess->>'ip' AS ip, sess->>'ua' AS ua, sess->>'loginAt' AS login_at, expire
           FROM user_sessions WHERE (sess->>'adminId') = $1 AND expire > now() ORDER BY expire DESC`,
        [String(id)]
      ),
    ]);
    res.json({
      twoFactorEnabled: Boolean(adm.rows[0] && adm.rows[0].totp_enabled),
      backupCodesLeft: codes.rows[0].n,
      events: ev.rows,
      sessions: ses.rows.map((s) => ({
        id: sidLabel(s.sid),
        current: s.sid === req.sessionID,
        ip: s.ip,
        userAgent: s.ua,
        signedInAt: s.login_at ? new Date(Number(s.login_at)).toISOString() : null,
      })),
    });
  });

  router.post('/sessions/revoke-others', requireAdmin, requireCsrf, async (req, res) => {
    const r = await pool.query(
      `DELETE FROM user_sessions WHERE (sess->>'adminId') = $1 AND sid <> $2`,
      [String(req.session.adminId), req.sessionID]
    );
    await logEvent(req, req.session.adminId, 'other_sessions_signed_out');
    res.json({ ok: true, signedOut: r.rowCount });
  });

  async function loadAdmin(req) {
    const { rows } = await pool.query(`SELECT ${ADMIN_COLUMNS} FROM admins WHERE id = $1`, [req.session.adminId]);
    return rows[0];
  }

  /** Re-asks for the password before a sensitive change. Wrong guesses count towards the lockout. */
  async function confirmPassword(req, res, admin, password) {
    const ok = typeof password === 'string' &&
      (await argon2.verify(admin.password_hash, password).catch(() => false));
    if (!ok) {
      await recordFailure(req, admin, 'password_confirm_failed');
      jsonError(res, 400, 'WRONG_PASSWORD', 'Password is incorrect.');
      return false;
    }
    return true;
  }

  async function replaceBackupCodes(adminId) {
    const codes = totp.newBackupCodes(8);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM admin_backup_codes WHERE admin_id = $1', [adminId]);
      for (const c of codes) {
        await client.query('INSERT INTO admin_backup_codes (admin_id, code_hash) VALUES ($1,$2)', [adminId, totp.hashBackup(c)]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    return codes;
  }

  // Step 1: make a fresh secret (stored encrypted, not active yet) and show it as a QR code.
  router.post('/2fa/setup', requireAdmin, requireCsrf, async (req, res) => {
    const admin = await loadAdmin(req);
    if (admin.totp_enabled) return jsonError(res, 409, 'ALREADY_ENABLED', 'Two-step verification is already on.');
    const secret = totp.generateSecret();
    await pool.query('UPDATE admins SET totp_secret_enc = $2, totp_last_step = NULL WHERE id = $1', [
      admin.id,
      totp.encryptSecret(secret, config.sessionSecret),
    ]);
    const url = totp.otpauthUrl(secret, admin.email);
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
    res.json({ secret, qr });
  });

  // Step 2: the person proves their app works by typing a current code. Only then is it switched on.
  router.post('/2fa/enable', requireAdmin, requireCsrf, async (req, res) => {
    const admin = await loadAdmin(req);
    if (admin.totp_enabled) return jsonError(res, 409, 'ALREADY_ENABLED', 'Two-step verification is already on.');
    if (!admin.totp_secret_enc) return jsonError(res, 400, 'NO_SETUP', 'Start the setup first.');
    const code = req.body && typeof req.body.code === 'string' ? req.body.code.trim() : '';
    let secret;
    try { secret = totp.decryptSecret(admin.totp_secret_enc, config.sessionSecret); } catch { secret = null; }
    const step = secret ? totp.verifyTotp(secret, code) : null;
    if (step === null) return jsonError(res, 400, 'INVALID_CODE', 'That code is not correct. Check the time on your phone and try again.');
    await pool.query('UPDATE admins SET totp_enabled = true, totp_last_step = $2 WHERE id = $1', [admin.id, step]);
    const backupCodes = await replaceBackupCodes(admin.id);
    await logEvent(req, admin.id, 'two_factor_enabled');
    res.json({ ok: true, backupCodes });
  });

  router.post('/2fa/disable', requireAdmin, requireCsrf, async (req, res) => {
    const admin = await loadAdmin(req);
    if (!admin.totp_enabled) return jsonError(res, 409, 'NOT_ENABLED', 'Two-step verification is not on.');
    if (!(await confirmPassword(req, res, admin, req.body && req.body.password))) return;
    if (!(await verifySecondFactor(admin, req.body && req.body.code))) {
      await recordFailure(req, admin, 'two_factor_failed');
      return jsonError(res, 400, 'INVALID_CODE', 'That code is not correct or was already used.');
    }
    await pool.query(
      'UPDATE admins SET totp_enabled = false, totp_secret_enc = NULL, totp_last_step = NULL WHERE id = $1',
      [admin.id]
    );
    await pool.query('DELETE FROM admin_backup_codes WHERE admin_id = $1', [admin.id]);
    await logEvent(req, admin.id, 'two_factor_disabled');
    res.json({ ok: true });
  });

  router.post('/2fa/backup-codes', requireAdmin, requireCsrf, async (req, res) => {
    const admin = await loadAdmin(req);
    if (!admin.totp_enabled) return jsonError(res, 409, 'NOT_ENABLED', 'Turn on two-step verification first.');
    if (!(await confirmPassword(req, res, admin, req.body && req.body.password))) return;
    const backupCodes = await replaceBackupCodes(admin.id);
    await logEvent(req, admin.id, 'backup_codes_regenerated');
    res.json({ ok: true, backupCodes });
  });

  return router;
};
