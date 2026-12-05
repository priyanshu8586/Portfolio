'use strict';
// Creates (or resets the password of) the admin account.
// Usage: npm run create-admin -- you@example.com
// The password is prompted for without echo, or read from ADMIN_PASSWORD for automation.
// Lost your phone and backup codes? Add RESET_2FA=1 to also switch two-step verification off.
require('dotenv').config();
const readline = require('node:readline');
const argon2 = require('argon2');
const { Pool } = require('pg');

const MIN_LENGTH = 12;

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    rl.question(question, (answer) => { rl.output.write('\n'); rl.close(); resolve(answer); });
  });
}

async function main() {
  const email = (process.argv[2] || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error('Usage: npm run create-admin -- you@example.com');
    process.exit(1);
  }
  const password = process.env.ADMIN_PASSWORD || (await promptHidden(`Password (min ${MIN_LENGTH} chars): `));
  if (password.length < MIN_LENGTH) {
    console.error(`Password must be at least ${MIN_LENGTH} characters.`);
    process.exit(1);
  }
  const hash = await argon2.hash(password, { type: argon2.argon2id });
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: true } : false,
  });
  await pool.query(
    `INSERT INTO admins (email, password_hash) VALUES ($1, $2)
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash, failed_logins = 0, locked_until = NULL`,
    [email, hash]
  );
  if (process.env.RESET_2FA === '1') {
    // Recovery path for a lost phone AND lost backup codes: only someone with server access can do this.
    await pool.query(
      `UPDATE admins SET totp_enabled = false, totp_secret_enc = NULL, totp_last_step = NULL WHERE email = $1`,
      [email]
    );
    await pool.query('DELETE FROM admin_backup_codes WHERE admin_id = (SELECT id FROM admins WHERE email = $1)', [email]);
    console.log('Two-step verification was switched off for this account.');
  }
  await pool.end();
  console.log(`Admin account ready for ${email}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
