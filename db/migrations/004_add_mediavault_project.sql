-- 004_add_mediavault_project.sql — adds the MediaVault project to the portfolio (once).
-- Safe to re-run: it does nothing if a project with this repository link already exists.
-- Edit or reorder it any time from the admin dashboard (Projects tab).

INSERT INTO projects (title, summary, tags, live_url, repo_url, sort_order, is_published)
SELECT
  'MediaVault',
  'Paste a YouTube, Instagram, Facebook or Pinterest link and MediaVault asks the platform''s official API what is available: title, creator, duration, thumbnail and any files the platform permits you to save. Where no authorized download exists it links to the original, with no decoy buttons. Includes accounts, history, a dashboard, rate limiting and SSRF protection.',
  ARRAY['Next.js','TypeScript','Tailwind CSS','Supabase','PostgreSQL'],
  'https://mediavault-8fpe.onrender.com',
  'https://github.com/priyanshu8586/Media-',
  COALESCE((SELECT max(sort_order) FROM projects), 0) + 1,
  true
WHERE NOT EXISTS (SELECT 1 FROM projects WHERE repo_url = 'https://github.com/priyanshu8586/Media-');
