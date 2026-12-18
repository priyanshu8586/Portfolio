-- 007_live_links_for_games.sql — live demo links (GitHub Pages) for RPS Arena, Password Generator and Akshar.
-- Only fills in a link where none is set, so anything you edit in the admin dashboard is never overwritten.

UPDATE projects SET live_url = 'https://priyanshu8586.github.io/Rock-paper-scissor-game/', updated_at = now()
 WHERE repo_url = 'https://github.com/priyanshu8586/Rock-paper-scissor-game' AND live_url IS NULL;
UPDATE projects SET live_url = 'https://priyanshu8586.github.io/Password-guest/', updated_at = now()
 WHERE repo_url = 'https://github.com/priyanshu8586/Password-guest' AND live_url IS NULL;
UPDATE projects SET live_url = 'https://priyanshu8586.github.io/Akshar/', updated_at = now()
 WHERE repo_url = 'https://github.com/priyanshu8586/Akshar' AND live_url IS NULL;
