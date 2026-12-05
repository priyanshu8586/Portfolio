'use strict';
const express = require('express');
const { jsonError } = require('../middleware/security');
const { contactSchema, parse } = require('../validation');

module.exports = function publicRoutes({ pool, contactLimiter }) {
  const router = express.Router();

  // Content for the public portfolio page
  router.get('/site', async (_req, res) => {
    const [settings, projects, photo] = await Promise.all([
      pool.query('SELECT key, value FROM settings'),
      pool.query(
        `SELECT id, title, summary, tags, live_url, repo_url
           FROM projects WHERE is_published = true
          ORDER BY sort_order, id`
      ),
      pool.query('SELECT style, (extract(epoch FROM updated_at))::bigint AS v FROM portrait WHERE id = 1'),
    ]);
    const profile = Object.fromEntries(settings.rows.map((r) => [r.key, r.value]));
    const portrait = photo.rows[0]
      ? { url: `/api/public/portrait?v=${photo.rows[0].v}`, style: photo.rows[0].style }
      : null;
    // Revalidate every time (Express adds an ETag), so dashboard edits show up immediately.
    res.set('Cache-Control', 'no-cache');
    res.json({ profile, projects: projects.rows, portrait });
  });

  // The profile photo itself. The type comes from our own validated record, never the client.
  router.get('/portrait', async (_req, res) => {
    const { rows } = await pool.query('SELECT mime, data FROM portrait WHERE id = 1');
    if (!rows[0]) return jsonError(res, 404, 'NOT_FOUND', 'No photo has been uploaded.');
    res.set('Content-Type', rows[0].mime);
    res.set('Cache-Control', 'no-cache'); // Express adds an ETag, so unchanged photos return 304
    res.send(rows[0].data);
  });

  // Contact form
  router.post('/contact', contactLimiter, async (req, res) => {
    const parsed = parse(contactSchema, req.body || {});
    if (!parsed.ok) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Please check the highlighted fields.', fields: parsed.fields },
      });
    }
    const { name, email, subject, message, website } = parsed.data;

    // Honeypot: bots fill the hidden field. Pretend success, store nothing.
    if (website) return res.status(201).json({ ok: true });

    await pool.query(
      'INSERT INTO messages (name, email, subject, body) VALUES ($1, $2, $3, $4)',
      [name, email, subject, message]
    );
    res.status(201).json({ ok: true });
  });

  router.use((_req, res) => jsonError(res, 404, 'NOT_FOUND', 'Not found.'));
  return router;
};
