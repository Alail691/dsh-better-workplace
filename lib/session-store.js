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
import { chmod, lstat, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname } from 'node:path';
import { normalizePath, isInside } from './path-utils.js';

/**
 * Identity of the directory a row describes.
 *
 * A path is not an identity. The same path can name a different directory after
 * a delete-and-recreate, and a row can be hand-edited to name someone else's
 * folder. `dev`+`ino` is the directory the row was written for; `birth` is the
 * fallback on filesystems that report neither.
 *
 * @typedef {{ dev?: number, ino?: number, birth?: number }} DirIdentity
 */

/**
 * @typedef {{ dir: string, auto: boolean, at?: number, ident?: DirIdentity }} StoreEntry
 */

/** @type {Map<string, StoreEntry>} */
const entries = new Map();

/**
 * Roots this process has actually mounted, normalized.
 *
 * Deletion is permanent, so the plugin has to be able to tell "a directory I
 * allocated under a workplace root" from "a path that appeared in a JSON file".
 * This set is module-level on purpose: `apply()` runs once per plugin instance,
 * while the map and the roots it describes are shared, and a second instance
 * must not treat the first one's rows as foreign. A root is registered when a
 * sidecar is loaded from it or written to it, so the only directories that ever
 * qualify are the ones DSH handed us as a working directory.
 *
 * @type {Set<string>}
 */
const mountedRoots = new Set();

/**
 * Record that `root` is a workplace this process serves.
 *
 * @param {string} root absolute path
 */
export function registerRoot(root) {
  if (typeof root === 'string' && root.length > 0) mountedRoots.add(normalizePath(root));
}

/**
 * Whether a directory sits directly inside a mounted workplace root.
 *
 * Used as the precondition for every destructive action: a row naming
 * `D:\somewhere` is data, not something this plugin created.
 *
 * @param {string} dir absolute directory the row points at
 * @returns {boolean}
 */
export function isUnderMountedRoot(dir) {
  if (typeof dir !== 'string' || dir.length === 0) return false;
  return mountedRoots.has(normalizePath(dirname(dir)));
}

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
    const ident = pickIdent(value.ident);
    if (ident) entry.ident = ident;
    return entry;
  }
  return null;
}

/**
 * Keep only the numeric parts of a stored identity.
 *
 * @param {unknown} value
 * @returns {DirIdentity | undefined}
 */
function pickIdent(value) {
  if (!value || typeof value !== 'object') return undefined;
  /** @type {DirIdentity} */
  const ident = {};
  for (const key of ['dev', 'ino', 'birth']) {
    const n = Number(value[key]);
    if (Number.isFinite(n) && n >= 0) ident[key] = n;
  }
  return Object.keys(ident).length > 0 ? ident : undefined;
}

/**
 * Describe the directory `stats` came from.
 *
 * @param {{ dev?: number, ino?: number, birthtimeMs?: number } | undefined} stats
 * @returns {DirIdentity | undefined}
 */
export function identityOf(stats) {
  if (!stats || typeof stats !== 'object') return undefined;
  if (typeof stats.dev === 'number' && typeof stats.ino === 'number' && stats.ino > 0) {
    return { dev: stats.dev, ino: stats.ino };
  }
  if (typeof stats.birthtimeMs === 'number' && stats.birthtimeMs > 0) {
    return { birth: Math.round(stats.birthtimeMs) };
  }
  return undefined;
}

/**
 * Attach the identity of a directory this plugin just created.
 *
 * @param {string} sessionId
 * @param {{ dev?: number, ino?: number, birthtimeMs?: number }} stats
 */
export function setIdent(sessionId, stats) {
  const entry = entries.get(String(sessionId));
  const ident = identityOf(stats);
  if (!entry || !ident) return;
  entry.ident = ident;
}

