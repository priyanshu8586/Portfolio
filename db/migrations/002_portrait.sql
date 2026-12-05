-- 002_portrait.sql — one profile photo, stored in the database.
-- (Render's free web services have a temporary disk: files saved there vanish on redeploy,
--  so the image lives in PostgreSQL next to the rest of the site's data.)

CREATE TABLE IF NOT EXISTS portrait (
  id          SMALLINT    PRIMARY KEY DEFAULT 1 CHECK (id = 1),   -- exactly one row
  mime        TEXT        NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
  data        BYTEA       NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 3145728),
  style       TEXT        NOT NULL DEFAULT 'circle' CHECK (style IN ('circle', 'cutout')),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
