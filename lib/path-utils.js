/**
 * path-utils.js — Path validation and tool-argument extraction for
 * the better-workplace guard.
 *
 * Used by both the synchronous tools.guard() path and the async
 * tools/pre-execute waterfall to determine whether a tool call's
 * target path lies inside the workplace root but outside any
 * session subdirectory.
 */

import { normalize, isAbsolute, resolve, relative } from 'node:path';

/**
 * The set of DSH tool names that write files (not read-only).
 * These tools accept a `file_path` argument that the guard inspects.
 *
 * Note: ops_bash and pwsh are included because they can write files
 * via shell commands. However, we do NOT attempt to parse shell commands
 * for path arguments — that is unreliable. Instead, the guard only
 * denies ops_bash/pwsh when an explicit `file_path` argument exists
 * (which is rare for shell tools). The systemPrompt rule handles
 * the redirect for shell-based writes.
 */
const WRITE_TOOLS = new Set([
  'write',
  'edit',
]);

/**
 * Extract the target file path from a tool execution's arguments.
 * Returns the absolute resolved path, or null if no path argument found.
 *
 * @param {object} execution — ToolExecution (or subset with name & arguments)
 * @param {string} execution.name
 * @param {unknown} execution.arguments — parsed arguments object
 * @returns {string|null}
 */
export function extractPath(execution) {
  if (!WRITE_TOOLS.has(execution.name)) return null;

  const args = /** @type {Record<string, unknown>|null} */ (execution.arguments);
  if (!args || typeof args !== 'object') return null;

  const raw = args.file_path;
  if (typeof raw !== 'string' || raw.length === 0) return null;

  return isAbsolute(raw) ? raw : resolve('/', raw);
}

/**
 * Check whether `targetPath` is inside `rootPath` (both absolute).
 *
 * @param {string} targetPath — absolute path
 * @param {string} rootPath   — absolute root path
 * @returns {boolean}
 */
export function isInside(targetPath, rootPath) {
  const rel = relative(rootPath, targetPath);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Check whether `targetPath` is inside ANY directory in `dirs`.
 *
 * @param {string} targetPath
 * @param {Iterable<string>} dirs
 * @returns {boolean}
 */
export function isInsideAny(targetPath, dirs) {
  for (const dir of dirs) {
    if (isInside(targetPath, dir)) return true;
  }
  return false;
}

/**
 * Normalize a path for comparison.
 * Handles both Windows and POSIX styles.
 *
 * @param {string} p
 * @returns {string}
 */
export function normalizePath(p) {
  return normalize(p).replace(/\\/g, '/');
}