/**
 * Whether `stats` still describes the directory this row was written for.
 *
 * A row with no identity predates the field: it cannot prove ownership, so the
 * caller must treat it as foreign rather than delete on a guess.
 *
 * @param {StoreEntry | undefined} entry
 * @param {{ dev?: number, ino?: number, birthtimeMs?: number } | undefined} stats
 * @returns {boolean}
 */
export function identMatches(entry, stats) {
  if (!entry || !entry.ident) return false;
  const current = identityOf(stats);
  if (!current) return false;
  for (const key of Object.keys(entry.ident)) {
    if (entry.ident[/** @type {keyof DirIdentity} */ (key)] !== current[/** @type {keyof DirIdentity} */ (key)]) {
      return false;
    }
  }
  return true;
}

/** Shape of a DSH session id — the only form a sidecar key may take. */
const SESSION_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{6,80}$/;

/** Shape of a folder this plugin creates: exactly one safe path segment. */
const FOLDER_SEGMENT_SHAPE = /^[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff._-]{0,60}$/;

/**
 * Whether a sidecar row may be trusted at all.
 *
 * The sidecar is a plain JSON file on disk, so its content is input, not a
 * credential: a hand-edited or copied file must not be able to name an arbitrary
 * directory, and a key shaped like `../../x` must never reach a `join`. Rows are
 * therefore checked on load — id shape, one safe folder segment, and a parent
 * that is a root this process actually mounted.
 *
 * @param {string} id session id from the file
 * @param {StoreEntry} entry parsed row
 * @returns {boolean}
 */
function acceptableRow(id, entry) {
  if (typeof id !== 'string' || !SESSION_ID_SHAPE.test(id)) return false;
  const name = basename(entry.dir);
  if (!FOLDER_SEGMENT_SHAPE.test(name)) return false;
  return mountedRoots.has(normalizePath(dirname(entry.dir)));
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
  // The sidecar lives in the root it describes, so loading it is also how a
  // root becomes known — before any row from it is trusted for deletion.
  registerRoot(dirname(filePath));
  if (!merge) entries.clear();
  if (!existsSync(filePath)) return 0;
  try {
    const data = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (!data || typeof data !== 'object') return 0;
    let loaded = 0;
    for (const [id, value] of Object.entries(data)) {
      const entry = normalizeEntry(value);
      if (!entry) continue;
      // A malformed or hostile row is dropped here rather than carried into the
      // trust set: everything downstream (guard decisions, deletion) treats a
      // loaded row as authoritative.
      if (!acceptableRow(id, entry)) continue;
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
  registerRoot(root ?? dirname(filePath));
  const rows = root === undefined
    ? [...entries]
    : [...entries].filter(([, entry]) => isInside(normalizePath(entry.dir), normalizePath(root)));
  const json = JSON.stringify(Object.fromEntries(rows), null, 2);

  // Never write through a link. `writeFile` follows one and truncates whatever
  // it points at, which would turn an ordinary save into a write to an arbitrary
  // file the DSH process can reach. Refuse instead of repairing: replacing the
  // link is the caller's decision, not something a background timer should make.
  const existing = await lstat(filePath).catch(() => undefined);
  if (existing && existing.isSymbolicLink()) {
    throw new Error(`refusing to write through a symbolic link: ${filePath}`);
  }

  // Write a sibling and rename it into place. `rename` replaces the directory
  // entry, so even a link that appears between the check above and this call is
  // replaced rather than followed. `wx` means the temporary name must be free.
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, json, {
      encoding: 'utf-8',
      // Owner-only: the file maps session ids to directories, which is a layout
      // description of the user's disk. A shared machine should not hand that to
      // other accounts for free. Ignored on Windows, where the profile directory
      // already carries the ACLs.
      mode: 0o600,
      flag: 'wx',
    });
    // `mode` only applies when the file is created, so a sidecar left behind by
    // an older version would keep its 0644. Tighten the new file before it takes
    // the final name; a filesystem without POSIX modes simply rejects the call.
    if (process.platform !== 'win32') await chmod(temp, 0o600).catch(() => {});
    await rename(temp, filePath);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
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


