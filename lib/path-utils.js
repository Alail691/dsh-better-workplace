/**
 * path-utils.js — Target-path extraction and containment checks.
 *
 * The guard has to answer one question per tool call: "does this write land in
 * a workplace root instead of the session's own subdirectory?" That needs the
 * raw path out of the tool arguments, an absolute resolution against the right
 * base, and a containment test that survives Windows drive-letter casing and
 * separator mixing.
 */

import { realpathSync } from 'node:fs';
import { normalize, isAbsolute, resolve, relative, dirname, basename, join } from 'node:path';

/**
 * Tools that create or modify a file, mapped to the argument keys that may
 * carry the destination path.
 *
 * `write` / `edit` are the built-in file tools (`file_path`), `ops_write_file`
 * is dsh-ops' native writer (`path`), and the extra aliases cover forks and
 * community tool packs. Reads are deliberately absent: reading the root is
 * always allowed.
 */
export const WRITE_TOOLS = new Map([
  ['write', ['file_path', 'path']],
  ['edit', ['file_path', 'path']],
  ['ops_write_file', ['path', 'file_path']],
  ['ops_edit_file', ['path', 'file_path']],
  ['ops_apply_patch', ['path', 'file_path']],
  ['apply_patch', ['path', 'file_path']],
  ['notebook_edit', ['notebook_path', 'file_path']],
  ['str_replace_editor', ['path']],
]);

/**
 * Tool names whose destination path lives inside a shell command string instead
 * of a structured argument. They are reported for the prompt rules only — the
 * guard cannot parse them reliably and must not guess.
 */
export const SHELL_TOOLS = new Set(['ops_bash', 'bash', 'pwsh', 'shell', 'terminal']);

/**
 * Parse a tool execution's `arguments` into a plain object.
 *
 * DSH carries tool arguments either pre-parsed or as the raw JSON string from
 * the model's tool-call block, so both shapes are handled.
 *
 * @param {unknown} args
 * @returns {Record<string, unknown> | null}
 */
function coerceArguments(args) {
  if (args && typeof args === 'object') return /** @type {Record<string, unknown>} */ (args);
  if (typeof args === 'string' && args.length > 0) {
    try {
      const parsed = JSON.parse(args);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Extract the destination path of a write-like tool call.
 *
 * @param {{ name?: string, arguments?: unknown }} execution
 * @returns {string | null} the raw path exactly as the model supplied it
 */
export function extractWritePath(execution) {
  const name = execution?.name;
  if (typeof name !== 'string') return null;
  const keys = WRITE_TOOLS.get(name);
  if (!keys) return null;

  const parsed = coerceArguments(execution.arguments);
  if (!parsed) return null;

  for (const key of keys) {
    const value = parsed[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return null;
}

/**
 * Resolve a raw tool path to an absolute path.
 *
 * A relative path from a file tool is taken relative to the session's effective
 * working directory — NOT to the process cwd, which is the DSH installation.
 *
 * @param {string} rawPath
 * @param {string} basePath absolute base directory
 * @returns {string} absolute, normalized path
 */
export function resolveTargetPath(rawPath, basePath) {
  return isAbsolute(rawPath) ? normalize(rawPath) : resolve(basePath, rawPath);
}

/**
 * Normalize a path for comparison across platforms and drive-letter casing.
 *
 * @param {string} p
 * @returns {string} forward-slash form, lowercased on Windows
 */
export function normalizePath(p) {
  const unified = normalize(p).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? unified.toLowerCase() : unified;
}

/**
 * Whether `targetPath` is inside `containerPath`.
 *
 * An exact match counts as inside: writing to the session directory itself is
 * a directory operation, not a stray root file.
 *
 * @param {string} targetPath already normalized
 * @param {string} containerPath already normalized
 * @returns {boolean}
 */
export function isInside(targetPath, containerPath) {
  if (targetPath === containerPath) return true;
  const rel = relative(containerPath, targetPath);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Whether a raw path tries to climb with `..`.
 *
 * `normalize()` resolves the segments away, so a target that only *looks* inside
 * the workspace — `docs/../../../etc` — would otherwise be classified by where it
 * lands rather than by the fact that it walked out. Callers that police paths
 * refuse the traversal itself: no legitimate workspace write needs `..`.
 *
 * @param {string} rawPath as the tool received it
 * @returns {boolean}
 */
export function hasParentTraversal(rawPath) {
  if (typeof rawPath !== 'string') return false;
  return rawPath.replace(/\\/g, '/').split('/').includes('..');
}

/**
 * Resolve a path through symlinks and junctions, tolerating a leaf that does not
 * exist yet.
 *
 * `normalize()` is purely lexical: `work/s/docs/out` where `out` is a junction to
 * `C:\\Windows\\Temp` normalizes to something that looks contained. Comparing the
 * real paths is what makes "inside" mean inside. The nearest existing ancestor is
 * resolved and the missing tail re-attached, which is exactly the case a write is
 * about to create.
 *
 * @param {string} p absolute path
 * @returns {string} canonical absolute path, or the input if nothing resolves
 */
export function canonicalPath(p) {
  if (typeof p !== 'string' || p.length === 0) return p;
  const missing = [];
  let current = p;
  for (let depth = 0; depth < 32; depth += 1) {
    try {
      const real = realpathSync.native(current);
      return missing.length === 0 ? real : join(real, ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return p;
      missing.push(basename(current));
      current = parent;
    }
  }
  return p;
}

/**
 * Whether `targetPath` is inside any of `containers`.
 *
 * @param {string} targetPath already normalized
 * @param {Iterable<string>} containers raw (not yet normalized) absolute paths
 * @returns {boolean}
 */
export function isInsideAnyOf(targetPath, containers) {
  for (const container of containers) {
    if (typeof container !== 'string' || container.length === 0) continue;
    if (isInside(targetPath, normalizePath(container))) return true;
  }
  return false;
}

/**
 * Join a base and a child segment into a display path for prompt text.
 *
 * @param {string} baseDir absolute session root
 * @param {string} childDir absolute session workspace
 * @returns {string} the workspace path relative to its root, or the basename
 */
export function relativeDisplay(baseDir, childDir) {
  const rel = relative(baseDir, childDir).replace(/\\/g, '/');
  return rel.length > 0 && !rel.startsWith('..') ? rel : childDir.split(/[\\/]/).pop() ?? childDir;
}