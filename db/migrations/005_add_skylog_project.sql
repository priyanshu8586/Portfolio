-- 005_add_skylog_project.sql — adds the Sky Log project to the portfolio (once).
-- Safe to re-run: it does nothing if a project with this repository link already exists.
-- Edit, reorder or fix the links any time from the admin dashboard (Projects tab).

INSERT INTO projects (title, summary, tags, live_url, repo_url, sort_order, is_published)
SELECT
  'Sky Log',
  'A real-time weather app in plain HTML, CSS and JavaScript, with no API key and no build step. Shows current conditions, a 16-day forecast, air quality, sunrise and sunset, favorites and a map, with a hand-drawn scene that follows the live sky. Installable as an app (PWA), works offline, and ships as an Android APK.',
  ARRAY['HTML','CSS','JavaScript','PWA','Open-Meteo'],
  'https://priyanshu8586.github.io/Sky-log/',
  'https://github.com/priyanshu8586/Sky-log',
  COALESCE((SELECT max(sort_order) FROM projects), 0) + 1,
  true
WHERE NOT EXISTS (SELECT 1 FROM projects WHERE repo_url = 'https://github.com/priyanshu8586/Sky-log');
