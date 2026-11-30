/**
 * session-store.js — SessionId → workspace directory mapping.
 *
 * In-memory Map backed by a JSON sidecar file in the workplace root. The
 * sidecar lets a restarted DSH hand a restored session the same directory it
 * had before; DSH's own SessionHeader is immutable after creation, so a plugin
 * cannot persist this mapping on the session itself.
 *
 * Entry shape: { dir: string, auto: boolean, at?: number }
 *   dir  — absolute path of the session workspace
 *   auto — true when `dir` is still a name the plugin may change; only the
 *          `semantic` strategy ever sets this
 *   at   — the session's `header.createdAt` in epoch milliseconds. This is the
 *          instant the directory name encodes, kept verbatim so the browser
 *          half can print an absolute stamp even for a `semantic` directory
 *          name, which carries no digits at all.
 *
 * Loading is SYNCHRONOUS on purpose: `apply()` must know the previous run's
 * mapping before the first `session/created` or `agent/created` can fire,
 * otherwise a restored session gets a second directory with a new name.
 *
 * Legacy string form ("id": "/path") and the older { dir, auto } object are
 * both still accepted; `at` stays undefined until a session is seen again.
 */

import { readFileSync, existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { normalizePath, isInside } from './path-utils.js';

/**
 * @typedef {{ dir: string, auto: boolean, at?: number }} StoreEntry
 */

/** @type {Map<string, StoreEntry>} */
const entries = new Map();

/**
 * @param {unknown} value
 * @returns {StoreEntry | null}
 */
function normalizeEntry(value) {
  if (typeof value === 'string' && value.length > 0) return { dir: value, auto: false };
  if (value && typeof value === 'object' && typeof value.dir === 'string' && value.dir.length > 0) {
    /** @type {StoreEntry} */
    const entry = { dir: value.dir, auto: value.auto === true };
    const at = Number(value.at);
    if (Number.isFinite(at) && at > 0) entry.at = at;
    return entry;
  }
  return null;
}

/**
 * Load persisted mappings from the sidecar file, synchronously.
 *
 * A missing file is the normal first run. A corrupt file is ignored rather than
 * thrown so a broken sidecar can never stop the plugin from mounting.
 *
 * `merge` matters: one sidecar exists per workplace root, and a process may see
 * several roots. Calling with `merge: true` adds that root's rows to the live
 * map instead of wiping the rows other roots already contributed.
 *
 * @param {string} filePath absolute path to the sidecar file
 * @param {boolean} [merge] keep the rows already in memory
 * @returns {number} number of entries loaded from this file
 */
export function loadSync(filePath, merge = false) {
  if (!merge) entries.clear();
  if (!existsSync(filePath)) return 0;
  try {
    const data = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (!data || typeof data !== 'object') return 0;
    let loaded = 0;
    for (const [id, value] of Object.entries(data)) {
      const entry = normalizeEntry(value);
      if (!entry) continue;
      entries.set(id, entry);
      loaded += 1;
    }
    return loaded;
  } catch {
    return 0;
  }
}

/**
 * Persist the mapping into one sidecar.
 *
 * When `root` is given only the rows whose directory lives inside that root are
 * written: one sidecar per workplace root must stay a description of that root,
 * even though the in-memory map is shared by every root in the process.
 *
 * @param {string} filePath absolute path to the sidecar file
 * @param {string} [root] absolute workplace root to filter by
 */
export async function save(filePath, root) {
  const rows = root === undefined
    ? [...entries]
    : [...entries].filter(([, entry]) => isInside(normalizePath(entry.dir), normalizePath(root)));
  await writeFile(filePath, JSON.stringify(Object.fromEntries(rows), null, 2), 'utf-8');
}

/**
 * @param {string} sessionId
 * @param {string} dir absolute path
 * @param {boolean} [auto] true while the name is the renameable timestamp form
 * @param {number} [at] the session's `header.createdAt`
 */
export function set(sessionId, dir, auto = false, at = undefined) {
  /** @type {StoreEntry} */
  const entry = { dir, auto: auto === true };
  const stamp = Number(at);
  if (Number.isFinite(stamp) && stamp > 0) entry.at = stamp;
  entries.set(String(sessionId), entry);
}

/**
 * Record the creation instant on an entry that predates the field.
 *
 * @param {string} sessionId
 * @param {number} at epoch milliseconds
 * @returns {boolean} whether the entry changed
 */
export function stamp(sessionId, at) {
  const entry = entries.get(String(sessionId));
  const value = Number(at);
  if (!entry || !Number.isFinite(value) || value <= 0) return false;
  if (entry.at === value) return false;
  entry.at = value;
  return true;
}

/**
 * @param {string} sessionId
 * @returns {StoreEntry | undefined}
 */
export function get(sessionId) {
  return entries.get(String(sessionId));
}

/**
 * @param {string} sessionId
 * @returns {string | undefined} absolute directory path
 */
export function dirOf(sessionId) {
  return entries.get(String(sessionId))?.dir;
}

/**
 * @param {string} sessionId
 * @returns {boolean} whether an entry existed
 */
export function remove(sessionId) {
  return entries.delete(String(sessionId));
}

/** @returns {number} */
export function count() {
  return entries.size;
}

/** @returns {string[]} every known session directory (absolute) */
export function allDirs() {
  return [...entries.values()].map((entry) => entry.dir);
}

/** @returns {Array<[string, StoreEntry]>} */
export function allEntries() {
  return [...entries.entries()];
}

/** Test hook: drop every in-memory mapping. */
export function clear() {
  entries.clear();
}