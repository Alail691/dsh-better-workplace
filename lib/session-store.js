/**
 * session-store.js — In-memory session→directory mapping.
 *
 * Maintains a Map<SessionId, string> of all active sessions and their
 * assigned workspace subdirectories. Looked up by the tool guard and
 * by the systemPrompt factory to inject session-specific paths.
 *
 * The mapping is ephemeral (lives as long as the plugin). For
 * persistence across DSH restarts, a `.dsh-session-dirs.json` sidecar
 * file in the workplace root could be added — but currently the agent
 * loop re-creates the session on restart anyway, so the mapping would
 * need to be reconstructed from session metadata.
 */

/** @type {Map<string, string>} */
const sessionDirs = new Map();

/**
 * @param {string} sessionId
 * @param {string} dirPath — absolute path to the session workspace
 */
export function set(sessionId, dirPath) {
  sessionDirs.set(String(sessionId), dirPath);
}

/**
 * @param {string} sessionId
 * @returns {string|undefined}
 */
export function get(sessionId) {
  return sessionDirs.get(String(sessionId));
}

/**
 * @param {string} sessionId
 * @returns {boolean}
 */
export function remove(sessionId) {
  return sessionDirs.delete(String(sessionId));
}

/** @returns {number} */
export function count() {
  return sessionDirs.size;
}

/** @returns {IterableIterator<string>} all session directory paths */
export function allDirs() {
  return sessionDirs.values();
}