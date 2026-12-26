-- 008_add_qr_code_maker_project.sql — adds the QR Code Maker project to the portfolio (once).
-- It is a Python command-line tool, so there is no live demo link; the source code link is set.
-- Safe to re-run: skipped if a project with this repository link already exists.

INSERT INTO projects (title, summary, tags, live_url, repo_url, sort_order, is_published)
SELECT
  'QR Code Maker',
  'A Python command-line tool that makes QR codes for websites, text, contacts, Wi-Fi, email, phone and SMS, WhatsApp, locations, social profiles, UPI payments, calendar events, PDFs and app downloads. Supports custom colours, a built-in QR scanner, a history of what you made and bulk generation. Everything is saved locally on your computer.',
  ARRAY['Python','qrcode','Pillow','CLI'],
  NULL,
  'https://github.com/priyanshu8586/QR-code-maker',
  COALESCE((SELECT max(sort_order) FROM projects), 0) + 1,
  true
WHERE NOT EXISTS (SELECT 1 FROM projects WHERE repo_url = 'https://github.com/priyanshu8586/QR-code-maker');
