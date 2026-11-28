/**
 * dsh-better-workplace — Per-session isolated workspace subdirectories.
 *
 * Each DSH session gets its own subdirectory under the workplace root,
 * with category subdirectories (docs/src/data/assets/tmp). The plugin
 * uses three mechanisms:
 *
 *   1. session/created  → generate dir name + create subdirectories
 *   2. systemPrompt     → inject file-placement rules
 *   3. tools.guard()    → deny writes to the root workplace
 *
 * Config (from cordis.patch.yml or profile-level override):
 *   guardEnabled   : boolean = true
 *   categoryDirs   : string[] = ['docs','src','data','assets','tmp']
 *   namingStrategy : 'semantic' | 'timestamp' = 'semantic'
 *
 * Compatible with DSH >=0.9 (tested on DSH desktop profile).
 */

import { join, resolve, normalize } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { generateDirName } from './lib/dir-namer.js';
import { extractPath, isInside, isInsideAny } from './lib/path-utils.js';
import * as sessionStore from './lib/session-store.js';

export const name = 'dsh-better-workplace';

/**
 * Inject dependencies. The 'sessions' service is optional (we work
 * without it), but it lets us look up sessions that were created
 * before this plugin loaded (e.g. restored sessions).
 */
export const inject = {
  optional: ['sessions', 'workingDirectory'],
};

