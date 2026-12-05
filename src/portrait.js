'use strict';

const MAX_BYTES = 3 * 1024 * 1024; // matches the CHECK constraint in migration 002
const STYLES = ['circle', 'cutout'];

/**
 * Identify an image by its first bytes, never by what the client claims.
 * Only PNG, JPEG and WebP are accepted. SVG is deliberately excluded (it can carry scripts).
 */
function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (
    buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG' &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

module.exports = { MAX_BYTES, STYLES, detectImageType };
