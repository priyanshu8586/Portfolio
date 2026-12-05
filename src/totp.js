'use strict';
// Time-based one-time passwords (RFC 6238, SHA-1, 6 digits, 30 s) using only node:crypto,
// plus helpers to keep the secret encrypted at rest and to make backup codes.
const crypto = require('node:crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  let bits = 0, value = 0; const out = [];
  for (const ch of str.replace(/=+$/, '').toUpperCase()) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('bad base32');
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

const generateSecret = () => base32Encode(crypto.randomBytes(20));

function hotp(secretB32, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);
const codeAt = (secretB32, ms = Date.now()) => hotp(secretB32, stepAt(ms));

/** Returns the matching time step (so the caller can refuse replays) or null. Allows ±1 step of clock drift. */
function verifyTotp(secretB32, code, ms = Date.now()) {
  if (!/^\d{6}$/.test(code)) return null;
  const now = stepAt(ms);
  let found = null;
  for (let s = now - 1; s <= now + 1; s += 1) {
    const expected = Buffer.from(hotp(secretB32, s));
    if (crypto.timingSafeEqual(expected, Buffer.from(code))) found = s; // no early exit: constant work
  }
  return found;
}

const otpauthUrl = (secret, email, issuer = 'Portfolio Admin') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}` +
  `?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;

// --- secret encryption at rest (AES-256-GCM, key derived from SESSION_SECRET) ---
const keyFrom = (sessionSecret) => crypto.createHash('sha256').update(`totp-key:${sessionSecret}`).digest();

function encryptSecret(secret, sessionSecret) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyFrom(sessionSecret), iv);
  const enc = Buffer.concat([c.update(secret, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

function decryptSecret(payload, sessionSecret) {
  const [iv, tag, enc] = payload.split('.').map((p) => Buffer.from(p, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', keyFrom(sessionSecret), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

// --- backup codes: 10 chars from a 32-letter alphabet, shown as xxxxx-xxxxx, stored only as SHA-256 ---
function newBackupCodes(n = 8) {
  return Array.from({ length: n }, () => {
    const raw = Array.from(crypto.randomBytes(10), (b) => B32[b & 31].toLowerCase()).join('');
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}
const normalizeBackup = (s) => s.toLowerCase().replace(/[\s-]/g, '');
const hashBackup = (s) => crypto.createHash('sha256').update(normalizeBackup(s)).digest('hex');
const looksLikeBackup = (s) => /^[a-z2-7]{10}$/.test(normalizeBackup(s));

module.exports = {
  generateSecret, verifyTotp, codeAt, stepAt, otpauthUrl,
  encryptSecret, decryptSecret, newBackupCodes, hashBackup, looksLikeBackup, base32Encode, base32Decode,
};
