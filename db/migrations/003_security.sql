-- 003_security.sql — two-step verification, backup codes, security activity log

ALTER TABLE admins ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS totp_enabled    BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS totp_last_step  BIGINT;

CREATE TABLE IF NOT EXISTS admin_backup_codes (
  id         BIGSERIAL PRIMARY KEY,
  admin_id   BIGINT      NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  code_hash  TEXT        NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (admin_id, code_hash)
);

CREATE TABLE IF NOT EXISTS security_events (
  id         BIGSERIAL PRIMARY KEY,
  admin_id   BIGINT REFERENCES admins(id) ON DELETE CASCADE,
  event      TEXT        NOT NULL CHECK (char_length(event) BETWEEN 1 AND 60),
  ip         TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_security_events_admin_time ON security_events (admin_id, created_at DESC);
