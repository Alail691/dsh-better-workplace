/**
 * dir-namer.js — Generates semantic directory names for session workspaces.
 *
 * Strategy:
 *   "semantic" (default): extract English keywords from the title/message,
 *                         slugify, trim to ≤40 chars. Chinese text falls back
 *                         to timestamp-hash (TODO: pinyin transliteration).
 *   "timestamp":           always use YYYY-MM-DD-<hash6> format.
 *
 * The session's `createdAt` timestamp ensures uniqueness, and the short hash
 * suffix guards against collisions when multiple sessions start in the same
 * minute.
 */

import { createHash } from 'node:crypto';

/**
 * @param {object} opts
 * @param {string}  [opts.title]   — session title (from session-title plugin)
 * @param {string}  [opts.message] — first user message text
 * @param {number}  opts.createdAt — session creation timestamp (ms)
 * @param {'semantic'|'timestamp'} [opts.strategy='semantic']
 * @returns {string} directory name (alphanumeric + hyphens, ≤40 chars)
 */
export function generateDirName({ title, message, createdAt, strategy = 'semantic' }) {
  if (strategy === 'timestamp') {
    return timestampName(createdAt);
  }

  // Try semantic from title first, then from message
  const source = title || message || '';
  if (source) {
    const name = semanticName(source);
    if (name) return name;
  }

  // Fallback to timestamp
  return timestampName(createdAt);
}

/** @param {number} ms — creation timestamp */
function timestampName(ms) {
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hash = shortHash(String(ms));
  return `${yyyy}-${mm}-${dd}-${hash}`;
}

/**
 * Extract semantic keywords from text.
 * Current implementation:
 *   - Remove Markdown, code blocks, URLs, and punctuation
 *   - Split into words, keep only English alphabet words ≥3 chars
 *   - Take first 3–5 meaningful words, join with hyphens
 *   - Max 40 characters total
 *
 * TODO: Chinese pinyin transliteration — for Chinese titles, transliterate
 *       key terms to pinyin so the directory name remains meaningful.
 *       Current fallback: returns null for Chinese-only input, which triggers
 *       timestampName() fallback in generateDirName().
 *
 * @param {string} text
 * @returns {string|null} semantic name or null if no English keywords extracted
 */
function semanticName(text) {
  // Strip Markdown, code blocks, URLs, special characters
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')   // fenced code blocks
    .replace(/`[^`]*`/g, ' ')           // inline code
    .replace(/https?:\/\/\S+/g, ' ')    // URLs
    .replace(/[^\w\s-]/g, ' ')          // non-word, non-space, non-hyphen
    .replace(/\s+/g, ' ')
    .trim();

  // Split into words, keep only English alphabet words ≥3 chars
  const words = cleaned
    .split(/\s+/)
    .filter(w => /^[a-zA-Z]{3,}$/.test(w))
    .map(w => w.toLowerCase());

  if (words.length === 0) return null;

  // Remove common stop words for cleaner directory names
  const stopWords = new Set([
    'the', 'and', 'for', 'that', 'this', 'with', 'from',
    'have', 'are', 'was', 'not', 'but', 'can', 'has',
    'just', 'like', 'what', 'when', 'where', 'which',
    'will', 'would', 'should', 'could', 'about', 'also',
    'than', 'then', 'been', 'into', 'over',
  ]);

  const meaningful = words.filter(w => !stopWords.has(w));

  // Take up to 5 words, join with hyphens, truncate to 40 chars
  const selected = meaningful.slice(0, 5);
  if (selected.length === 0) return words.slice(0, 3).join('-').slice(0, 40);

  let name = selected.join('-');
  if (name.length > 40) {
    // Trim word by word until ≤40 chars
    const parts = name.split('-');
    let result = '';
    for (const p of parts) {
      const next = result ? `${result}-${p}` : p;
      if (next.length > 40) break;
      result = next;
    }
    name = result;
  }
  return name || selected[0].slice(0, 40);
}

/** Generate a stable 6-char hex hash from input string. */
function shortHash(input) {
  return createHash('sha256').update(input).digest('hex').slice(0, 6);
}