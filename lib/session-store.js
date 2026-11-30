/**
 * session-store.js — SessionId → workspace directory mapping.
 *
 * In-memory Map backed by a JSON sidecar file in the workplace root. The
 * sidecar lets a restarted DSH hand a restored session the same directory it
 * had before; DSH's own SessionHeader is immutable after creation, so a plugin
 * cannot persist this mapping on the session itself.
 *
 * Entry shape: { dir: string, auto: boolean }
 *   dir  — absolute path of the session workspace
 *   auto — true when `dir` is still the timestamp fallback and may be renamed
 *          to a semantic name once the first user message arrives
 *
 * Loading is SYNCHRONOUS on purpose: `apply()` must know the previous run's
 * mapping before the first `session/created` or `agent/created` can fire,
 * otherwise a restored session gets a second directory with a new name.
 *
 * Legacy string form ("id": "/path") is still accepted.
 */

import { readFileSync, existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';

/** @type {Map<string, { dir: string, auto: boolean }>} */
const entries = new Map();

/**
 * @param {unknown} value
 * @returns {{ dir: string, auto: boolean } | null}
 */
function normalizeEntry(value) {
  if (typeof value === 'string' && value.length > 0) return { dir: value, auto: false };
  if (value && typeof value === 'object' && typeof value.dir === 'string' && value.dir.length > 0) {
    return { dir: value.dir, auto: value.auto === true };
  }
  return null;
}

/**
 * Load persisted mappings from the sidecar file, synchronously.
 *
 * A missing file is the normal first run. A corrupt file is ignored rather than
 * thrown so a broken sidecar can never stop the plugin from mounting.
 *
 * @param {string} filePath absolute path to the sidecar file
 * @returns {number} number of entries loaded
 */
export function loadSync(filePath) {
  entries.clear();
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
 * Persist every mapping.
 *
 * @param {string} filePath absolute path to the sidecar file
 */
export async function save(filePath) {
  const obj = Object.fromEntries(entries);
  await writeFile(filePath, JSON.stringify(obj, null, 2), 'utf-8');
}

/**
 * @param {string} sessionId
 * @param {string} dir absolute path
 * @param {boolean} [auto] true while the name is the renameable timestamp form
 */
export function set(sessionId, dir, auto = false) {
  entries.set(String(sessionId), { dir, auto: auto === true });
}

/**
 * @param {string} sessionId
 * @returns {{ dir: string, auto: boolean } | undefined}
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

/** @returns {Array<[string, { dir: string, auto: boolean }]>} */
export function allEntries() {
  return [...entries.entries()];
}

/** Test hook: drop every in-memory mapping. */
export function clear() {
  entries.clear();
}