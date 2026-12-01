/**
 * Helpers shared by the report exporters.
 */

/** Escape text for HTML text and attribute contexts. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Make a string safe to display without leaking the machine's layout.
 *
 * A verification report is meant to be attached to a ticket or a CI run, so an
 * absolute path such as `E:\Projects\App\reports\...` is both noise and a small
 * information leak. The project root is rewritten to `.`; any remaining drive
 * absolute path is reduced to `[local path]`; `file://` URLs are reduced to the
 * same marker. The function only rewrites display text — links are built from
 * validated artifact paths, never from this output.
 *
 * @param {unknown} value
 * @param {string} [root] absolute project root
 */
export function sanitizeText(value, root) {
  let text = String(value ?? '');
  if (root) {
    for (const form of [root, root.split('\\').join('/'), root.split('/').join('\\')]) {
      if (form) text = text.split(form).join('.');
    }
  }
  text = text.replace(/file:\/\/\/\S+/gi, '[local path]');
  text = text.replace(/\b[A-Za-z]:(?:\\\\|\\|\/)[^\s"'<>|]*/g, '[local path]');
  return text;
}

/**
 * Collect element references the checks already emit (`selector` strings).
 *
 * Check evidence has one shape per check, so this walks the structure instead of
 * hard-coding those shapes. Nothing is inferred: an entry without a `selector`
 * is ignored. Results are de-duplicated by selector, in first-seen order.
 *
 * @param {unknown} evidence
 * @param {number} [limit]
 * @returns {Array<{selector: string, text?: string, reason?: string, html?: string}>}
 */
export function collectElements(evidence, limit = 50) {
  const found = [];
  const seen = new Set();

  const visit = (value, depth) => {
    if (depth > 8 || found.length >= limit || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const selector = typeof value.selector === 'string' ? value.selector.trim() : null;
    if (selector && !seen.has(selector)) {
      seen.add(selector);
      const entry = { selector };
      if (typeof value.text === 'string' && value.text.trim() !== '') entry.text = value.text.trim();
      if (typeof value.reason === 'string' && value.reason.trim() !== '') {
        entry.reason = value.reason.trim();
      }
      if (typeof value.html === 'string' && value.html.trim() !== '') entry.html = value.html.trim();
      found.push(entry);
    }
    for (const child of Object.values(value)) visit(child, depth + 1);
  };

  visit(evidence, 0);
  return found;
}

/** First 12 hex characters, for showing a fingerprint without drowning the page. */
export function shortHash(sha256) {
  if (typeof sha256 !== 'string') return null;
  return sha256.length > 12 ? `${sha256.slice(0, 12)}…` : sha256;
}

/** URL-safe element id from arbitrary label fragments. */
export function slugify(...parts) {
  return parts
    .map((part) => String(part ?? '').toLowerCase())
    .join('-')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
