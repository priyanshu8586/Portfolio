-- 006_add_three_games_tools.sql — adds RPS Arena, Password Generator and Akshar to the portfolio (once each).
-- Safe to re-run: each insert is skipped if a project with that repository link already exists.
-- Add live demo links, edit text or reorder from the admin dashboard (Projects tab).

INSERT INTO projects (title, summary, tags, live_url, repo_url, sort_order, is_published)
SELECT
  'RPS Arena',
  'A neon sci-fi Rock Paper Scissors game in plain HTML, CSS and JavaScript. Play against the Core AI with a 3-2-1 countdown and animated reveal, live scores, a streak counter, saved best score, round history, sound effects and keyboard controls. Responsive and accessible, with no frameworks and no build step.',
  ARRAY['HTML','CSS','JavaScript'],
  NULL,
  'https://github.com/priyanshu8586/Rock-paper-scissor-game',
  COALESCE((SELECT max(sort_order) FROM projects), 0) + 1,
  true
WHERE NOT EXISTS (SELECT 1 FROM projects WHERE repo_url = 'https://github.com/priyanshu8586/Rock-paper-scissor-game');

INSERT INTO projects (title, summary, tags, live_url, repo_url, sort_order, is_published)
SELECT
  'Password Generator',
  'Creates strong random passwords with adjustable length (8 to 32), upper and lower case letters, numbers and symbols. Uses the browser''s Web Crypto API for secure randomness, shows a strength indicator, copies to the clipboard in one click and works well on phones.',
  ARRAY['HTML','CSS','JavaScript','Web Crypto API'],
  NULL,
  'https://github.com/priyanshu8586/Password-guest',
  COALESCE((SELECT max(sort_order) FROM projects), 0) + 1,
  true
WHERE NOT EXISTS (SELECT 1 FROM projects WHERE repo_url = 'https://github.com/priyanshu8586/Password-guest');

INSERT INTO projects (title, summary, tags, live_url, repo_url, sort_order, is_published)
SELECT
  'Akshar',
  'A 5-letter word guessing game in HTML, CSS and vanilla JavaScript. Six tries with green, yellow and gray feedback, on-screen and physical keyboard, a coins and hint system, stats with streaks, dark mode, and daily or random words. Progress is saved in the browser.',
  ARRAY['HTML','CSS','JavaScript'],
  NULL,
  'https://github.com/priyanshu8586/Akshar',
  COALESCE((SELECT max(sort_order) FROM projects), 0) + 1,
  true
WHERE NOT EXISTS (SELECT 1 FROM projects WHERE repo_url = 'https://github.com/priyanshu8586/Akshar');