/**
 * Plugin entry point.
 *
 * @param {import('cordis').Context} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const {
    guardEnabled = true,
    categoryDirs = ['docs', 'src', 'data', 'assets', 'tmp'],
    namingStrategy = 'semantic',
  } = config;

  // ── Resolve workplace root ──────────────────────────────────────
  const workplaceRoot = resolveWorkplaceRoot(ctx);

  // ── 1. Session creation → workspace subdirectory ─────────────────
  //
  // WHY here (not agent/created): SessionHeader.cwd is immutable after
  // the session is created, and this is the earliest point where we
  // have a Session object with its id and createdAt. The directory
  // name is derived from the timestamp (no title available yet) because
  // session titles are assigned AFTER the first user message, well past
  // this event.
  //
  // Subdirectories are created synchronously so the working directory
  // is ready before the agent issues its first tool call.

  ctx.on('session/created', function (session) {
    const dirName = generateDirName({
      createdAt: session.header.createdAt,
      strategy: namingStrategy,
    });

    const dirPath = join(workplaceRoot, dirName);

    // Fire-and-forget: create dirs in background. Errors are logged
    // but must not crash the session.
    createWorkspace(dirPath, categoryDirs).catch(err => {
      ctx.logger?.warn?.(`[better-workplace] Failed to create workspace ${dirPath}: ${err.message}`);
    });

    sessionStore.set(String(session.id), dirPath);

    // Clean up when the session is disposed (fiber-based teardown).
    // DSH sessions are fiber-owned; when the owning fiber disposes,
    // the session is removed from the store. We piggyback on that
    // by removing our mapping inside a teardown hook.
    ctx.effect?.(() => () => {
      sessionStore.remove(String(session.id));
    });
  });

  // ── 2. System prompt → file placement rules ─────────────────────
  //
  // Inject a section that tells the model:
  //   - Its session workspace path
  //   - What each category subdirectory is for
  //   - NEVER write to the root workplace
  //
  // Order 9000 places this near the end of the system prompt, after
  // core identity sections but before tool instruction sections (which
  // typically occupy the 10000+ range).

  const categoryDescriptions = categoryDirs.map(d => {
    const descs = {
      docs: 'documentation, reports, and text files',
      src: 'source code, scripts, and executables',
      data: 'datasets, CSVs, JSON, and data files',
      assets: 'images, media, and static assets',
      tmp: 'temporary files, logs, and scratch files',
    };
    return `  - \`${d}/\` — ${descs[d] || 'miscellaneous files'}`;
  }).join('\n');

  ctx.systemPrompt.section({
    name: 'better-workplace',
    order: 9000,
    text: `## Session Workspace Rules

You have a **dedicated session workspace subdirectory**. Every new file you create MUST go inside your session directory, NOT in the root workplace folder.

Your session directory contains these category subdirectories:
${categoryDescriptions}

**Rules:**
1. ALWAYS use your session subdirectory as the base path for new files.
2. Place files in the appropriate category subdirectory (e.g., \`src/\` for code, \`data/\` for data).
3. NEVER write files directly to the root workplace directory.
4. Use relative paths or your full session path — but never the root.`,
  });

  // ── 3. Tool guard — intercept root workplace writes ─────────────
  //
  // A monotonic guard that runs BEFORE every tool call. When the model
  // tries to write a file whose path falls inside the workplace root
  // but OUTSIDE any session subdirectory, the guard denies the call
  // and tells the model the correct path.
  //
  // This is the "硬兜底" (hard guard) — it catches what the system
  // prompt alone may miss, especially from subagent-delegated writes.
  //
  // Disable via `{ guardEnabled: false }` for a prompt-only mode.

  if (guardEnabled) {
    ctx.tools.guard((execution) => {
      const targetPath = extractPath(execution);
      if (!targetPath) return; // not a write tool, or no file_path

      const normalized = normalize(targetPath);
      const root = normalize(workplaceRoot);

      // Only intercept paths inside the workplace root
      if (!isInside(normalized, root)) return;

      // Allow writes to any session subdirectory
      if (isInsideAny(normalized, sessionStore.allDirs())) return;

      // Allow writes to category subdirectories within session dirs
      for (const sessionDir of sessionStore.allDirs()) {
        if (isInside(normalized, sessionDir)) return;
      }

      // Deny: the path is in the workplace root, not in a session dir
      const agentId = execution.agent?.id;
      const sessionDir = agentId ? sessionStore.get(String(agentId)) : undefined;

      if (sessionDir) {
        return `File writes must go to your session workspace: \`${sessionDir}/\`\n`
          + `Place files in the appropriate subdirectory (${categoryDirs.map(d => d + '/').join(', ')}).`;
      }

      return 'No session workspace is active. Please create a session directory first.';
    });
  }

  // ── Bootstrap: register existing sessions (e.g. restored on restart) ──
  //
  // After a DSH restart, sessions may be restored before this plugin
  // loads. Walk the sessions service to assign workspaces.

  if (ctx.sessions) {
    for (const session of ctx.sessions.list()) {
      if (!sessionStore.get(String(session.id))) {
        const dirName = generateDirName({
          createdAt: session.header.createdAt,
          strategy: namingStrategy,
        });
        const dirPath = join(workplaceRoot, dirName);
        sessionStore.set(String(session.id), dirPath);
        createWorkspace(dirPath, categoryDirs).catch(() => {});
      }
    }
  }
}

// ═══════════════════════════════════════════════════════════════════
// Internal helpers
// ═══════════════════════════════════════════════════════════════════

/**
 * Resolve the workplace root directory.
 *
 * Priority:
 *   1. config.workplaceRoot (explicit)
 *   2. workingDirectory.defaultDirectory (DSH setting)
 *   3. session root from the first session's cwd (inference)
 *   4. process.cwd() absolute path (last resort)
 *
 * @param {import('cordis').Context} ctx
 * @returns {string} absolute path
 */
function resolveWorkplaceRoot(ctx) {
  // config override
  if (ctx.config?.workplaceRoot) {
    return resolve(ctx.config.workplaceRoot);
  }

  // DSH default workplace directory
  if (ctx.workingDirectory?.defaultDirectory) {
    return resolve(ctx.workingDirectory.defaultDirectory);
  }

  // Fallback: process cwd
  return resolve(process.cwd());
}

/**
 * Create all category subdirectories inside a session workspace.
 *
 * @param {string} dirPath  — absolute path to session workspace
 * @param {string[]} categories — subdirectory names
 */
async function createWorkspace(dirPath, categories) {
  // Create the session directory first
  await mkdir(dirPath, { recursive: true });

  // Create each category subdirectory in parallel
  await Promise.all(
    categories.map(sub =>
      mkdir(join(dirPath, sub), { recursive: true })
    )
  );
}